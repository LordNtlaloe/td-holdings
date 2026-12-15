// ─────────────────────────────────────────────────────────────────────────────
// Accounting engine — chart of accounts, double-entry posting, journal sync and
// the daily cash book.
//
// How it fits together
//   • The JOURNAL (gl_journal_entries + gl_journal_lines) is the single source
//     of truth. Every report — trial balance, ledgers, P&L, balance sheet and
//     the cash book — is a query over it.
//   • The CASH BOOK is simply account 1000 "Cash on Hand" for one store, shown a
//     day at a time. Balance brought forward (B/F) for a day is the balance of
//     that account at the end of the previous day, so it can never drift.
//   • Sales, cancellations/refunds and manual expenses already live in their own
//     tables. `syncJournal()` turns each of them into exactly one journal entry
//     (guaranteed by a unique index on source type + source id), so running it
//     any number of times — or from several requests at once — is safe, and
//     `routes/sales.ts` / `routes/expenses.ts` did not have to change.
// ─────────────────────────────────────────────────────────────────────────────

import { and, asc, eq, exists, gte, inArray, lt, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import db from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { addDays, dayEndMs, dayNoonMs, dayStartMs, eachDay, toBusinessDate, todayBusinessDate } from "./dates.ts";

const { glAccounts, glJournalEntries: je, glJournalLines: jl, glCashClosings, glSettings } = schema;

// ─── Types ──────────────────────────────────────────────────────────────────

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";
export type Account = typeof glAccounts.$inferSelect;
export type SourceType = (typeof je.$inferInsert)["sourceType"] & string;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface LineInput {
  accountId: string;
  debit?: number;
  credit?: number;
  description?: string | null;
  partyType?: "customer" | "supplier" | null;
  partyId?: string | null;
}

export class HttpError extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 500;
  constructor(status: HttpError["status"], message: string) {
    super(message);
    this.status = status;
  }
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const EPS = 0.005;

function* chunks<T>(items: T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/** Debit-normal types hold their balance as debit − credit; the rest as credit − debit. */
export const isDebitNormal = (type: string) => type === "asset" || type === "expense";

// ─── Chart of accounts ──────────────────────────────────────────────────────

export const CASH_CODE = "1000";
const REVENUE_CODE = "4000";
const COGS_CODE = "5000";
const INVENTORY_CODE = "1200";
const OVER_SHORT_CODE = "6900";
const OTHER_EXPENSE_CODE = "6990";
const OPENING_EQUITY_CODE = "3900";

/**
 * Where a POS payment method lands. Matching is case-insensitive.
 * Change these codes if you restructure the chart of accounts.
 */
const PAYMENT_ACCOUNT: Record<string, string> = {
  cash: "1000",
  card: "1010",
  "bank transfer": "1010",
  mpesa: "1020",
  ecocash: "1020",
  "mobile payment": "1020",
  credit: "1100", // on account → customer receivable (tagged with the customer)
  voucher: "2100", // redeeming a voucher reduces the voucher liability
};

/**
 * ASSUMPTION: expenses entered on the Expenses page are paid out of the shop's
 * cash. If a shop pays them from the bank instead, record that expense through
 * Accounting → Journal, or change this code to "1010".
 */
const EXPENSE_PAID_FROM = CASH_CODE;

const EXPENSE_CATEGORY_ACCOUNT: Record<string, string> = {
  rent: "6010",
  "salaries & wages": "6020",
  salaries: "6020",
  wages: "6020",
  utilities: "6030",
  supplies: "6040",
  transport: "6050",
  maintenance: "6060",
  marketing: "6070",
  insurance: "6080",
  "bank charges": "6090",
  other: OTHER_EXPENSE_CODE,
};

type DefaultAccount = { code: string; name: string; type: AccountType; subType?: string; system?: boolean };

const DEFAULT_ACCOUNTS: DefaultAccount[] = [
  { code: "1000", name: "Cash on Hand", type: "asset", subType: "cash", system: true },
  { code: "1010", name: "Bank Account", type: "asset", subType: "bank" },
  { code: "1020", name: "Mobile Money (M-Pesa / EcoCash)", type: "asset", subType: "bank" },
  { code: "1100", name: "Accounts Receivable", type: "asset", subType: "receivable", system: true },
  { code: "1200", name: "Inventory", type: "asset", subType: "inventory" },
  { code: "1300", name: "Prepayments & Deposits", type: "asset" },
  { code: "1500", name: "Equipment & Fixtures", type: "asset", subType: "fixed" },
  { code: "2000", name: "Accounts Payable", type: "liability", subType: "payable", system: true },
  { code: "2100", name: "Gift Vouchers Outstanding", type: "liability" },
  { code: "2200", name: "VAT Payable", type: "liability" },
  { code: "2300", name: "Accrued Expenses", type: "liability" },
  { code: "2400", name: "Loans Payable", type: "liability" },
  { code: "3000", name: "Owner's Capital", type: "equity" },
  { code: "3100", name: "Retained Earnings", type: "equity", system: true },
  { code: "3200", name: "Owner's Drawings", type: "equity" },
  { code: OPENING_EQUITY_CODE, name: "Opening Balance Equity", type: "equity", system: true },
  { code: REVENUE_CODE, name: "Sales Revenue", type: "income", system: true },
  { code: "4100", name: "Other Income", type: "income" },
  { code: COGS_CODE, name: "Cost of Goods Sold", type: "expense", subType: "cogs", system: true },
  { code: "6010", name: "Rent", type: "expense" },
  { code: "6020", name: "Salaries & Wages", type: "expense" },
  { code: "6030", name: "Utilities", type: "expense" },
  { code: "6040", name: "Supplies", type: "expense" },
  { code: "6050", name: "Transport", type: "expense" },
  { code: "6060", name: "Maintenance", type: "expense" },
  { code: "6070", name: "Marketing", type: "expense" },
  { code: "6080", name: "Insurance", type: "expense" },
  { code: "6090", name: "Bank Charges", type: "expense" },
  { code: OVER_SHORT_CODE, name: "Cash Over / Short", type: "expense", system: true },
  { code: OTHER_EXPENSE_CODE, name: "Other Expenses", type: "expense", system: true },
];

let chartReady = false;

/** Creates any missing default accounts. Cheap after the first call. */
export async function ensureChart() {
  if (chartReady) return;
  const existing = await db.select({ code: glAccounts.code }).from(glAccounts).all();
  const have = new Set(existing.map((a) => a.code));
  const missing = DEFAULT_ACCOUNTS.filter((a) => !have.has(a.code));
  if (missing.length) {
    await db
      .insert(glAccounts)
      .values(
        missing.map((a) => ({
          code: a.code,
          name: a.name,
          type: a.type,
          subType: a.subType ?? null,
          isSystem: a.system ?? false,
        }))
      )
      .onConflictDoNothing()
      .run();
  }
  chartReady = true;
}

async function loadAccounts() {
  await ensureChart();
  const rows = await db.select().from(glAccounts).all();
  return {
    rows,
    byCode: new Map(rows.map((a) => [a.code, a])),
    byId: new Map(rows.map((a) => [a.id, a])),
  };
}
type Chart = Awaited<ReturnType<typeof loadAccounts>>;

function need(chart: Chart, code: string): Account {
  const a = chart.byCode.get(code);
  if (!a) throw new HttpError(500, `Account ${code} is missing from the chart of accounts`);
  return a;
}

/** Finds (or creates) the expense account for an Expenses-page category. */
async function expenseAccountFor(chart: Chart, category: string): Promise<Account> {
  const key = category.trim().toLowerCase();
  const mapped = EXPENSE_CATEGORY_ACCOUNT[key];
  if (mapped && chart.byCode.get(mapped)) return chart.byCode.get(mapped)!;

  const byName = chart.rows.find((a) => a.type === "expense" && a.name.trim().toLowerCase() === key);
  if (byName) return byName;

  const used = chart.rows
    .map((a) => Number(a.code))
    .filter((n) => Number.isInteger(n) && n >= 6100 && n < 6900);
  const code = String((used.length ? Math.max(...used) : 6099) + 1);
  const created = await db
    .insert(glAccounts)
    .values({ code, name: category.trim().slice(0, 60) || "Other", type: "expense" })
    .returning()
    .get();
  chart.rows.push(created);
  chart.byCode.set(created.code, created);
  chart.byId.set(created.id, created);
  return created;
}

// ─── Settings ───────────────────────────────────────────────────────────────

export async function getSetting(key: string): Promise<string | null> {
  const row = await db.select().from(glSettings).where(eq(glSettings.key, key)).get();
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string, tx: Pick<Tx, "insert"> = db) {
  await tx
    .insert(glSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: glSettings.key, set: { value, updatedAt: Date.now() } })
    .run();
}

export async function getSettings() {
  const [startDate, postCogs] = await Promise.all([getSetting("start_date"), getSetting("post_cogs")]);
  return { startDate, postCogs: postCogs === "true" };
}

// ─── Posting ────────────────────────────────────────────────────────────────

interface PostItem {
  id: string;
  entry: Omit<typeof je.$inferInsert, "id">;
  lines: Omit<typeof jl.$inferInsert, "id" | "entryId">[];
}

function normaliseLines(lines: LineInput[]) {
  return lines.map((l) => ({
    accountId: l.accountId,
    debit: round2(Math.max(Number(l.debit) || 0, 0)),
    credit: round2(Math.max(Number(l.credit) || 0, 0)),
    description: l.description?.trim() || null,
    partyType: l.partyType ?? null,
    partyId: l.partyId ?? null,
  }));
}

export function assertBalanced(lines: { debit: number; credit: number }[]) {
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  if (Math.abs(debit - credit) > EPS) {
    throw new HttpError(400, `Entry is out of balance: debits ${debit.toFixed(2)} vs credits ${credit.toFixed(2)}`);
  }
}

/** Inserts entries + lines in small transactions; returns how many entries were new. */
async function insertItems(items: PostItem[]): Promise<number> {
  let inserted = 0;
  for (const group of chunks(items, 40)) {
    for (const item of group) assertBalanced(item.lines.map((l) => ({ debit: l.debit ?? 0, credit: l.credit ?? 0 })));
    await db.transaction(async (tx) => {
      const added = await tx
        .insert(je)
        .values(group.map((i) => ({ id: i.id, ...i.entry })))
        .onConflictDoNothing()
        .returning({ id: je.id })
        .all();
      const ok = new Set(added.map((r) => r.id));
      const lineRows = group
        .filter((i) => ok.has(i.id))
        .flatMap((i) => i.lines.map((l) => ({ entryId: i.id, ...l })));
      for (const part of chunks(lineRows, 80)) await tx.insert(jl).values(part).run();
      inserted += added.length;
    });
  }
  return inserted;
}

/** Next manual journal number, e.g. JV-000012. */
async function nextJournalNumber(tx: Tx): Promise<string> {
  const row = await tx.select().from(glSettings).where(eq(glSettings.key, "journal_seq")).get();
  const next = (row ? Number(row.value) || 0 : 0) + 1;
  await setSetting("journal_seq", String(next), tx);
  return `JV-${String(next).padStart(6, "0")}`;
}

/**
 * The last business day this store has closed. Nothing may be posted by hand on
 * or before it (the closing balances would silently change). Reopen the day first.
 */
export async function lastClosedDate(storeId: string): Promise<string | null> {
  const row = await db
    .select({ d: sql<string | null>`max(${glCashClosings.businessDate})` })
    .from(glCashClosings)
    .where(eq(glCashClosings.storeId, storeId))
    .get();
  return row?.d ?? null;
}

export async function assertDayOpen(storeId: string, businessDate: string) {
  const closed = await lastClosedDate(storeId);
  if (closed && businessDate <= closed) {
    throw new HttpError(
      409,
      `${closed} is already closed for this store. Reopen the cash book from ${closed} to post on ${businessDate}.`
    );
  }
}

export async function assertAfterStart(businessDate: string) {
  const start = await getSetting("start_date");
  if (!start) throw new HttpError(409, "Set up accounting first (start date and opening balances).");
  if (businessDate < start) throw new HttpError(400, `Entries can't be dated before the accounting start date (${start}).`);
  return start;
}

/** Creates one manual (user-entered) balanced journal entry. */
export async function postManualEntry(input: {
  storeId: string;
  businessDate: string;
  memo: string;
  lines: LineInput[];
  userId: string;
  sourceType?: "manual" | "opening" | "reversal" | "cash_variance";
  sourceId?: string | null;
  reversesEntryId?: string | null;
  /** Skip the closed-day check (used only for system-generated entries). */
  skipLock?: boolean;
}) {
  const lines = normaliseLines(input.lines).filter((l) => l.debit > 0 || l.credit > 0);
  if (lines.length < 2) throw new HttpError(400, "An entry needs at least two lines with an amount");
  for (const l of lines) {
    if (l.debit > 0 && l.credit > 0) throw new HttpError(400, "A line can't have both a debit and a credit");
  }
  assertBalanced(lines);

  const chart = await loadAccounts();
  for (const l of lines) {
    const acct = chart.byId.get(l.accountId);
    if (!acct) throw new HttpError(400, "Unknown account on one of the lines");
    if (!acct.isActive) throw new HttpError(400, `Account ${acct.code} ${acct.name} is inactive`);
    if (l.partyType && !l.partyId) throw new HttpError(400, "Choose the customer or supplier for the tagged line");
  }
  if (!input.skipLock) await assertDayOpen(input.storeId, input.businessDate);

  const id = crypto.randomUUID();
  await db.transaction(async (tx) => {
    const entryNumber =
      input.sourceType === "cash_variance" ? `CV-${id.slice(0, 8).toUpperCase()}` : await nextJournalNumber(tx);
    await tx
      .insert(je)
      .values({
        id,
        entryNumber,
        storeId: input.storeId,
        businessDate: input.businessDate,
        date: input.sourceType === "cash_variance" ? dayEndMs(input.businessDate) : dayNoonMs(input.businessDate),
        memo: input.memo.trim() || null,
        sourceType: input.sourceType ?? "manual",
        sourceId: input.sourceId ?? null,
        reversesEntryId: input.reversesEntryId ?? null,
        createdBy: input.userId,
      })
      .run();
    for (const part of chunks(lines, 80)) await tx.insert(jl).values(part.map((l) => ({ entryId: id, ...l }))).run();
  });
  return id;
}

// ─── Syncing sales / expenses into the journal ──────────────────────────────

interface SplitLike {
  method: string;
  amount: number;
}

function splitsOf(sale: typeof schema.sales.$inferSelect): SplitLike[] {
  const total = round2(sale.totalAmount);
  const fallback: SplitLike[] = [{ method: sale.paymentMethod || "Cash", amount: total }];
  if (!sale.paymentSplits) return fallback;
  try {
    const parsed = JSON.parse(sale.paymentSplits);
    if (!Array.isArray(parsed)) return fallback;
    const splits = parsed
      .map((p: any) => ({ method: String(p?.method ?? ""), amount: round2(Number(p?.amount) || 0) }))
      .filter((p) => p.amount > 0 && p.method);
    const sum = splits.reduce((s, p) => s + p.amount, 0);
    // Old/migrated rows occasionally disagree with the total; trust the total.
    return splits.length && Math.abs(sum - total) <= 0.01 ? splits : fallback;
  } catch {
    return fallback;
  }
}

function paymentAccount(chart: Chart, method: string): Account {
  const code = PAYMENT_ACCOUNT[method.trim().toLowerCase()] ?? "1010";
  return need(chart, code);
}

async function costOfSales(saleIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const part of chunks(saleIds, 200)) {
    const rows = await db
      .select({
        saleId: schema.saleItems.saleId,
        cost: sql<number>`coalesce(sum(${schema.saleItemBatches.quantity} * ${schema.batches.costPrice}), 0)`,
      })
      .from(schema.saleItemBatches)
      .innerJoin(schema.saleItems, eq(schema.saleItemBatches.saleItemId, schema.saleItems.id))
      .innerJoin(schema.batches, eq(schema.saleItemBatches.batchId, schema.batches.id))
      .where(inArray(schema.saleItems.saleId, part))
      .groupBy(schema.saleItems.saleId)
      .all();
    for (const r of rows) out.set(r.saleId, round2(Number(r.cost) || 0));
  }
  return out;
}

const shortId = (id: string) => id.slice(0, 8).toUpperCase();

async function postSales(chart: Chart, startMs: number, storeId: string | undefined, budget: number, postCogs: boolean) {
  const rows = await db
    .select()
    .from(schema.sales)
    .where(
      and(
        gte(schema.sales.createdAt, startMs),
        storeId ? eq(schema.sales.storeId, storeId) : undefined,
        notExists(
          db
            .select({ one: sql`1` })
            .from(je)
            .where(and(eq(je.sourceType, "sale"), eq(je.sourceId, schema.sales.id)))
        )
      )
    )
    .orderBy(asc(schema.sales.createdAt))
    .limit(budget)
    .all();
  if (!rows.length) return { count: 0, full: false };

  const costs = postCogs ? await costOfSales(rows.map((r) => r.id)) : new Map<string, number>();
  const revenue = need(chart, REVENUE_CODE);

  const items: PostItem[] = rows.map((sale) => {
    const lines: PostItem["lines"] = [];
    const total = round2(sale.totalAmount);
    for (const split of splitsOf(sale)) {
      const acct = paymentAccount(chart, split.method);
      const onAccount = acct.code === "1100";
      lines.push({
        accountId: acct.id,
        debit: split.amount,
        credit: 0,
        description: split.method,
        partyType: onAccount && sale.customerId ? "customer" : null,
        partyId: onAccount && sale.customerId ? sale.customerId : null,
      });
    }
    lines.push({ accountId: revenue.id, debit: 0, credit: total, description: "Sales" });
    const cost = costs.get(sale.id) ?? 0;
    if (cost > 0) {
      lines.push({ accountId: need(chart, COGS_CODE).id, debit: cost, credit: 0, description: "Cost of sales" });
      lines.push({ accountId: need(chart, INVENTORY_CODE).id, debit: 0, credit: cost, description: "Stock sold" });
    }
    return {
      id: crypto.randomUUID(),
      entry: {
        entryNumber: `SAL-${shortId(sale.id)}`,
        storeId: sale.storeId,
        businessDate: toBusinessDate(sale.createdAt),
        date: sale.createdAt,
        memo: `POS sale ${shortId(sale.id)}`,
        sourceType: "sale",
        sourceId: sale.id,
      },
      lines,
    };
  });
  const count = await insertItems(items);
  return { count, full: rows.length >= budget };
}

/** Swaps debits and credits of existing entries into new reversal entries. */
async function reverseEntries(
  originals: (typeof je.$inferSelect)[],
  build: (o: typeof je.$inferSelect) => { sourceType: SourceType; entryNumber: string; date: number; memo: string; sourceId: string }
): Promise<number> {
  if (!originals.length) return 0;
  const lineRows: (typeof jl.$inferSelect)[] = [];
  for (const part of chunks(
    originals.map((o) => o.id),
    200
  )) {
    lineRows.push(...(await db.select().from(jl).where(inArray(jl.entryId, part)).all()));
  }
  const byEntry = new Map<string, (typeof jl.$inferSelect)[]>();
  for (const l of lineRows) byEntry.set(l.entryId, [...(byEntry.get(l.entryId) ?? []), l]);

  const items: PostItem[] = originals.map((o) => {
    const b = build(o);
    return {
      id: crypto.randomUUID(),
      entry: {
        entryNumber: b.entryNumber,
        storeId: o.storeId,
        businessDate: toBusinessDate(b.date),
        date: b.date,
        memo: b.memo,
        sourceType: b.sourceType,
        sourceId: b.sourceId,
        reversesEntryId: o.id,
      },
      lines: (byEntry.get(o.id) ?? []).map((l) => ({
        accountId: l.accountId,
        debit: l.credit,
        credit: l.debit,
        description: l.description,
        partyType: l.partyType,
        partyId: l.partyId,
      })),
    };
  });
  return insertItems(items);
}

async function postSaleReversals(startMs: number, storeId: string | undefined, budget: number) {
  const cancelled = await db
    .select()
    .from(schema.sales)
    .where(
      and(
        inArray(schema.sales.status, ["cancelled", "voided", "refunded"]),
        gte(schema.sales.cancelledAt, startMs),
        storeId ? eq(schema.sales.storeId, storeId) : undefined,
        exists(
          db.select({ one: sql`1` }).from(je).where(and(eq(je.sourceType, "sale"), eq(je.sourceId, schema.sales.id)))
        ),
        notExists(
          db
            .select({ one: sql`1` })
            .from(je)
            .where(and(eq(je.sourceType, "sale_reversal"), eq(je.sourceId, schema.sales.id)))
        )
      )
    )
    .limit(budget)
    .all();
  if (!cancelled.length) return { count: 0, full: false };

  const saleById = new Map(cancelled.map((s) => [s.id, s]));
  const originals: (typeof je.$inferSelect)[] = [];
  for (const part of chunks([...saleById.keys()], 200)) {
    originals.push(
      ...(await db
        .select()
        .from(je)
        .where(and(eq(je.sourceType, "sale"), inArray(je.sourceId, part)))
        .all())
    );
  }
  const count = await reverseEntries(originals, (o) => {
    const sale = saleById.get(o.sourceId!)!;
    return {
      sourceType: "sale_reversal",
      sourceId: sale.id,
      entryNumber: `SRV-${shortId(sale.id)}`,
      date: sale.cancelledAt ?? Date.now(),
      memo: `Sale ${shortId(sale.id)} ${sale.status}${sale.cancelledReason ? ` — ${sale.cancelledReason}` : ""}`,
    };
  });
  return { count, full: cancelled.length >= budget };
}

async function postExpenses(chart: Chart, startMs: number, storeId: string | undefined, budget: number) {
  const L = schema.ledgerEntries;
  const rows = await db
    .select()
    .from(L)
    .where(
      and(
        eq(L.type, "expense"),
        eq(L.referenceType, "manual"),
        gte(L.date, startMs),
        storeId ? eq(L.storeId, storeId) : undefined,
        notExists(
          db
            .select({ one: sql`1` })
            .from(je)
            .where(and(eq(je.sourceType, "expense"), eq(je.sourceId, L.id)))
        )
      )
    )
    .orderBy(asc(L.date))
    .limit(budget)
    .all();
  if (!rows.length) return { count: 0, full: false };

  const paidFrom = need(chart, EXPENSE_PAID_FROM);
  const items: PostItem[] = [];
  for (const e of rows) {
    const acct = await expenseAccountFor(chart, e.category);
    const amount = round2(e.amount);
    items.push({
      id: crypto.randomUUID(),
      entry: {
        entryNumber: `EXP-${shortId(e.id)}`,
        storeId: e.storeId,
        businessDate: toBusinessDate(e.date),
        date: e.date,
        memo: e.description ? `${e.category} — ${e.description}` : e.category,
        sourceType: "expense",
        sourceId: e.id,
      },
      lines: [
        { accountId: acct.id, debit: amount, credit: 0, description: e.description },
        { accountId: paidFrom.id, debit: 0, credit: amount, description: e.category },
      ],
    });
  }
  const count = await insertItems(items);
  return { count, full: rows.length >= budget };
}

/** An expense deleted on the Expenses page leaves an orphaned entry — reverse it today. */
async function postExpenseReversals(storeId: string | undefined, budget: number) {
  const rev = alias(je, "rev");
  const orphans = await db
    .select()
    .from(je)
    .where(
      and(
        eq(je.sourceType, "expense"),
        storeId ? eq(je.storeId, storeId) : undefined,
        notExists(db.select({ one: sql`1` }).from(schema.ledgerEntries).where(eq(schema.ledgerEntries.id, je.sourceId))),
        notExists(
          db
            .select({ one: sql`1` })
            .from(rev)
            .where(and(eq(rev.sourceType, "expense_reversal"), eq(rev.sourceId, je.sourceId)))
        )
      )
    )
    .limit(budget)
    .all();
  const count = await reverseEntries(orphans, (o) => ({
    sourceType: "expense_reversal",
    sourceId: o.sourceId!,
    entryNumber: `XRV-${shortId(o.sourceId!)}`,
    date: Date.now(),
    memo: `Expense deleted — ${o.memo ?? ""}`.trim(),
  }));
  return { count, full: orphans.length >= budget };
}

export interface SyncResult {
  configured: boolean;
  posted: number;
  /** True when the per-call budget was hit and another sync call is needed. */
  pending: boolean;
}

/**
 * Posts every sale, cancellation and expense (on/after the accounting start date)
 * that has no journal entry yet. Idempotent. `limit` caps how many records each
 * step handles per call so the first sync of a long history can be done in slices.
 */
export async function syncJournal(opts: { storeId?: string; limit?: number } = {}): Promise<SyncResult> {
  const settings = await getSettings();
  if (!settings.startDate) return { configured: false, posted: 0, pending: false };

  const chart = await loadAccounts();
  const startMs = dayStartMs(settings.startDate);
  const budget = opts.limit ?? 400;

  const sales = await postSales(chart, startMs, opts.storeId, budget, settings.postCogs);
  const reversals = await postSaleReversals(startMs, opts.storeId, budget);
  const expenses = await postExpenses(chart, startMs, opts.storeId, budget);
  const expenseReversals = await postExpenseReversals(opts.storeId, budget);

  return {
    configured: true,
    posted: sales.count + reversals.count + expenses.count + expenseReversals.count,
    pending: sales.full || reversals.full || expenses.full || expenseReversals.full,
  };
}

/** Drains the backlog completely (bounded), for operations that need a full picture. */
export async function syncJournalFully(storeId?: string): Promise<SyncResult> {
  let total = 0;
  for (let i = 0; i < 40; i++) {
    const r = await syncJournal({ storeId, limit: 500 });
    if (!r.configured) return r;
    total += r.posted;
    if (!r.pending) return { configured: true, posted: total, pending: false };
  }
  return { configured: true, posted: total, pending: true };
}

/**
 * Deletes the auto-posted sale/expense entries on days that are still open and
 * posts them again. Use after editing a sale's payment method or deleting an
 * expense so the books pick the change up. Closed days are never touched.
 */
export async function rebuildOpenDays(storeId: string): Promise<number> {
  const closed = await lastClosedDate(storeId);
  const conds = and(
    eq(je.storeId, storeId),
    inArray(je.sourceType, ["sale", "sale_reversal", "expense", "expense_reversal"]),
    closed ? sql`${je.businessDate} > ${closed}` : undefined
  );
  const victims = await db.select({ id: je.id }).from(je).where(conds).all();
  let removed = 0;
  for (const part of chunks(
    victims.map((v) => v.id),
    200
  )) {
    await db.transaction(async (tx) => {
      await tx.delete(jl).where(inArray(jl.entryId, part)).run();
      await tx.delete(je).where(inArray(je.id, part)).run();
    });
    removed += part.length;
  }
  return removed;
}

// ─── Balances & ledgers ─────────────────────────────────────────────────────

export interface BalanceFilter {
  storeId?: string;
  /** Inclusive business-date bounds. */
  from?: string;
  to?: string;
  /** Strictly before this business date. */
  before?: string;
}

function entryConditions(f: BalanceFilter) {
  return [
    f.storeId ? eq(je.storeId, f.storeId) : undefined,
    f.from ? gte(je.businessDate, f.from) : undefined,
    f.to ? lte(je.businessDate, f.to) : undefined,
    f.before ? lt(je.businessDate, f.before) : undefined,
  ];
}

/** Debit and credit totals per account. */
export async function accountTotals(f: BalanceFilter) {
  const rows = await db
    .select({
      accountId: jl.accountId,
      debit: sql<number>`coalesce(sum(${jl.debit}), 0)`,
      credit: sql<number>`coalesce(sum(${jl.credit}), 0)`,
    })
    .from(jl)
    .innerJoin(je, eq(jl.entryId, je.id))
    .where(and(...entryConditions(f)))
    .groupBy(jl.accountId)
    .all();
  return new Map(rows.map((r) => [r.accountId, { debit: round2(Number(r.debit)), credit: round2(Number(r.credit)) }]));
}

export async function cashAccount(): Promise<Account> {
  return need(await loadAccounts(), CASH_CODE);
}

/** Cash on hand for a store at the START of `date` — i.e. the balance brought forward. */
export async function cashBalanceBefore(storeId: string, date: string): Promise<number> {
  const cash = await cashAccount();
  const row = await db
    .select({ bal: sql<number>`coalesce(sum(${jl.debit} - ${jl.credit}), 0)` })
    .from(jl)
    .innerJoin(je, eq(jl.entryId, je.id))
    .where(and(eq(jl.accountId, cash.id), eq(je.storeId, storeId), lt(je.businessDate, date)))
    .get();
  return round2(Number(row?.bal ?? 0));
}

/** Cash receipts / payments per day over a range. */
export async function cashMovementsByDay(storeId: string, from: string, to: string) {
  const cash = await cashAccount();
  const rows = await db
    .select({
      date: je.businessDate,
      debit: sql<number>`coalesce(sum(${jl.debit}), 0)`,
      credit: sql<number>`coalesce(sum(${jl.credit}), 0)`,
    })
    .from(jl)
    .innerJoin(je, eq(jl.entryId, je.id))
    .where(and(eq(jl.accountId, cash.id), eq(je.storeId, storeId), gte(je.businessDate, from), lte(je.businessDate, to)))
    .groupBy(je.businessDate)
    .all();
  return new Map(rows.map((r) => [r.date, { receipts: round2(Number(r.debit)), payments: round2(Number(r.credit)) }]));
}

export interface CashRow {
  key: string;
  kind: SourceType;
  label: string;
  narration: string | null;
  counterAccount: string | null;
  count: number;
  amount: number;
  at: number;
  entryId: string | null;
  entryNumber: string | null;
}

/**
 * The two columns of a classic cash book for one day. POS sales (and sale
 * reversals) are collapsed into one row each, since a busy till can have
 * hundreds; every other movement is listed on its own.
 */
export async function cashBookDay(storeId: string, date: string) {
  const chart = await loadAccounts();
  const cash = need(chart, CASH_CODE);

  const lines = await db
    .select({
      entryId: je.id,
      entryNumber: je.entryNumber,
      memo: je.memo,
      sourceType: je.sourceType,
      at: je.date,
      createdAt: je.createdAt,
      debit: jl.debit,
      credit: jl.credit,
      description: jl.description,
    })
    .from(jl)
    .innerJoin(je, eq(jl.entryId, je.id))
    .where(and(eq(jl.accountId, cash.id), eq(je.storeId, storeId), eq(je.businessDate, date)))
    .orderBy(asc(je.date), asc(je.createdAt))
    .all();

  // The "other side" of each non-sale entry (e.g. Bank Account for a deposit).
  const detailIds = [...new Set(lines.filter((l) => l.sourceType !== "sale" && l.sourceType !== "sale_reversal").map((l) => l.entryId))];
  const counters = new Map<string, string>();
  for (const part of chunks(detailIds, 200)) {
    const others = await db
      .select({ entryId: jl.entryId, accountId: jl.accountId })
      .from(jl)
      .where(and(inArray(jl.entryId, part), sql`${jl.accountId} <> ${cash.id}`))
      .all();
    for (const o of others) {
      const name = chart.byId.get(o.accountId);
      if (!name) continue;
      const label = `${name.code} ${name.name}`;
      counters.set(o.entryId, counters.has(o.entryId) ? `${counters.get(o.entryId)}, ${label}` : label);
    }
  }

  const receipts: CashRow[] = [];
  const payments: CashRow[] = [];
  const grouped = new Map<string, CashRow>();

  for (const l of lines) {
    const net = round2(l.debit - l.credit);
    if (net === 0) continue;
    const side = net > 0 ? receipts : payments;
    const amount = Math.abs(net);

    if (l.sourceType === "sale" || l.sourceType === "sale_reversal") {
      const key = `${l.sourceType}:${net > 0 ? "in" : "out"}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.amount = round2(existing.amount + amount);
        existing.count += 1;
      } else {
        const row: CashRow = {
          key,
          kind: l.sourceType,
          label: l.sourceType === "sale" ? "Cash sales" : "Cash refunds / cancelled sales",
          narration: null,
          counterAccount: l.sourceType === "sale" ? "4000 Sales Revenue" : null,
          count: 1,
          amount,
          at: l.at,
          entryId: null,
          entryNumber: null,
        };
        grouped.set(key, row);
        side.push(row);
      }
      continue;
    }

    side.push({
      key: `${l.entryId}:${side.length}`,
      kind: l.sourceType,
      label: l.memo || l.description || "Cash movement",
      narration: l.description && l.description !== l.memo ? l.description : null,
      counterAccount: counters.get(l.entryId) ?? null,
      count: 1,
      amount,
      at: l.at,
      entryId: l.entryId,
      entryNumber: l.entryNumber,
    });
  }

  const totalReceipts = round2(receipts.reduce((s, r) => s + r.amount, 0));
  const totalPayments = round2(payments.reduce((s, r) => s + r.amount, 0));
  return { receipts, payments, totalReceipts, totalPayments };
}

// ─── Day close ──────────────────────────────────────────────────────────────

export async function closeCashDay(input: {
  storeId: string;
  date: string;
  countedBalance: number | null;
  notes?: string;
  userId: string;
}) {
  const { storeId, date } = input;
  if (date > todayBusinessDate()) throw new HttpError(400, "You can't close a day that hasn't happened yet");
  await assertAfterStart(date);

  const already = await db
    .select()
    .from(glCashClosings)
    .where(and(eq(glCashClosings.storeId, storeId), eq(glCashClosings.businessDate, date)))
    .get();
  if (already) throw new HttpError(409, `${date} is already closed`);

  const sync = await syncJournalFully(storeId);
  if (sync.pending) throw new HttpError(409, "Sales are still being posted to the ledger — try again in a moment");

  const opening = await cashBalanceBefore(storeId, date);
  const move = (await cashMovementsByDay(storeId, date, date)).get(date) ?? { receipts: 0, payments: 0 };
  const expected = round2(opening + move.receipts - move.payments);

  let counted: number | null = null;
  let variance = 0;
  if (input.countedBalance !== null) {
    counted = round2(input.countedBalance);
    if (!Number.isFinite(counted) || counted < 0) throw new HttpError(400, "Counted cash must be zero or more");
    variance = round2(counted - expected);
  }

  const closingId = crypto.randomUUID();
  if (Math.abs(variance) > EPS) {
    const chart = await loadAccounts();
    const cash = need(chart, CASH_CODE);
    const overShort = need(chart, OVER_SHORT_CODE);
    await postManualEntry({
      storeId,
      businessDate: date,
      memo: `Cash ${variance > 0 ? "over" : "short"} on ${date} (expected ${expected.toFixed(2)}, counted ${counted!.toFixed(2)})`,
      userId: input.userId,
      sourceType: "cash_variance",
      sourceId: closingId,
      skipLock: true,
      lines:
        variance > 0
          ? [
              { accountId: cash.id, debit: variance },
              { accountId: overShort.id, credit: variance },
            ]
          : [
              { accountId: overShort.id, debit: -variance },
              { accountId: cash.id, credit: -variance },
            ],
    });
  }

  const row = await db
    .insert(glCashClosings)
    .values({
      id: closingId,
      storeId,
      businessDate: date,
      openingBalance: opening,
      receipts: move.receipts,
      payments: move.payments,
      expectedClosing: expected,
      countedBalance: counted,
      variance,
      closingBalance: counted ?? expected,
      notes: input.notes?.trim() || null,
      closedBy: input.userId,
    })
    .returning()
    .get();
  return row;
}

export async function reopenCashDay(storeId: string, date: string) {
  const closing = await db
    .select()
    .from(glCashClosings)
    .where(and(eq(glCashClosings.storeId, storeId), eq(glCashClosings.businessDate, date)))
    .get();
  if (!closing) throw new HttpError(404, `${date} isn't closed`);
  const latest = await lastClosedDate(storeId);
  if (latest && latest !== date) {
    throw new HttpError(409, `Reopen the most recent closed day (${latest}) first — days must be reopened newest to oldest`);
  }
  await db.transaction(async (tx) => {
    const variance = await tx
      .select({ id: je.id })
      .from(je)
      .where(and(eq(je.sourceType, "cash_variance"), eq(je.sourceId, closing.id)))
      .all();
    const ids = variance.map((v) => v.id);
    if (ids.length) {
      await tx.delete(jl).where(inArray(jl.entryId, ids)).run();
      await tx.delete(je).where(inArray(je.id, ids)).run();
    }
    await tx.delete(glCashClosings).where(eq(glCashClosings.id, closing.id)).run();
  });
}

// ─── Reversal of a manual entry ─────────────────────────────────────────────

export async function reverseJournalEntry(entryId: string, userId: string, reason?: string) {
  const original = await db.select().from(je).where(eq(je.id, entryId)).get();
  if (!original) throw new HttpError(404, "Entry not found");
  if (original.status === "reversed") throw new HttpError(409, "This entry has already been reversed");
  if (original.sourceType === "reversal" || original.sourceType.endsWith("_reversal")) {
    throw new HttpError(400, "A reversal can't be reversed — post a new entry instead");
  }
  if (original.sourceType === "cash_variance") {
    throw new HttpError(400, "Cash over/short entries are removed by reopening the day");
  }
  if (original.sourceType === "sale" || original.sourceType === "expense") {
    throw new HttpError(
      400,
      original.sourceType === "sale"
        ? "Cancel or refund the sale from Sales — the ledger follows automatically"
        : "Delete the expense from Expenses — the ledger follows automatically"
    );
  }

  const lines = await db.select().from(jl).where(eq(jl.entryId, entryId)).all();
  const today = todayBusinessDate();
  const id = await postManualEntry({
    storeId: original.storeId,
    businessDate: today,
    memo: `Reversal of ${original.entryNumber}${reason ? ` — ${reason}` : ""}`,
    userId,
    sourceType: "reversal",
    sourceId: original.id,
    reversesEntryId: original.id,
    lines: lines.map((l) => ({
      accountId: l.accountId,
      debit: l.credit,
      credit: l.debit,
      description: l.description,
      partyType: l.partyType,
      partyId: l.partyId,
    })),
  });
  await db.update(je).set({ status: "reversed" }).where(eq(je.id, original.id)).run();
  return id;
}

// ─── Opening balances ───────────────────────────────────────────────────────

export async function postOpeningBalances(input: {
  storeId: string;
  balances: { accountId: string; amount: number }[];
  userId: string;
}) {
  const start = await getSetting("start_date");
  if (!start) throw new HttpError(409, "Set the accounting start date first");

  const chart = await loadAccounts();
  const equity = need(chart, OPENING_EQUITY_CODE);

  const existing = await db
    .select()
    .from(je)
    .where(and(eq(je.sourceType, "opening"), eq(je.storeId, input.storeId)))
    .all();
  if (existing.some((e) => e.status === "posted")) {
    throw new HttpError(409, "Opening balances were already posted for this store. Reverse that entry in the Journal first.");
  }

  let debitTotal = 0;
  let creditTotal = 0;
  const lines: LineInput[] = [];
  for (const b of input.balances) {
    const amount = round2(Number(b.amount));
    if (!Number.isFinite(amount) || amount < 0) throw new HttpError(400, "Opening balances can't be negative");
    if (amount === 0) continue;
    const acct = chart.byId.get(b.accountId);
    if (!acct || !["asset", "liability", "equity"].includes(acct.type) || acct.code === OPENING_EQUITY_CODE) {
      throw new HttpError(400, "Opening balances can only be set on asset, liability and equity accounts");
    }
    if (acct.type === "asset") {
      debitTotal += amount;
      lines.push({ accountId: acct.id, debit: amount, description: "Opening balance" });
    } else {
      creditTotal += amount;
      lines.push({ accountId: acct.id, credit: amount, description: "Opening balance" });
    }
  }
  if (!lines.length) throw new HttpError(400, "Enter at least one opening balance");

  const plug = round2(debitTotal - creditTotal);
  if (plug > 0) lines.push({ accountId: equity.id, credit: plug, description: "Balancing figure" });
  else if (plug < 0) lines.push({ accountId: equity.id, debit: -plug, description: "Balancing figure" });

  const sourceId = existing.length ? `${input.storeId}:${Date.now()}` : input.storeId;
  // Dated the day BEFORE the start date, so on the first day it shows up as the
  // balance brought forward rather than as a receipt.
  const openingDate = addDays(start, -1);
  return postManualEntry({
    storeId: input.storeId,
    businessDate: openingDate,
    memo: `Opening balances as at ${openingDate} (brought forward to ${start})`,
    userId: input.userId,
    sourceType: "opening",
    sourceId,
    lines,
  });
}

// ─── Re-exports used by the routes ──────────────────────────────────────────
export { addDays, dayStartMs, dayEndMs, eachDay, toBusinessDate, todayBusinessDate };
