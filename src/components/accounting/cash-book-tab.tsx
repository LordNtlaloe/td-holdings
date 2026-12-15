"use client";

import { useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import { cn } from "@/lib/utils";
import { btnDark, btnIcon, btnOutline, card, downloadCsv, fieldCls } from "#/components/expenses";
import { KpiCard } from "#/components/expenses";
import type { Account, AcctContext, CashBook, CashDay, CashRow } from "./types";
import { CashTransactionDialog } from "./cash-transaction-dialog";
import { CloseDayDialog } from "./close-day-dialog";
import { Empty, Notice, Pill, Section, formatMoney, numCls, prettyDate, shiftYmd, shortDate, tdCls, thCls, useAcctAction } from "./shared";

export function CashBookTab({ ctx }: { ctx: AcctContext }) {
  const [date, setDate] = useState(ctx.today);
  const [txOpen, setTxOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);

  const { data: book } = useApiQuery<CashBook>("acct.cashbook", "/api/accounting/cash-book", { storeId: ctx.storeId, date });
  const { data: daysData } = useApiQuery<{ days: CashDay[] }>("acct.cashdays", "/api/accounting/cash-book/days", {
    storeId: ctx.storeId,
    month: date.slice(0, 7),
  });
  const { data: accountsData } = useApiQuery<{ accounts: Account[] }>("acct.accounts", "/api/accounting/accounts", { storeId: ctx.storeId });

  const reopen = useAcctAction((vars: { storeId: string; date: string }) => api.post("/api/accounting/cash-book/reopen", vars));

  const canMove = (days: number) => {
    const next = shiftYmd(date, days);
    return next <= ctx.today && next >= ctx.startDate;
  };

  const handleReopen = async () => {
    if (!book || !window.confirm(`Reopen ${prettyDate(book.date)}? Any cash over/short entry for the day is removed and the day can be edited again.`)) return;
    try {
      await reopen.mutateAsync({ storeId: ctx.storeId, date: book.date });
      toast.success("Day reopened");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't reopen the day");
    }
  };

  const exportMonth = () => {
    const rows: (string | number)[][] = [["Date", "Brought forward", "Cash in", "Cash out", "Carried forward", "Counted", "Variance", "Status"]];
    for (const d of daysData?.days ?? []) {
      rows.push([d.date, d.openingBalance, d.receipts, d.payments, d.closingBalance, d.countedBalance ?? "", d.variance, d.closed ? "Closed" : "Open"]);
    }
    downloadCsv(`cash-book-${ctx.storeName}-${date.slice(0, 7)}.csv`.replace(/\s+/g, "-"), rows);
  };

  const closed = !!book?.closing;
  const isFuture = date > ctx.today;

  return (
    <div className="flex flex-col gap-4">
      {/* Day navigation + actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous day" disabled={!canMove(-1)} onClick={() => setDate(shiftYmd(date, -1))} className={cn(btnIcon, "disabled:opacity-40")}>
            ‹
          </button>
          <input
            type="date"
            aria-label="Cash book date"
            value={date}
            min={ctx.startDate}
            max={ctx.today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className={fieldCls}
          />
          <button type="button" aria-label="Next day" disabled={!canMove(1)} onClick={() => setDate(shiftYmd(date, 1))} className={cn(btnIcon, "disabled:opacity-40")}>
            ›
          </button>
          {date !== ctx.today && (
            <button type="button" className={cn(btnOutline, "ml-2")} onClick={() => setDate(ctx.today)}>
              Today
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnOutline} disabled={!book || closed || isFuture} onClick={() => setTxOpen(true)}>
            Cash in / out
          </button>
          {closed ? (
            ctx.isAdmin && (
              <button type="button" className={btnOutline} onClick={handleReopen} disabled={reopen.isPending}>
                Reopen day
              </button>
            )
          ) : (
            <button type="button" className={btnDark} disabled={!book || isFuture} onClick={() => setCloseOpen(true)}>
              Close day
            </button>
          )}
        </div>
      </div>

      {/* Warnings */}
      {book && !book.previous.beforeStart && !book.previous.closed && book.openingBalance !== 0 && (
        <Notice tone="warn">
          <span>
            {prettyDate(book.previous.date)} hasn't been closed. The balance brought forward ({formatMoney(book.openingBalance)}) is calculated from the ledger.
          </span>
          <button type="button" className={btnOutline} onClick={() => setDate(book.previous.date)}>
            Go to {shortDate(book.previous.date)}
          </button>
        </Notice>
      )}
      {book && closed && Math.abs(book.staleBy) >= 0.005 && (
        <Notice tone="bad">
          <span>
            Transactions worth {formatMoney(book.staleBy)} were posted to this day after it was closed. Reopen the day and close it again so the carried-forward balance is right.
          </span>
        </Notice>
      )}
      {book?.pending && <Notice tone="info">Still posting older sales to the ledger — figures will settle in a moment.</Notice>}

      {/* Headline numbers */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        <KpiCard label="Balance brought forward" value={book ? formatMoney(book.openingBalance) : "—"}>
          <span className="text-[#5b6270]">{book?.previous.beforeStart ? "Opening balance" : book ? `From ${shortDate(book.previous.date)}` : ""}</span>
        </KpiCard>
        <KpiCard label="Cash in today" value={book ? formatMoney(book.totalReceipts) : "—"}>
          <span className="text-[#5b6270]">{book ? `${book.receipts.reduce((s, r) => s + r.count, 0)} receipts` : ""}</span>
        </KpiCard>
        <KpiCard label="Cash out today" value={book ? formatMoney(book.totalPayments) : "—"}>
          <span className="text-[#5b6270]">{book ? `${book.payments.reduce((s, r) => s + r.count, 0)} payments` : ""}</span>
        </KpiCard>
        <KpiCard label="Balance carried forward" value={book ? formatMoney(book.closingBalance) : "—"}>
          {book?.closing ? (
            <span className="inline-flex flex-wrap items-center gap-2">
              <Pill tone="good">Closed</Pill>
              {book.closing.countedBalance !== null && (
                <span className="text-[#5b6270]">
                  counted {formatMoney(book.closing.countedBalance)}
                  {Math.abs(book.closing.variance) >= 0.005 && ` (${book.closing.variance > 0 ? "+" : ""}${formatMoney(book.closing.variance)})`}
                </span>
              )}
            </span>
          ) : (
            <Pill tone="warn">Open</Pill>
          )}
        </KpiCard>
      </div>

      {/* The cash book itself: receipts on the left, payments on the right */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Section title={`Cash in · ${ctx.storeName}`}>
          <CashColumn
            rows={book?.receipts ?? []}
            loading={!book}
            leadLabel="Balance brought forward"
            leadAmount={book?.openingBalance ?? 0}
            totalLabel="Total"
            total={(book?.openingBalance ?? 0) + (book?.totalReceipts ?? 0)}
          />
        </Section>
        <Section title="Cash out">
          <CashColumn
            rows={book?.payments ?? []}
            loading={!book}
            trailLabel="Balance carried forward"
            trailAmount={book?.closingBalance ?? 0}
            totalLabel="Total"
            total={(book?.totalPayments ?? 0) + (book?.closingBalance ?? 0)}
          />
        </Section>
      </div>

      {/* Month at a glance */}
      <Section
        title={`Daily balances — ${new Date(`${date.slice(0, 7)}-15T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" })}`}
        actions={
          <button type="button" className={btnOutline} onClick={exportMonth} disabled={!daysData?.days.length}>
            Export CSV
          </button>
        }
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-170 border-collapse text-sm">
            <thead>
              <tr className="text-left">
                <th className={thCls}>Day</th>
                <th className={cn(thCls, "text-right")}>Brought forward</th>
                <th className={cn(thCls, "text-right")}>Cash in</th>
                <th className={cn(thCls, "text-right")}>Cash out</th>
                <th className={cn(thCls, "text-right")}>Carried forward</th>
                <th className={cn(thCls, "text-right")}>Variance</th>
                <th className={thCls}>Status</th>
              </tr>
            </thead>
            <tbody>
              {(daysData?.days ?? [])
                .slice()
                .reverse()
                .map((d) => (
                  <tr
                    key={d.date}
                    onClick={() => setDate(d.date)}
                    className={cn("cursor-pointer border-t border-[#eef0f3] hover:bg-[#f6f7f9]", d.date === date && "bg-[#eef3fe]")}
                  >
                    <td className={tdCls}>{prettyDate(d.date)}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(d.openingBalance)}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(d.receipts)}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(d.payments)}</td>
                    <td className={cn(tdCls, numCls, "font-medium")}>{formatMoney(d.closingBalance)}</td>
                    <td className={cn(tdCls, numCls, Math.abs(d.variance) >= 0.005 && "text-[#9a3d00]")}>
                      {d.closed ? formatMoney(d.variance) : "—"}
                    </td>
                    <td className={tdCls}>{d.closed ? <Pill tone="good">Closed</Pill> : <Pill tone="muted">Open</Pill>}</td>
                  </tr>
                ))}
              {!daysData?.days.length && (
                <tr>
                  <td colSpan={7}>
                    <Empty>No days to show for this month yet.</Empty>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Section>

      {book && (
        <>
          <CashTransactionDialog open={txOpen} onOpenChange={setTxOpen} ctx={ctx} date={date} accounts={accountsData?.accounts ?? []} />
          <CloseDayDialog open={closeOpen} onOpenChange={setCloseOpen} ctx={ctx} book={book} />
        </>
      )}
    </div>
  );
}

function CashColumn({
  rows,
  loading,
  leadLabel,
  leadAmount,
  trailLabel,
  trailAmount,
  totalLabel,
  total,
}: {
  rows: CashRow[];
  loading: boolean;
  leadLabel?: string;
  leadAmount?: number;
  trailLabel?: string;
  trailAmount?: number;
  totalLabel: string;
  total: number;
}) {
  if (loading) return <Empty>Loading…</Empty>;
  return (
    <div className={cn("overflow-x-auto", card, "border-0 p-0")}>
      <table className="w-full border-collapse text-sm">
        <tbody>
          {leadLabel !== undefined && (
            <tr className="bg-[#f6f7f9]">
              <td className={cn(tdCls, "font-medium italic")}>{leadLabel}</td>
              <td className={cn(tdCls, numCls, "font-medium")}>{formatMoney(leadAmount ?? 0)}</td>
            </tr>
          )}
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-[#eef0f3]">
              <td className={tdCls}>
                <div className="font-medium">
                  {row.label}
                  {row.count > 1 && <span className="ml-1.5 font-normal text-[#5b6270]">({row.count})</span>}
                </div>
                {(row.counterAccount || row.entryNumber) && (
                  <div className="text-xs text-[#5b6270]">{[row.counterAccount, row.entryNumber].filter(Boolean).join(" · ")}</div>
                )}
              </td>
              <td className={cn(tdCls, numCls)}>{formatMoney(row.amount)}</td>
            </tr>
          ))}
          {rows.length === 0 && leadLabel === undefined && (
            <tr>
              <td colSpan={2} className="py-6 text-center text-[#5b6270]">
                No cash paid out.
              </td>
            </tr>
          )}
          {rows.length === 0 && leadLabel !== undefined && (
            <tr className="border-t border-[#eef0f3]">
              <td colSpan={2} className="py-4 text-center text-[#5b6270]">
                No cash received yet.
              </td>
            </tr>
          )}
          {trailLabel !== undefined && (
            <tr className="border-t border-[#eef0f3] bg-[#f6f7f9]">
              <td className={cn(tdCls, "font-medium italic")}>{trailLabel}</td>
              <td className={cn(tdCls, numCls, "font-medium")}>{formatMoney(trailAmount ?? 0)}</td>
            </tr>
          )}
          <tr className="border-t-2 border-[#14181f]">
            <td className={cn(tdCls, "font-semibold")}>{totalLabel}</td>
            <td className={cn(tdCls, numCls, "font-semibold")}>{formatMoney(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
