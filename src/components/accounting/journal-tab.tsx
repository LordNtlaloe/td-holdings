"use client";

import { Fragment, useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import { cn } from "@/lib/utils";
import { btnDark, btnOutline, downloadCsv, fieldCls } from "#/components/expenses";
import type { Account, AcctContext, JournalEntry } from "./types";
import { JournalDialog } from "./journal-dialog";
import { Empty, Pill, Section, formatMoney, monthStart, numCls, shortDate, tdCls, thCls, useAcctAction } from "./shared";

const SOURCES = [
  { value: "all", label: "All entries" },
  { value: "manual", label: "Manual journals" },
  { value: "opening", label: "Opening balances" },
  { value: "sale", label: "Sales" },
  { value: "sale_reversal", label: "Sale cancellations" },
  { value: "expense", label: "Expenses" },
  { value: "cash_variance", label: "Cash over / short" },
  { value: "reversal", label: "Reversals" },
];

export function JournalTab({ ctx }: { ctx: AcctContext }) {
  const [from, setFrom] = useState(monthStart(ctx.today) < ctx.startDate ? ctx.startDate : monthStart(ctx.today));
  const [to, setTo] = useState(ctx.today);
  const [source, setSource] = useState("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);

  const { data } = useApiQuery<{ total: number; entries: JournalEntry[] }>("acct.journal", "/api/accounting/journal", {
    storeId: ctx.storeId,
    from,
    to,
    source,
    q: q.trim() || undefined,
    limit: 200,
  });
  const { data: accountsData } = useApiQuery<{ accounts: Account[] }>("acct.accounts", "/api/accounting/accounts", { storeId: ctx.storeId });

  const reverse = useAcctAction((vars: { id: string; reason?: string }) => api.post(`/api/accounting/journal/${vars.id}/reverse`, { reason: vars.reason }));

  const handleReverse = async (entry: JournalEntry) => {
    const reason = window.prompt(`Reverse ${entry.entryNumber}? Optionally say why:`, "");
    if (reason === null) return;
    try {
      await reverse.mutateAsync({ id: entry.id, reason: reason.trim() || undefined });
      toast.success("Entry reversed");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't reverse the entry");
    }
  };

  const exportCsv = () => {
    const rows: (string | number)[][] = [["Date", "Entry", "Description", "Account", "Debit", "Credit"]];
    for (const e of data?.entries ?? []) {
      for (const l of e.lines) rows.push([e.businessDate, e.entryNumber, e.memo ?? "", `${l.code} ${l.accountName}`, l.debit, l.credit]);
    }
    downloadCsv(`journal-${from}-to-${to}.csv`, rows);
  };

  const entries = data?.entries ?? [];

  return (
    <Section
      title="General journal"
      actions={
        <>
          <button type="button" className={btnOutline} onClick={exportCsv} disabled={!entries.length}>
            Export CSV
          </button>
          <button type="button" className={btnDark} onClick={() => setDialog(true)}>
            New journal entry
          </button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input type="date" aria-label="From" className={fieldCls} value={from} min={ctx.startDate} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <span className="text-[#5b6270]">to</span>
        <input type="date" aria-label="To" className={fieldCls} value={to} min={from} max={ctx.today} onChange={(e) => e.target.value && setTo(e.target.value)} />
        <select aria-label="Entry type" className={fieldCls} value={source} onChange={(e) => setSource(e.target.value)}>
          {SOURCES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
        <input type="search" aria-label="Search" placeholder="Search description or number" className={cn(fieldCls, "min-w-56 flex-1")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-170 border-collapse text-sm">
          <thead>
            <tr className="text-left">
              <th className={thCls}>Date</th>
              <th className={thCls}>Entry</th>
              <th className={thCls}>Description</th>
              <th className={cn(thCls, "text-right")}>Amount</th>
              <th className={thCls}>Status</th>
              <th className="w-24" />
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => {
              const expanded = open === e.id;
              const canReverse = e.status === "posted" && (e.sourceType === "manual" || e.sourceType === "opening");
              return (
                <Fragment key={e.id}>
                  <tr className="cursor-pointer border-t border-[#eef0f3] hover:bg-[#f6f7f9]" onClick={() => setOpen(expanded ? null : e.id)}>
                    <td className={tdCls}>{shortDate(e.businessDate)}</td>
                    <td className={cn(tdCls, "font-mono text-xs")}>{e.entryNumber}</td>
                    <td className={tdCls}>
                      {e.memo || "—"}
                      {ctx.isGlobal && !ctx.storeId && <span className="ml-2 text-xs text-[#5b6270]">{e.storeName}</span>}
                    </td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(e.total)}</td>
                    <td className={tdCls}>{e.status === "reversed" ? <Pill tone="muted">Reversed</Pill> : <Pill tone="good">Posted</Pill>}</td>
                    <td className={tdCls} onClick={(ev) => ev.stopPropagation()}>
                      {canReverse && (
                        <button type="button" className="text-sm font-medium text-[#1d4ed8]" onClick={() => handleReverse(e)}>
                          Reverse
                        </button>
                      )}
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="bg-[#f6f7f9]">
                      <td colSpan={6} className="px-4 pb-3 pt-1">
                        <table className="w-full text-sm">
                          <tbody>
                            {e.lines.map((l) => (
                              <tr key={l.id}>
                                <td className="py-1">
                                  <span className={l.credit > 0 ? "pl-6" : ""}>
                                    {l.code} · {l.accountName}
                                  </span>
                                  {l.description && <span className="ml-2 text-xs text-[#5b6270]">{l.description}</span>}
                                </td>
                                <td className={cn("w-32 py-1", numCls)}>{l.debit > 0 ? formatMoney(l.debit) : ""}</td>
                                <td className={cn("w-32 py-1", numCls)}>{l.credit > 0 ? formatMoney(l.credit) : ""}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <p className="mt-1 text-xs text-[#5b6270]">Entered by {e.createdByName ?? "the system"}</p>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!entries.length && (
              <tr>
                <td colSpan={6}>
                  <Empty>{data ? "No entries match these filters." : "Loading…"}</Empty>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data && data.total > entries.length && <p className="mt-3 text-xs text-[#5b6270]">Showing the latest {entries.length} of {data.total}. Narrow the dates to see more.</p>}

      <JournalDialog open={dialog} onOpenChange={setDialog} ctx={ctx} accounts={accountsData?.accounts ?? []} />
    </Section>
  );
}
