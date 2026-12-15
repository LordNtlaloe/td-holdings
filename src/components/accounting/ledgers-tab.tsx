"use client";

import { useState } from "react";
import { useApiQuery } from "#/lib/api/hooks";
import { cn } from "@/lib/utils";
import { SegmentedControl, btnOutline, downloadCsv, fieldCls } from "#/components/expenses";
import type { Account, AcctContext, Ledger, PartyBalance } from "./types";
import { Empty, Section, formatMoney, monthStart, numCls, shortDate, tdCls, thCls } from "./shared";

type Mode = "account" | "customer" | "supplier";

export function LedgersTab({ ctx }: { ctx: AcctContext }) {
  const [mode, setMode] = useState<Mode>("account");
  const [accountId, setAccountId] = useState("");
  const [partyId, setPartyId] = useState("");
  const [from, setFrom] = useState(monthStart(ctx.today) < ctx.startDate ? ctx.startDate : monthStart(ctx.today));
  const [to, setTo] = useState(ctx.today);

  const { data: accountsData } = useApiQuery<{ accounts: Account[] }>("acct.accounts", "/api/accounting/accounts", { storeId: ctx.storeId });
  const { data: balances } = useApiQuery<{ total: number; balances: PartyBalance[] }>(
    "acct.partybalances",
    "/api/accounting/party-balances",
    { type: mode === "account" ? "customer" : mode, storeId: ctx.storeId },
    mode !== "account"
  );

  const wantsAccount = mode === "account" && !!accountId;
  const wantsParty = mode !== "account" && !!partyId;
  const { data: ledger } = useApiQuery<Ledger>(
    "acct.ledger",
    "/api/accounting/ledger",
    {
      storeId: ctx.storeId,
      from,
      to,
      accountId: wantsAccount ? accountId : undefined,
      partyType: wantsParty ? mode : undefined,
      partyId: wantsParty ? partyId : undefined,
    },
    wantsAccount || wantsParty
  );

  const exportCsv = () => {
    if (!ledger) return;
    const rows: (string | number)[][] = [["Date", "Entry", "Account", "Description", "Debit", "Credit", "Balance"]];
    rows.push(["", "", "", "Opening balance", "", "", ledger.openingBalance]);
    for (const l of ledger.lines) rows.push([l.date, l.entryNumber, `${l.code} ${l.accountName}`, l.description || l.memo || "", l.debit, l.credit, l.balance]);
    rows.push(["", "", "", "Closing balance", ledger.totalDebit, ledger.totalCredit, ledger.closingBalance]);
    downloadCsv(`ledger-${ledger.account?.code ?? ledger.partyName ?? "party"}-${from}-to-${to}.csv`.replace(/\s+/g, "-"), rows);
  };

  const sideWord = ledger?.normalSide === "credit" ? "Cr" : "Dr";

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Ledgers"
        actions={
          <SegmentedControl<Mode>
            label="Ledger type"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setPartyId("");
            }}
            options={[
              { value: "account", label: "Account ledger" },
              { value: "customer", label: "Customers" },
              { value: "supplier", label: "Suppliers" },
            ]}
          />
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          {mode === "account" ? (
            <select aria-label="Account" className={cn(fieldCls, "min-w-64")} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Select an account…</option>
              {(accountsData?.accounts ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          ) : (
            <select aria-label={mode} className={cn(fieldCls, "min-w-64")} value={partyId} onChange={(e) => setPartyId(e.target.value)}>
              <option value="">Select a {mode}…</option>
              {(balances?.balances ?? []).map((b) => (
                <option key={b.partyId} value={b.partyId}>
                  {b.name} — {formatMoney(b.balance)}
                </option>
              ))}
            </select>
          )}
          <input type="date" aria-label="From" className={fieldCls} value={from} min={ctx.startDate} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          <span className="text-[#5b6270]">to</span>
          <input type="date" aria-label="To" className={fieldCls} value={to} min={from} max={ctx.today} onChange={(e) => e.target.value && setTo(e.target.value)} />
          <button type="button" className={btnOutline} disabled={!ledger} onClick={exportCsv}>
            Export CSV
          </button>
        </div>
      </Section>

      {mode !== "account" && (
        <Section title={mode === "customer" ? "Who owes you" : "Who you owe"}>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left">
                <th className={thCls}>{mode === "customer" ? "Customer" : "Supplier"}</th>
                <th className={cn(thCls, "text-right")}>Balance</th>
              </tr>
            </thead>
            <tbody>
              {(balances?.balances ?? []).map((b) => (
                <tr key={b.partyId} onClick={() => setPartyId(b.partyId)} className={cn("cursor-pointer border-t border-[#eef0f3] hover:bg-[#f6f7f9]", b.partyId === partyId && "bg-[#eef3fe]")}>
                  <td className={tdCls}>{b.name}</td>
                  <td className={cn(tdCls, numCls)}>{formatMoney(b.balance)}</td>
                </tr>
              ))}
              {balances && balances.balances.length > 0 && (
                <tr className="border-t-2 border-[#14181f] font-semibold">
                  <td className={tdCls}>Total</td>
                  <td className={cn(tdCls, numCls)}>{formatMoney(balances.total)}</td>
                </tr>
              )}
              {balances && !balances.balances.length && (
                <tr>
                  <td colSpan={2}>
                    <Empty>
                      {mode === "customer"
                        ? "No customer balances yet. Sales paid with “Credit” and tagged to a customer appear here."
                        : "No supplier balances yet. Record supplier invoices in the Journal and payments in the Cash Book."}
                    </Empty>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Section>
      )}

      {(wantsAccount || wantsParty) && (
        <Section title={ledger?.account ? `${ledger.account.code} · ${ledger.account.name}` : ledger?.partyName ?? "Statement"}>
          {!ledger ? (
            <Empty>Loading…</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-170 border-collapse text-sm">
                <thead>
                  <tr className="text-left">
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Entry</th>
                    <th className={thCls}>Details</th>
                    <th className={cn(thCls, "text-right")}>Debit</th>
                    <th className={cn(thCls, "text-right")}>Credit</th>
                    <th className={cn(thCls, "text-right")}>Balance ({sideWord})</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="bg-[#f6f7f9] italic">
                    <td className={tdCls} colSpan={5}>
                      Balance brought forward
                    </td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(ledger.openingBalance)}</td>
                  </tr>
                  {ledger.lines.map((l) => (
                    <tr key={l.lineId} className="border-t border-[#eef0f3]">
                      <td className={tdCls}>{shortDate(l.date)}</td>
                      <td className={cn(tdCls, "font-mono text-xs")}>{l.entryNumber}</td>
                      <td className={tdCls}>
                        {l.description || l.memo || "—"}
                        {!ledger.account && <span className="ml-2 text-xs text-[#5b6270]">{l.code} {l.accountName}</span>}
                      </td>
                      <td className={cn(tdCls, numCls)}>{l.debit > 0 ? formatMoney(l.debit) : ""}</td>
                      <td className={cn(tdCls, numCls)}>{l.credit > 0 ? formatMoney(l.credit) : ""}</td>
                      <td className={cn(tdCls, numCls)}>{formatMoney(l.balance)}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-[#14181f] font-semibold">
                    <td className={tdCls} colSpan={3}>
                      Balance carried forward
                    </td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(ledger.totalDebit)}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(ledger.totalCredit)}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(ledger.closingBalance)}</td>
                  </tr>
                </tbody>
              </table>
              {ledger.truncated && <p className="mt-2 text-xs text-[#5b6270]">Showing the first 3,000 lines — narrow the dates for the rest.</p>}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}
