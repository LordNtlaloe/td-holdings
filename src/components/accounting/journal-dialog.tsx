"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { btnDark, btnOutline, fieldCls } from "#/components/expenses";
import type { Account, AcctContext } from "./types";
import { Field, formatMoney, useAcctAction } from "./shared";

interface DraftLine {
  accountId: string;
  debit: string;
  credit: string;
  description: string;
  partyId: string;
}

const blank = (): DraftLine => ({ accountId: "", debit: "", credit: "", description: "", partyId: "" });
const num = (v: string) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export function JournalDialog({
  open,
  onOpenChange,
  ctx,
  accounts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: AcctContext;
  accounts: Account[];
}) {
  const [date, setDate] = useState(ctx.today);
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([blank(), blank()]);

  useEffect(() => {
    if (open) {
      setDate(ctx.today);
      setMemo("");
      setLines([blank(), blank()]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const { data: customers } = useApiQuery<{ parties: { id: string; name: string }[] }>("acct.parties", "/api/accounting/parties", { type: "customer" }, open);
  const { data: suppliers } = useApiQuery<{ parties: { id: string; name: string }[] }>("acct.parties", "/api/accounting/parties", { type: "supplier" }, open);

  const save = useAcctAction((vars: Record<string, unknown>) => api.post("/api/accounting/journal", vars));
  const usable = accounts.filter((a) => a.isActive);
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const totalDebit = lines.reduce((s, l) => s + num(l.debit), 0);
  const totalCredit = lines.reduce((s, l) => s + num(l.credit), 0);
  const diff = Math.round((totalDebit - totalCredit) * 100) / 100;
  const balanced = totalDebit > 0 && Math.abs(diff) < 0.005;

  const update = (i: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!memo.trim()) return toast.error("Add a description");
    if (!balanced) return toast.error("Debits and credits must be equal");
    const payload = [];
    for (const l of lines) {
      if (!l.accountId && !num(l.debit) && !num(l.credit)) continue;
      if (!l.accountId) return toast.error("Choose an account on every line that has an amount");
      const acct = byId.get(l.accountId);
      const partyType = acct?.subType === "receivable" ? "customer" : acct?.subType === "payable" ? "supplier" : undefined;
      if (partyType && !l.partyId) return toast.error(`Choose the ${partyType} for ${acct?.name}`);
      payload.push({
        accountId: l.accountId,
        debit: num(l.debit),
        credit: num(l.credit),
        description: l.description.trim() || undefined,
        partyType,
        partyId: partyType ? l.partyId : undefined,
      });
    }
    try {
      await save.mutateAsync({ storeId: ctx.storeId, date, memo: memo.trim(), lines: payload });
      toast.success("Journal entry posted");
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't post the entry");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>New journal entry</DialogTitle>
            <DialogDescription>
              For {ctx.storeName}. Every entry must balance. Posted entries can't be edited — reverse them and post again.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
            <Field label="Date" htmlFor="je-date">
              <input id="je-date" type="date" className={fieldCls} value={date} min={ctx.startDate} max={ctx.today} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Description" htmlFor="je-memo">
              <Input id="je-memo" value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={200} placeholder="e.g. Purchase of shelving on credit" />
            </Field>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-170 border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs text-[#5b6270]">
                  <th className="py-1 pr-2 font-medium">Account</th>
                  <th className="px-2 py-1 font-medium">Customer / supplier</th>
                  <th className="px-2 py-1 text-right font-medium">Debit</th>
                  <th className="px-2 py-1 text-right font-medium">Credit</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const acct = byId.get(l.accountId);
                  const partyList = acct?.subType === "receivable" ? customers?.parties : acct?.subType === "payable" ? suppliers?.parties : null;
                  return (
                    <tr key={i} className="align-top">
                      <td className="py-1 pr-2">
                        <select aria-label={`Line ${i + 1} account`} className={`${fieldCls} w-full`} value={l.accountId} onChange={(e) => update(i, { accountId: e.target.value, partyId: "" })}>
                          <option value="">Select…</option>
                          {usable.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1">
                        {partyList ? (
                          <select aria-label={`Line ${i + 1} party`} className={`${fieldCls} w-full`} value={l.partyId} onChange={(e) => update(i, { partyId: e.target.value })}>
                            <option value="">Select…</option>
                            {partyList.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-[#9aa1ad]">—</span>
                        )}
                      </td>
                      <td className="px-2 py-1">
                        <input aria-label={`Line ${i + 1} debit`} type="number" min="0" step="0.01" inputMode="decimal" className={`${fieldCls} w-28 text-right`} value={l.debit} onChange={(e) => update(i, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} />
                      </td>
                      <td className="px-2 py-1">
                        <input aria-label={`Line ${i + 1} credit`} type="number" min="0" step="0.01" inputMode="decimal" className={`${fieldCls} w-28 text-right`} value={l.credit} onChange={(e) => update(i, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} />
                      </td>
                      <td className="py-1">
                        {lines.length > 2 && (
                          <button type="button" aria-label={`Remove line ${i + 1}`} className="size-9 rounded-md text-[#5b6270] hover:bg-[#eef0f3]" onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}>
                            ×
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-[#d4d8df] font-semibold">
                  <td className="py-2" colSpan={2}>
                    <button type="button" className="text-sm font-medium text-[#1d4ed8]" onClick={() => setLines((ls) => [...ls, blank()])}>
                      + Add line
                    </button>
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatMoney(totalDebit)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatMoney(totalCredit)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className={`text-sm ${balanced ? "text-[#0f6b3a]" : "text-[#9a3d00]"}`}>
              {balanced ? "Balanced" : totalDebit === 0 && totalCredit === 0 ? "Enter amounts" : `Out of balance by ${formatMoney(Math.abs(diff))}`}
            </span>
            <div className="flex gap-2">
              <button type="button" className={btnOutline} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="submit" className={btnDark} disabled={save.isPending || !balanced}>
                {save.isPending ? "Posting…" : "Post entry"}
              </button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
