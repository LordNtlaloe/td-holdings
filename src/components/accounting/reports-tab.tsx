"use client";

import { useState } from "react";
import { useApiQuery } from "#/lib/api/hooks";
import { cn } from "@/lib/utils";
import { SegmentedControl, btnOutline, downloadCsv, fieldCls } from "#/components/expenses";
import type { AcctContext, BalanceSheet, IncomeStatement, StatementLine, TrialBalance } from "./types";
import { Empty, Notice, Section, formatMoney, monthStart, numCls, prettyDate, shiftYmd, tdCls, thCls } from "./shared";

type Report = "income" | "balance" | "trial";

export function ReportsTab({ ctx }: { ctx: AcctContext }) {
  const [report, setReport] = useState<Report>("income");
  const clampStart = (d: string) => (d < ctx.startDate ? ctx.startDate : d);
  const [from, setFrom] = useState(clampStart(monthStart(ctx.today)));
  const [to, setTo] = useState(ctx.today);
  const [asOf, setAsOf] = useState(ctx.today);
  // Reports can be run for a single store or, for admins, all stores together.
  const [scope, setScope] = useState<"store" | "all">("store");
  const storeId = scope === "all" && ctx.isGlobal ? undefined : ctx.storeId;

  const { data: income } = useApiQuery<IncomeStatement>("acct.income", "/api/accounting/reports/income-statement", { storeId, from, to }, report === "income");
  const { data: balance } = useApiQuery<BalanceSheet>("acct.balance", "/api/accounting/reports/balance-sheet", { storeId, asOf }, report === "balance");
  const { data: trial } = useApiQuery<TrialBalance>("acct.trial", "/api/accounting/reports/trial-balance", { storeId, asOf }, report === "trial");

  const presets: { label: string; range: () => [string, string] }[] = [
    { label: "This month", range: () => [clampStart(monthStart(ctx.today)), ctx.today] },
    {
      label: "Last month",
      range: () => {
        const end = shiftYmd(monthStart(ctx.today), -1);
        return [clampStart(monthStart(end)), end];
      },
    },
    { label: "This year", range: () => [clampStart(`${ctx.today.slice(0, 4)}-01-01`), ctx.today] },
    { label: "Since start", range: () => [ctx.startDate, ctx.today] },
  ];

  const exportCsv = () => {
    const rows: (string | number)[][] = [];
    if (report === "income" && income) {
      rows.push(["Income statement", `${income.from} to ${income.to}`]);
      income.income.forEach((l) => rows.push([`${l.code} ${l.name}`, l.amount]));
      rows.push(["Total income", income.totalIncome]);
      income.costOfSales.forEach((l) => rows.push([`${l.code} ${l.name}`, l.amount]));
      rows.push(["Gross profit", income.grossProfit]);
      income.expenses.forEach((l) => rows.push([`${l.code} ${l.name}`, l.amount]));
      rows.push(["Total expenses", income.totalExpenses], ["Net profit", income.netProfit]);
    } else if (report === "balance" && balance) {
      rows.push(["Balance sheet", `as at ${balance.asOf}`]);
      balance.assets.forEach((l) => rows.push([`${l.code} ${l.name}`, l.amount]));
      rows.push(["Total assets", balance.totalAssets]);
      balance.liabilities.forEach((l) => rows.push([`${l.code} ${l.name}`, l.amount]));
      rows.push(["Total liabilities", balance.totalLiabilities]);
      balance.equity.forEach((l) => rows.push([`${l.code} ${l.name}`, l.amount]));
      rows.push(["Profit to date", balance.profitToDate], ["Total equity", balance.totalEquity]);
    } else if (report === "trial" && trial) {
      rows.push(["Code", "Account", "Debit", "Credit"]);
      trial.rows.forEach((r) => rows.push([r.code, r.name, r.debit, r.credit]));
      rows.push(["", "Total", trial.totalDebit, trial.totalCredit]);
    }
    if (rows.length) downloadCsv(`${report}-${report === "income" ? `${from}-to-${to}` : asOf}.csv`, rows);
  };

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Financial reports"
        actions={
          <SegmentedControl<Report>
            label="Report"
            value={report}
            onChange={setReport}
            options={[
              { value: "income", label: "Profit & loss" },
              { value: "balance", label: "Balance sheet" },
              { value: "trial", label: "Trial balance" },
            ]}
          />
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          {report === "income" ? (
            <>
              <input type="date" aria-label="From" className={fieldCls} value={from} min={ctx.startDate} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
              <span className="text-[#5b6270]">to</span>
              <input type="date" aria-label="To" className={fieldCls} value={to} min={from} max={ctx.today} onChange={(e) => e.target.value && setTo(e.target.value)} />
              {presets.map((p) => (
                <button key={p.label} type="button" className={btnOutline} onClick={() => { const [a, b] = p.range(); setFrom(a); setTo(b); }}>
                  {p.label}
                </button>
              ))}
            </>
          ) : (
            <>
              <label className="text-sm text-[#5b6270]" htmlFor="asof">As at</label>
              <input id="asof" type="date" className={fieldCls} value={asOf} min={ctx.startDate} max={ctx.today} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
            </>
          )}
          {ctx.isGlobal && (
            <select aria-label="Scope" className={fieldCls} value={scope} onChange={(e) => setScope(e.target.value as "store" | "all")}>
              <option value="store">{ctx.storeName}</option>
              <option value="all">All stores combined</option>
            </select>
          )}
          <button type="button" className={btnOutline} onClick={exportCsv}>
            Export CSV
          </button>
        </div>
      </Section>

      {report === "income" && (
        <Section title={`Profit & loss · ${prettyDate(from)} to ${prettyDate(to)}`}>
          {!income ? (
            <Empty>Loading…</Empty>
          ) : (
            <Statement>
              <Group title="Income" lines={income.income} total={["Total income", income.totalIncome]} />
              {(income.costOfSales.length > 0 || income.estimatedCostOfSales !== null) && (
                <>
                  {income.costOfSales.length > 0 && <Group title="Cost of sales" lines={income.costOfSales} total={["Total cost of sales", income.totalCostOfSales]} />}
                  <TotalRow label="Gross profit" amount={income.grossProfit} strong />
                </>
              )}
              <Group title="Expenses" lines={income.expenses} total={["Total expenses", income.totalExpenses]} />
              <TotalRow label="Net profit / (loss)" amount={income.netProfit} strong />
              {income.estimatedCostOfSales !== null && (
                <tr>
                  <td colSpan={2} className="pt-4">
                    <Notice tone="info">
                      <span>
                        Cost of sales isn't posted to the ledger, so the figures above are sales minus expenses. Using stock batch costs, sales cost about{" "}
                        <strong>{formatMoney(income.estimatedCostOfSales)}</strong>, giving an estimated gross profit of{" "}
                        <strong>{formatMoney(income.estimatedGrossProfit ?? 0)}</strong>.
                      </span>
                    </Notice>
                  </td>
                </tr>
              )}
            </Statement>
          )}
        </Section>
      )}

      {report === "balance" && (
        <Section title={`Balance sheet · as at ${prettyDate(asOf)}`}>
          {!balance ? (
            <Empty>Loading…</Empty>
          ) : (
            <>
              <Statement>
                <Group title="Assets" lines={balance.assets} total={["Total assets", balance.totalAssets]} />
                <Group title="Liabilities" lines={balance.liabilities} total={["Total liabilities", balance.totalLiabilities]} />
                <Group
                  title="Equity"
                  lines={[...balance.equity, { id: "profit", code: "", name: "Profit / (loss) to date", amount: balance.profitToDate }]}
                  total={["Total equity", balance.totalEquity]}
                />
                <TotalRow label="Liabilities + equity" amount={balance.totalLiabilities + balance.totalEquity} strong />
              </Statement>
              {!balance.balanced && (
                <div className="mt-3">
                  <Notice tone="bad">Assets and liabilities + equity differ by {formatMoney(balance.difference)}. Check the opening balances.</Notice>
                </div>
              )}
            </>
          )}
        </Section>
      )}

      {report === "trial" && (
        <Section title={`Trial balance · as at ${prettyDate(asOf)}`}>
          {!trial ? (
            <Empty>Loading…</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-120 border-collapse text-sm">
                <thead>
                  <tr className="text-left">
                    <th className={thCls}>Account</th>
                    <th className={cn(thCls, "text-right")}>Debit</th>
                    <th className={cn(thCls, "text-right")}>Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {trial.rows.map((r) => (
                    <tr key={r.id} className="border-t border-[#eef0f3]">
                      <td className={tdCls}>{r.code} · {r.name}</td>
                      <td className={cn(tdCls, numCls)}>{r.debit ? formatMoney(r.debit) : ""}</td>
                      <td className={cn(tdCls, numCls)}>{r.credit ? formatMoney(r.credit) : ""}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-[#14181f] font-semibold">
                    <td className={tdCls}>Total {trial.balanced ? "✓ balanced" : "— OUT OF BALANCE"}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(trial.totalDebit)}</td>
                    <td className={cn(tdCls, numCls)}>{formatMoney(trial.totalCredit)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

function Statement({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-100 border-collapse text-sm">
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Group({ title, lines, total }: { title: string; lines: StatementLine[]; total: [string, number] }) {
  return (
    <>
      <tr>
        <td colSpan={2} className="pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-[#5b6270]">
          {title}
        </td>
      </tr>
      {lines.map((l) => (
        <tr key={l.id} className="border-t border-[#eef0f3]">
          <td className={tdCls}>{l.code ? `${l.code} · ${l.name}` : l.name}</td>
          <td className={cn(tdCls, numCls)}>{formatMoney(l.amount)}</td>
        </tr>
      ))}
      {!lines.length && (
        <tr className="border-t border-[#eef0f3]">
          <td colSpan={2} className="py-2 text-[#5b6270]">Nothing in this period.</td>
        </tr>
      )}
      <TotalRow label={total[0]} amount={total[1]} />
    </>
  );
}

function TotalRow({ label, amount, strong }: { label: string; amount: number; strong?: boolean }) {
  return (
    <tr className={cn("border-t border-[#14181f] font-semibold", strong && "border-t-2 bg-[#f6f7f9]")}>
      <td className={tdCls}>{label}</td>
      <td className={cn(tdCls, numCls)}>{formatMoney(amount)}</td>
    </tr>
  );
}
