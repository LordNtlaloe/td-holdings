// ─────────────────────────────────────────────────────────────────────────────
// Accounting routes — chart of accounts, journal, cash book (with balance
// brought forward and day close), ledgers and financial statements.
//
// Access
//   • Everything needs manager, admin or super_admin.
//   • Managers are pinned to their own store; admins/super_admins may pick any
//     store (or "all stores" on reports and ledgers).
//   • Admin-only: chart edits, accounting setup, opening balances, reopening a
//     closed day and rebuilding.
//
// Response shapes: list endpoints always return an object with at least two
// keys, because the client's `unwrapCollection` turns a single-key array
// response into a bare array.
// ─────────────────────────────────────────────────────────────────────────────

import { Hono } from "hono";
import type { Context } from "hono";
import { and, asc, desc, eq, gte, inArray, like, lte, or, sql } from "drizzle-orm";
import db from "../db/index.ts";
import * as schema from "../db/schema.ts";
import type { AuthEnv } from "../middleware/auth.ts";
import { getUser } from "../auth.ts";
import type { UserPayload } from "../auth.ts";
import {
  CASH_CODE,
  HttpError,
  accountTotals,
  addDays,
  assertAfterStart,
  assertDayOpen,
  cashAccount,
  cashBalanceBefore,
  cashBookDay,
  cashMovementsByDay,
  closeCashDay,
  dayEndMs,
  dayStartMs,
  eachDay,
  ensureChart,
  getSettings,
  isDebitNormal,
  postManualEntry,
  postOpeningBalances,
  rebuildOpenDays,
  reopenCashDay,
  reverseJournalEntry,
  round2,
  setSetting,
  syncJournal,
  syncJournalFully,
  todayBusinessDate,
  type LineInput,
} from "../accounting/engine.ts";
import { isBusinessDate } from "../accounting/dates.ts";

export const accountingRoutes = new Hono<AuthEnv>();

const { glAccounts, glJournalEntries: je, glJournalLines: jl, glCashClosings } = schema;

const MANAGERS = new Set(["super_admin", "admin", "manager"]);
const ADMINS = new Set(["super_admin", "admin"]);
const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;
const MAX_LEDGER_LINES = 3000;

type Ctx = Context<AuthEnv>;

// ─── Plumbing ───────────────────────────────────────────────────────────────

function handle(roles: Set<string>, fn: (c: Ctx, user: UserPayload) => Promise<Response>) {
  return async (c: Ctx) => {
    let user: UserPayload;
    try {
      user = getUser(c);
    } catch {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (!roles.has(user.role)) return c.json({ error: "You don't have access to accounting" }, 403);
    try {
      return await fn(c, user);
    } catch (error: any) {
      if (error instanceof HttpError) return c.json({ error: error.message }, error.status);
      console.error(`${c.req.method} ${c.req.path} failed`, error);
      return c.json({ error: error?.message ?? "Request failed" }, 500);
    }
  };
}

async function readBody(c: Ctx): Promise<Record<string, any>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") throw new HttpError(400, "Invalid request body");
  return body;
}

async function logActivity(user: UserPayload, action: string, entityId: string | null, description: string) {
  try {
    await db
      .insert(schema.activityLogs)
      .values({ userId: user.id, role: user.role, action, entityType: "accounting", entityId, description })
      .run();
  } catch (error) {
    console.error("Failed to write activity log", error);
  }
}

/** Global roles may pick any store; everyone else is pinned to their own. */
async function storeScope(user: UserPayload) {
  if (ADMINS.has(user.role)) return { isGlobal: true, storeId: undefined as string | undefined };
  const employee = await db.select().from(schema.employees).where(eq(schema.employees.userId, user.id)).get();
  return { isGlobal: false, storeId: employee?.storeId || user.storeId || undefined };
}

async function pickStore(user: UserPayload, requested: unknown, required: boolean): Promise<string | undefined> {
  const scope = await storeScope(user);
  const wanted = typeof requested === "string" && requested ? requested : undefined;
  const storeId = scope.isGlobal ? wanted : scope.storeId;
  if (!storeId) {
    if (scope.isGlobal) {
      if (required) throw new HttpError(400, "Choose a store");
      return undefined;
    }
    throw new HttpError(400, "No store is associated with your account");
  }
  const exists = await db.select({ id: schema.stores.id }).from(schema.stores).where(eq(schema.stores.id, storeId)).get();
  if (!exists) throw new HttpError(404, "Store not found");
  return storeId;
}

function requireDate(value: unknown, label = "date"): string {
  if (!isBusinessDate(value)) throw new HttpError(400, `${label} must be a valid yyyy-MM-dd date`);
  return value;
}

function requireNotFuture(date: string) {
  if (date > todayBusinessDate()) throw new HttpError(400, "The date can't be in the future");
}

/** Reads are always preceded by a small sync so reports include the latest sales. */
async function freshen(storeId: string | undefined) {
  return syncJournal({ storeId, limit: 500 });
}

// ─── Overview & setup ───────────────────────────────────────────────────────

accountingRoutes.get(
  "/overview",
  handle(MANAGERS, async (c, user) => {
    await ensureChart();
    const settings = await getSettings();
    const scope = await storeScope(user);
    const storeRows = await db
      .select({ id: schema.stores.id, name: schema.stores.name, isActive: schema.stores.isActive })
      .from(schema.stores)
      .orderBy(asc(schema.stores.name))
      .all();
    const stores = scope.isGlobal ? storeRows.filter((s) => s.isActive) : storeRows.filter((s) => s.id === scope.storeId);

    const openings = await db
      .select({ storeId: je.storeId, status: je.status })
      .from(je)
      .where(eq(je.sourceType, "opening"))
      .all();
    const openedStores = [...new Set(openings.filter((o) => o.status === "posted").map((o) => o.storeId))];

    return c.json({
      configured: !!settings.startDate,
      startDate: settings.startDate,
      postCogs: settings.postCogs,
      role: user.role,
      isGlobal: scope.isGlobal,
      defaultStoreId: scope.storeId ?? null,
      today: todayBusinessDate(),
      stores: stores.map((s) => ({ id: s.id, name: s.name })),
      openedStores,
    });
  })
);

// POST /api/accounting/settings — start date (once) and COGS posting switch
accountingRoutes.post(
  "/settings",
  handle(ADMINS, async (c, user) => {
    const body = await readBody(c);
    await ensureChart();
    const current = await getSettings();

    if (body.startDate !== undefined) {
      const startDate = requireDate(body.startDate, "startDate");
      if (current.startDate && current.startDate !== startDate) {
        const anyEntry = await db.select({ id: je.id }).from(je).limit(1).get();
        if (anyEntry) {
          throw new HttpError(409, "The start date can't change once entries exist. Rebuild from scratch or keep the current date.");
        }
      }
      await setSetting("start_date", startDate);
    }
    if (body.postCogs !== undefined) await setSetting("post_cogs", body.postCogs ? "true" : "false");

    const next = await getSettings();
    await logActivity(user, "accounting.settings", null, `Accounting settings updated (start ${next.startDate}, COGS ${next.postCogs ? "on" : "off"})`);
    return c.json({ ...next, configured: !!next.startDate });
  })
);

// POST /api/accounting/sync — post any sales / expenses not yet in the journal
accountingRoutes.post(
  "/sync",
  handle(MANAGERS, async (c, user) => {
    const body = await c.req.json().catch(() => ({}));
    const storeId = await pickStore(user, body?.storeId, false);
    const result = await syncJournal({ storeId, limit: 500 });
    return c.json(result);
  })
);

// POST /api/accounting/rebuild — repost open days (after editing a sale or deleting an expense)
accountingRoutes.post(
  "/rebuild",
  handle(ADMINS, async (c, user) => {
    const body = await readBody(c);
    const storeId = await pickStore(user, body.storeId, true);
    const removed = await rebuildOpenDays(storeId!);
    const result = await syncJournalFully(storeId);
    await logActivity(user, "accounting.rebuild", storeId!, `Rebuilt ${removed} open-day journal entries`);
    return c.json({ removed, ...result });
  })
);

// ─── Chart of accounts ──────────────────────────────────────────────────────

// GET /api/accounting/accounts?storeId=&asOf=
accountingRoutes.get(
  "/accounts",
  handle(MANAGERS, async (c, user) => {
    await ensureChart();
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    const asOf = c.req.query("asOf");
    if (asOf) requireDate(asOf, "asOf");
    await freshen(storeId);

    const [accounts, totals] = await Promise.all([
      db.select().from(glAccounts).orderBy(asc(glAccounts.code)).all(),
      accountTotals({ storeId, to: asOf || undefined }),
    ]);
    return c.json({
      asOf: asOf || null,
      accounts: accounts.map((a) => {
        const t = totals.get(a.id) ?? { debit: 0, credit: 0 };
        const balance = round2(isDebitNormal(a.type) ? t.debit - t.credit : t.credit - t.debit);
        return { ...a, debit: t.debit, credit: t.credit, balance };
      }),
    });
  })
);

accountingRoutes.post(
  "/accounts",
  handle(ADMINS, async (c, user) => {
    const body = await readBody(c);
    const code = String(body.code ?? "").trim();
    const name = String(body.name ?? "").trim();
    const type = String(body.type ?? "");
    if (!/^\d{3,6}$/.test(code)) throw new HttpError(400, "Account code must be 3 to 6 digits");
    if (!name || name.length > 80) throw new HttpError(400, "Account name is required (80 characters max)");
    if (!(ACCOUNT_TYPES as readonly string[]).includes(type)) throw new HttpError(400, "Choose a valid account type");

    const clash = await db.select({ id: glAccounts.id }).from(glAccounts).where(eq(glAccounts.code, code)).get();
    if (clash) throw new HttpError(409, `Account code ${code} is already in use`);

    const account = await db
      .insert(glAccounts)
      .values({
        code,
        name,
        type: type as (typeof ACCOUNT_TYPES)[number],
        subType: body.subType ? String(body.subType).slice(0, 30) : null,
        description: body.description ? String(body.description).slice(0, 200) : null,
      })
      .returning()
      .get();
    await logActivity(user, "account.created", account.id, `Account ${code} ${name} created`);
    return c.json({ account }, 201);
  })
);

accountingRoutes.patch(
  "/accounts/:id",
  handle(ADMINS, async (c, user) => {
    const id = c.req.param("id") ?? "";
    const body = await readBody(c);
    const account = await db.select().from(glAccounts).where(eq(glAccounts.id, id)).get();
    if (!account) throw new HttpError(404, "Account not found");

    const updates: Partial<typeof glAccounts.$inferInsert> = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name || name.length > 80) throw new HttpError(400, "Account name is required (80 characters max)");
      updates.name = name;
    }
    if (body.description !== undefined) updates.description = body.description ? String(body.description).slice(0, 200) : null;
    if (body.isActive !== undefined) {
      if (!body.isActive && account.isSystem) throw new HttpError(400, "System accounts can't be deactivated");
      updates.isActive = !!body.isActive;
    }
    if (!Object.keys(updates).length) throw new HttpError(400, "Nothing to update");
    updates.updatedAt = Date.now();

    const updated = await db.update(glAccounts).set(updates).where(eq(glAccounts.id, id)).returning().get();
    await logActivity(user, "account.updated", id, `Account ${account.code} ${account.name} updated`);
    return c.json({ account: updated });
  })
);

// ─── Cash book ──────────────────────────────────────────────────────────────

// GET /api/accounting/cash-book?storeId=&date=yyyy-MM-dd
accountingRoutes.get(
  "/cash-book",
  handle(MANAGERS, async (c, user) => {
    const storeId = (await pickStore(user, c.req.query("storeId"), true))!;
    const date = requireDate(c.req.query("date") ?? todayBusinessDate());
    const settings = await getSettings();
    if (!settings.startDate) return c.json({ configured: false });

    const sync = await freshen(storeId);
    const [store, opening, day, closing] = await Promise.all([
      db.select().from(schema.stores).where(eq(schema.stores.id, storeId)).get(),
      cashBalanceBefore(storeId, date),
      cashBookDay(storeId, date),
      db
        .select()
        .from(glCashClosings)
        .where(and(eq(glCashClosings.storeId, storeId), eq(glCashClosings.businessDate, date)))
        .get(),
    ]);

    const closingBalance = round2(opening + day.totalReceipts - day.totalPayments);
    const previousDate = addDays(date, -1);
    const previousClosing =
      previousDate >= settings.startDate
        ? await db
            .select()
            .from(glCashClosings)
            .where(and(eq(glCashClosings.storeId, storeId), eq(glCashClosings.businessDate, previousDate)))
            .get()
        : null;

    return c.json({
      configured: true,
      storeId,
      storeName: store?.name ?? "",
      date,
      startDate: settings.startDate,
      today: todayBusinessDate(),
      openingBalance: opening,
      ...day,
      closingBalance,
      closing: closing ?? null,
      // Non-zero when sales/expenses were posted to a day after it was closed.
      staleBy: closing ? round2(closingBalance - closing.closingBalance) : 0,
      previous: {
        date: previousDate,
        beforeStart: previousDate < settings.startDate,
        closed: !!previousClosing,
        closingBalance: opening,
      },
      pending: sync.pending,
    });
  })
);

// GET /api/accounting/cash-book/days?storeId=&month=yyyy-MM — the month at a glance
accountingRoutes.get(
  "/cash-book/days",
  handle(MANAGERS, async (c, user) => {
    const storeId = (await pickStore(user, c.req.query("storeId"), true))!;
    const month = c.req.query("month") ?? todayBusinessDate().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, "month must be yyyy-MM");
    const settings = await getSettings();
    if (!settings.startDate) return c.json({ configured: false, days: [] });

    await freshen(storeId);
    const monthFirst = `${month}-01`;
    requireDate(monthFirst, "month");
    const nextMonthFirst = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const last = addDays(nextMonthFirst, -1);
    const to = last < todayBusinessDate() ? last : todayBusinessDate();
    // Nothing exists before the accounting start date; the first day's B/F is the opening balance.
    const first = monthFirst < settings.startDate ? settings.startDate : monthFirst;
    if (first > to) return c.json({ month, storeId, days: [] });

    const [movements, closings, opening] = await Promise.all([
      cashMovementsByDay(storeId, first, last),
      db
        .select()
        .from(glCashClosings)
        .where(and(eq(glCashClosings.storeId, storeId), gte(glCashClosings.businessDate, first), lte(glCashClosings.businessDate, last)))
        .all(),
      cashBalanceBefore(storeId, first),
    ]);
    const closingByDate = new Map(closings.map((r) => [r.businessDate, r]));

    let running = opening;
    const days = eachDay(first, to)
      .map((date) => {
        const m = movements.get(date) ?? { receipts: 0, payments: 0 };
        const broughtForward = running;
        running = round2(running + m.receipts - m.payments);
        const closing = closingByDate.get(date);
        return {
          date,
          openingBalance: broughtForward,
          receipts: m.receipts,
          payments: m.payments,
          closingBalance: running,
          closed: !!closing,
          countedBalance: closing?.countedBalance ?? null,
          variance: closing?.variance ?? 0,
        };
      });
    return c.json({ month, storeId, days });
  })
);

accountingRoutes.post(
  "/cash-book/close",
  handle(MANAGERS, async (c, user) => {
    const body = await readBody(c);
    const storeId = (await pickStore(user, body.storeId, true))!;
    const date = requireDate(body.date);
    const raw = body.countedBalance;
    const counted = raw === null || raw === undefined || raw === "" ? null : Number(raw);
    if (counted !== null && !Number.isFinite(counted)) throw new HttpError(400, "Counted cash must be a number");

    const closing = await closeCashDay({ storeId, date, countedBalance: counted, notes: body.notes, userId: user.id });
    await logActivity(
      user,
      "cashbook.closed",
      closing.id,
      `Cash book closed for ${date}: carried forward ${closing.closingBalance.toFixed(2)}${closing.variance ? ` (variance ${closing.variance.toFixed(2)})` : ""}`
    );
    return c.json({ closing }, 201);
  })
);

accountingRoutes.post(
  "/cash-book/reopen",
  handle(ADMINS, async (c, user) => {
    const body = await readBody(c);
    const storeId = (await pickStore(user, body.storeId, true))!;
    const date = requireDate(body.date);
    await reopenCashDay(storeId, date);
    await logActivity(user, "cashbook.reopened", storeId, `Cash book reopened for ${date}`);
    return c.json({ success: true });
  })
);

// POST /api/accounting/cash-transactions — money in or out of the cash drawer
accountingRoutes.post(
  "/cash-transactions",
  handle(MANAGERS, async (c, user) => {
    const body = await readBody(c);
    const storeId = (await pickStore(user, body.storeId, true))!;
    const date = requireDate(body.date);
    requireNotFuture(date);
    await assertAfterStart(date);

    const kind = body.kind === "receipt" || body.kind === "payment" ? body.kind : null;
    if (!kind) throw new HttpError(400, "kind must be receipt or payment");
    const amount = round2(Number(body.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, "Amount must be greater than zero");
    const memo = String(body.memo ?? "").trim();
    if (!memo) throw new HttpError(400, "Describe the transaction");
    if (memo.length > 200) throw new HttpError(400, "Description is too long (200 characters max)");

    const cash = await cashAccount();
    const counter = await db.select().from(glAccounts).where(eq(glAccounts.id, String(body.accountId ?? ""))).get();
    if (!counter) throw new HttpError(400, "Choose the account for the other side");
    if (counter.id === cash.id) throw new HttpError(400, "The other side can't be Cash on Hand itself");

    const party = await resolveParty(body.partyType, body.partyId);
    await assertDayOpen(storeId, date);

    if (kind === "payment") {
      await syncJournalFully(storeId);
      const available = await cashBalanceBefore(storeId, addDays(date, 1));
      if (amount > available + 0.005) {
        throw new HttpError(400, `Not enough cash on hand on ${date} (available ${available.toFixed(2)})`);
      }
    }

    const counterLine: LineInput = {
      accountId: counter.id,
      description: memo,
      partyType: party?.type ?? null,
      partyId: party?.id ?? null,
    };
    const cashLine: LineInput = { accountId: cash.id, description: memo };
    const lines: LineInput[] =
      kind === "receipt"
        ? [{ ...cashLine, debit: amount }, { ...counterLine, credit: amount }]
        : [{ ...counterLine, debit: amount }, { ...cashLine, credit: amount }];

    const id = await postManualEntry({ storeId, businessDate: date, memo, lines, userId: user.id });
    await logActivity(user, "cashbook.transaction", id, `Cash ${kind} of ${amount.toFixed(2)}: ${memo}`);
    return c.json({ id }, 201);
  })
);

async function resolveParty(type: unknown, id: unknown): Promise<{ type: "customer" | "supplier"; id: string } | null> {
  if (!type) return null;
  if (type !== "customer" && type !== "supplier") throw new HttpError(400, "partyType must be customer or supplier");
  if (!id || typeof id !== "string") throw new HttpError(400, `Choose the ${type}`);
  const found =
    type === "customer"
      ? await db.select({ id: schema.customers.id }).from(schema.customers).where(eq(schema.customers.id, id)).get()
      : await db.select({ id: schema.suppliers.id }).from(schema.suppliers).where(eq(schema.suppliers.id, id)).get();
  if (!found) throw new HttpError(404, `${type} not found`);
  return { type, id };
}

// ─── Journal ────────────────────────────────────────────────────────────────

accountingRoutes.get(
  "/journal",
  handle(MANAGERS, async (c, user) => {
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    const from = c.req.query("from");
    const to = c.req.query("to");
    if (from) requireDate(from, "from");
    if (to) requireDate(to, "to");
    const source = c.req.query("source");
    const q = c.req.query("q")?.trim();
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 100, 1), 300);
    await freshen(storeId);

    const where = and(
      storeId ? eq(je.storeId, storeId) : undefined,
      from ? gte(je.businessDate, from) : undefined,
      to ? lte(je.businessDate, to) : undefined,
      source && source !== "all" ? eq(je.sourceType, source as any) : undefined,
      q ? or(like(je.memo, `%${q}%`), like(je.entryNumber, `%${q}%`)) : undefined
    );

    const [entries, countRow] = await Promise.all([
      db.select().from(je).where(where).orderBy(desc(je.businessDate), desc(je.date), desc(je.createdAt)).limit(limit).all(),
      db.select({ n: sql<number>`count(*)` }).from(je).where(where).get(),
    ]);

    const ids = entries.map((e) => e.id);
    const lines = ids.length
      ? await db
          .select({
            id: jl.id,
            entryId: jl.entryId,
            accountId: jl.accountId,
            code: glAccounts.code,
            accountName: glAccounts.name,
            debit: jl.debit,
            credit: jl.credit,
            description: jl.description,
            partyType: jl.partyType,
            partyId: jl.partyId,
          })
          .from(jl)
          .innerJoin(glAccounts, eq(jl.accountId, glAccounts.id))
          .where(inArray(jl.entryId, ids))
          .orderBy(desc(jl.debit), asc(glAccounts.code))
          .all()
      : [];
    const byEntry = new Map<string, typeof lines>();
    for (const l of lines) byEntry.set(l.entryId, [...(byEntry.get(l.entryId) ?? []), l]);

    const [stores, users] = await Promise.all([
      db.select({ id: schema.stores.id, name: schema.stores.name }).from(schema.stores).all(),
      db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).all(),
    ]);
    const storeName = new Map(stores.map((s) => [s.id, s.name]));
    const userName = new Map(users.map((u) => [u.id, u.name]));

    return c.json({
      total: Number(countRow?.n ?? 0),
      entries: entries.map((e) => {
        const ls = byEntry.get(e.id) ?? [];
        return {
          ...e,
          storeName: storeName.get(e.storeId) ?? "Unknown",
          createdByName: e.createdBy ? userName.get(e.createdBy) ?? null : null,
          total: round2(ls.reduce((s, l) => s + l.debit, 0)),
          lines: ls,
        };
      }),
    });
  })
);

accountingRoutes.post(
  "/journal",
  handle(MANAGERS, async (c, user) => {
    const body = await readBody(c);
    const storeId = (await pickStore(user, body.storeId, true))!;
    const date = requireDate(body.date);
    requireNotFuture(date);
    await assertAfterStart(date);
    const memo = String(body.memo ?? "").trim();
    if (!memo) throw new HttpError(400, "A description is required");
    if (memo.length > 200) throw new HttpError(400, "Description is too long (200 characters max)");
    if (!Array.isArray(body.lines)) throw new HttpError(400, "lines are required");
    if (body.lines.length > 50) throw new HttpError(400, "An entry can have at most 50 lines");

    const lines: LineInput[] = [];
    for (const l of body.lines) {
      const party = await resolveParty(l?.partyType || null, l?.partyId);
      lines.push({
        accountId: String(l?.accountId ?? ""),
        debit: Number(l?.debit) || 0,
        credit: Number(l?.credit) || 0,
        description: l?.description ? String(l.description).slice(0, 200) : null,
        partyType: party?.type ?? null,
        partyId: party?.id ?? null,
      });
    }

    const id = await postManualEntry({ storeId, businessDate: date, memo, lines, userId: user.id });
    await logActivity(user, "journal.created", id, `Journal entry posted: ${memo}`);
    return c.json({ id }, 201);
  })
);

accountingRoutes.post(
  "/journal/:id/reverse",
  handle(MANAGERS, async (c, user) => {
    const id = c.req.param("id") ?? "";
    const body = await c.req.json().catch(() => ({}));
    const entry = await db.select().from(je).where(eq(je.id, id)).get();
    if (!entry) throw new HttpError(404, "Entry not found");
    await pickStore(user, entry.storeId, true); // managers may only touch their own store
    const reversalId = await reverseJournalEntry(id, user.id, body?.reason ? String(body.reason).slice(0, 150) : undefined);
    await logActivity(user, "journal.reversed", id, `Journal entry ${entry.entryNumber} reversed`);
    return c.json({ id: reversalId }, 201);
  })
);

accountingRoutes.post(
  "/opening-balances",
  handle(ADMINS, async (c, user) => {
    const body = await readBody(c);
    const storeId = (await pickStore(user, body.storeId, true))!;
    if (!Array.isArray(body.balances)) throw new HttpError(400, "balances are required");
    const id = await postOpeningBalances({
      storeId,
      balances: body.balances.map((b: any) => ({ accountId: String(b?.accountId ?? ""), amount: Number(b?.amount) || 0 })),
      userId: user.id,
    });
    await logActivity(user, "accounting.opening", id, "Opening balances posted");
    return c.json({ id }, 201);
  })
);

// ─── Ledgers ────────────────────────────────────────────────────────────────

// GET /api/accounting/ledger?accountId=&partyType=&partyId=&storeId=&from=&to=
accountingRoutes.get(
  "/ledger",
  handle(MANAGERS, async (c, user) => {
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    const accountId = c.req.query("accountId") || undefined;
    const partyType = c.req.query("partyType") || undefined;
    const partyId = c.req.query("partyId") || undefined;
    const from = requireDate(c.req.query("from"), "from");
    const to = requireDate(c.req.query("to"), "to");
    if (to < from) throw new HttpError(400, "to must not be before from");
    if (!accountId && !(partyType && partyId)) throw new HttpError(400, "Choose an account or a customer/supplier");
    if (partyType && partyType !== "customer" && partyType !== "supplier") throw new HttpError(400, "Invalid party type");
    await freshen(storeId);

    const account = accountId ? await db.select().from(glAccounts).where(eq(glAccounts.id, accountId)).get() : null;
    if (accountId && !account) throw new HttpError(404, "Account not found");
    const debitNormal = account ? isDebitNormal(account.type) : partyType === "customer";

    const lineFilter = and(
      accountId ? eq(jl.accountId, accountId) : undefined,
      partyType && partyId ? and(eq(jl.partyType, partyType as "customer" | "supplier"), eq(jl.partyId, partyId)) : undefined,
      storeId ? eq(je.storeId, storeId) : undefined
    );

    const openingRow = await db
      .select({
        d: sql<number>`coalesce(sum(${jl.debit}), 0)`,
        c: sql<number>`coalesce(sum(${jl.credit}), 0)`,
      })
      .from(jl)
      .innerJoin(je, eq(jl.entryId, je.id))
      .where(and(lineFilter, sql`${je.businessDate} < ${from}`))
      .get();
    const opening = round2(debitNormal ? Number(openingRow?.d ?? 0) - Number(openingRow?.c ?? 0) : Number(openingRow?.c ?? 0) - Number(openingRow?.d ?? 0));

    const rows = await db
      .select({
        lineId: jl.id,
        entryId: je.id,
        entryNumber: je.entryNumber,
        date: je.businessDate,
        memo: je.memo,
        sourceType: je.sourceType,
        code: glAccounts.code,
        accountName: glAccounts.name,
        description: jl.description,
        debit: jl.debit,
        credit: jl.credit,
      })
      .from(jl)
      .innerJoin(je, eq(jl.entryId, je.id))
      .innerJoin(glAccounts, eq(jl.accountId, glAccounts.id))
      .where(and(lineFilter, gte(je.businessDate, from), lte(je.businessDate, to)))
      .orderBy(asc(je.businessDate), asc(je.date), asc(je.createdAt))
      .limit(MAX_LEDGER_LINES + 1)
      .all();

    const truncated = rows.length > MAX_LEDGER_LINES;
    let running = opening;
    let totalDebit = 0;
    let totalCredit = 0;
    const lines = rows.slice(0, MAX_LEDGER_LINES).map((r) => {
      running = round2(running + (debitNormal ? r.debit - r.credit : r.credit - r.debit));
      totalDebit += r.debit;
      totalCredit += r.credit;
      return { ...r, balance: running };
    });

    let partyName: string | null = null;
    if (partyType && partyId) {
      const p =
        partyType === "customer"
          ? await db.select({ name: schema.customers.name }).from(schema.customers).where(eq(schema.customers.id, partyId)).get()
          : await db.select({ name: schema.suppliers.name }).from(schema.suppliers).where(eq(schema.suppliers.id, partyId)).get();
      partyName = p?.name ?? null;
    }

    return c.json({
      from,
      to,
      account: account ? { id: account.id, code: account.code, name: account.name, type: account.type } : null,
      partyName,
      normalSide: debitNormal ? "debit" : "credit",
      openingBalance: opening,
      totalDebit: round2(totalDebit),
      totalCredit: round2(totalCredit),
      closingBalance: running,
      truncated,
      lines,
    });
  })
);

// GET /api/accounting/parties?type=customer|supplier — options for pickers
accountingRoutes.get(
  "/parties",
  handle(MANAGERS, async (c) => {
    const type = c.req.query("type");
    if (type !== "customer" && type !== "supplier") throw new HttpError(400, "type must be customer or supplier");
    const parties =
      type === "customer"
        ? await db.select({ id: schema.customers.id, name: schema.customers.name }).from(schema.customers).orderBy(asc(schema.customers.name)).all()
        : await db.select({ id: schema.suppliers.id, name: schema.suppliers.name }).from(schema.suppliers).orderBy(asc(schema.suppliers.name)).all();
    return c.json({ type, parties });
  })
);

// GET /api/accounting/party-balances?type=customer|supplier&storeId= — who owes / is owed
accountingRoutes.get(
  "/party-balances",
  handle(MANAGERS, async (c, user) => {
    const type = c.req.query("type");
    if (type !== "customer" && type !== "supplier") throw new HttpError(400, "type must be customer or supplier");
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    await freshen(storeId);

    const rows = await db
      .select({
        partyId: jl.partyId,
        debit: sql<number>`coalesce(sum(${jl.debit}), 0)`,
        credit: sql<number>`coalesce(sum(${jl.credit}), 0)`,
      })
      .from(jl)
      .innerJoin(je, eq(jl.entryId, je.id))
      .where(and(eq(jl.partyType, type), storeId ? eq(je.storeId, storeId) : undefined))
      .groupBy(jl.partyId)
      .all();

    const names =
      type === "customer"
        ? await db.select({ id: schema.customers.id, name: schema.customers.name }).from(schema.customers).all()
        : await db.select({ id: schema.suppliers.id, name: schema.suppliers.name }).from(schema.suppliers).all();
    const nameOf = new Map(names.map((n) => [n.id, n.name]));

    const balances = rows
      .filter((r) => r.partyId)
      .map((r) => ({
        partyId: r.partyId!,
        name: nameOf.get(r.partyId!) ?? "Unknown",
        debit: round2(Number(r.debit)),
        credit: round2(Number(r.credit)),
        // Customers owe us (debit); we owe suppliers (credit).
        balance: round2(type === "customer" ? Number(r.debit) - Number(r.credit) : Number(r.credit) - Number(r.debit)),
      }))
      .filter((r) => Math.abs(r.balance) > 0.005 || r.debit > 0 || r.credit > 0)
      .sort((a, b) => b.balance - a.balance);

    return c.json({
      type,
      total: round2(balances.reduce((s, b) => s + b.balance, 0)),
      balances,
    });
  })
);

// ─── Financial statements ───────────────────────────────────────────────────

accountingRoutes.get(
  "/reports/trial-balance",
  handle(MANAGERS, async (c, user) => {
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    const asOf = requireDate(c.req.query("asOf") ?? todayBusinessDate(), "asOf");
    await freshen(storeId);

    const [accounts, totals] = await Promise.all([
      db.select().from(glAccounts).orderBy(asc(glAccounts.code)).all(),
      accountTotals({ storeId, to: asOf }),
    ]);
    const rows = accounts
      .map((a) => {
        const t = totals.get(a.id) ?? { debit: 0, credit: 0 };
        const net = round2(t.debit - t.credit);
        return { id: a.id, code: a.code, name: a.name, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
      })
      .filter((r) => r.debit !== 0 || r.credit !== 0);
    const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
    const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
    return c.json({ asOf, storeId: storeId ?? null, rows, totalDebit, totalCredit, balanced: Math.abs(totalDebit - totalCredit) < 0.01 });
  })
);

accountingRoutes.get(
  "/reports/income-statement",
  handle(MANAGERS, async (c, user) => {
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    const from = requireDate(c.req.query("from"), "from");
    const to = requireDate(c.req.query("to"), "to");
    if (to < from) throw new HttpError(400, "to must not be before from");
    await freshen(storeId);

    const [accounts, totals, settings] = await Promise.all([
      db.select().from(glAccounts).orderBy(asc(glAccounts.code)).all(),
      accountTotals({ storeId, from, to }),
      getSettings(),
    ]);
    const line = (a: (typeof accounts)[number]) => {
      const t = totals.get(a.id) ?? { debit: 0, credit: 0 };
      return { id: a.id, code: a.code, name: a.name, amount: round2(a.type === "income" ? t.credit - t.debit : t.debit - t.credit) };
    };
    const nonZero = (l: { amount: number }) => l.amount !== 0;

    const income = accounts.filter((a) => a.type === "income").map(line).filter(nonZero);
    const costOfSales = accounts.filter((a) => a.type === "expense" && a.subType === "cogs").map(line).filter(nonZero);
    const expenses = accounts.filter((a) => a.type === "expense" && a.subType !== "cogs").map(line).filter(nonZero);
    const sum = (ls: { amount: number }[]) => round2(ls.reduce((s, l) => s + l.amount, 0));
    const totalIncome = sum(income);
    const totalCostOfSales = sum(costOfSales);
    const totalExpenses = sum(expenses);

    // When cost of sales isn't being posted, estimate it from FIFO batch costs so
    // gross margin is still visible. This is a memo — it is NOT in the ledger.
    let estimatedCostOfSales: number | null = null;
    if (!settings.postCogs && totalCostOfSales === 0) {
      const row = await db
        .select({ cost: sql<number>`coalesce(sum(${schema.saleItemBatches.quantity} * ${schema.batches.costPrice}), 0)` })
        .from(schema.saleItemBatches)
        .innerJoin(schema.saleItems, eq(schema.saleItemBatches.saleItemId, schema.saleItems.id))
        .innerJoin(schema.sales, eq(schema.saleItems.saleId, schema.sales.id))
        .innerJoin(schema.batches, eq(schema.saleItemBatches.batchId, schema.batches.id))
        .where(
          and(
            eq(schema.sales.status, "completed"),
            gte(schema.sales.createdAt, dayStartMs(from)),
            lte(schema.sales.createdAt, dayEndMs(to)),
            storeId ? eq(schema.sales.storeId, storeId) : undefined
          )
        )
        .get();
      estimatedCostOfSales = round2(Number(row?.cost ?? 0));
    }

    const grossProfit = round2(totalIncome - totalCostOfSales);
    return c.json({
      from,
      to,
      storeId: storeId ?? null,
      income,
      totalIncome,
      costOfSales,
      totalCostOfSales,
      grossProfit,
      expenses,
      totalExpenses,
      netProfit: round2(grossProfit - totalExpenses),
      estimatedCostOfSales,
      estimatedGrossProfit: estimatedCostOfSales === null ? null : round2(totalIncome - estimatedCostOfSales),
    });
  })
);

accountingRoutes.get(
  "/reports/balance-sheet",
  handle(MANAGERS, async (c, user) => {
    const storeId = await pickStore(user, c.req.query("storeId"), false);
    const asOf = requireDate(c.req.query("asOf") ?? todayBusinessDate(), "asOf");
    await freshen(storeId);

    const [accounts, totals] = await Promise.all([
      db.select().from(glAccounts).orderBy(asc(glAccounts.code)).all(),
      accountTotals({ storeId, to: asOf }),
    ]);
    const bal = (a: (typeof accounts)[number]) => {
      const t = totals.get(a.id) ?? { debit: 0, credit: 0 };
      return round2(isDebitNormal(a.type) ? t.debit - t.credit : t.credit - t.debit);
    };
    const section = (type: string) =>
      accounts
        .filter((a) => a.type === type)
        .map((a) => ({ id: a.id, code: a.code, name: a.name, amount: bal(a) }))
        .filter((l) => l.amount !== 0);
    const sum = (ls: { amount: number }[]) => round2(ls.reduce((s, l) => s + l.amount, 0));

    const assets = section("asset");
    const liabilities = section("liability");
    const equity = section("equity");
    const profitToDate = round2(
      accounts.filter((a) => a.type === "income").reduce((s, a) => s + bal(a), 0) -
        accounts.filter((a) => a.type === "expense").reduce((s, a) => s + bal(a), 0)
    );

    const totalAssets = sum(assets);
    const totalLiabilities = sum(liabilities);
    const totalEquity = round2(sum(equity) + profitToDate);
    return c.json({
      asOf,
      storeId: storeId ?? null,
      assets,
      totalAssets,
      liabilities,
      totalLiabilities,
      equity,
      profitToDate,
      totalEquity,
      difference: round2(totalAssets - totalLiabilities - totalEquity),
      balanced: Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.01,
    });
  })
);

// The cash account code is exported so the client can label things consistently.
accountingRoutes.get(
  "/meta",
  handle(MANAGERS, async (c) => c.json({ cashCode: CASH_CODE, types: ACCOUNT_TYPES }))
);
