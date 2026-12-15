"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { btnDark, btnOutline, fieldCls } from "#/components/expenses";
import type { Account, AcctContext } from "./types";
import { Field, formatMoney, shortDate, useAcctAction } from "./shared";

interface Preset {
  id: string;
  label: string;
  kind: "receipt" | "payment";
  /** Chart-of-accounts code for the other side of the entry. */
  code: string;
  placeholder: string;
}

const PRESETS: Preset[] = [
  { id: "deposit", label: "Banked cash (deposit to bank)", kind: "payment", code: "1010", placeholder: "Deposit of takings" },
  { id: "withdraw", label: "Cash withdrawn from bank", kind: "receipt", code: "1010", placeholder: "Cash drawn for floats" },
  { id: "customer", label: "Customer paid on account", kind: "receipt", code: "1100", placeholder: "Payment received" },
  { id: "supplier", label: "Paid a supplier", kind: "payment", code: "2000", placeholder: "Supplier payment" },
  { id: "capital", label: "Owner put money in", kind: "receipt", code: "3000", placeholder: "Capital introduced" },
  { id: "drawings", label: "Owner took money out", kind: "payment", code: "3200", placeholder: "Owner drawings" },
  { id: "income", label: "Other income received", kind: "receipt", code: "4100", placeholder: "Other income" },
  { id: "other", label: "Something else…", kind: "payment", code: "", placeholder: "Describe the transaction" },
];

export function CashTransactionDialog({
  open,
  onOpenChange,
  ctx,
  date,
  accounts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: AcctContext;
  date: string;
  accounts: Account[];
}) {
  const [presetId, setPresetId] = useState("deposit");
  const [kind, setKind] = useState<"receipt" | "payment">("payment");
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [partyId, setPartyId] = useState("");

  const usable = useMemo(() => accounts.filter((a) => a.isActive && a.code !== "1000"), [accounts]);
  const account = usable.find((a) => a.id === accountId);
  const partyType = account?.subType === "receivable" ? "customer" : account?.subType === "payable" ? "supplier" : null;

  const { data: partyData } = useApiQuery<{ parties: { id: string; name: string }[] }>(
    "acct.parties",
    "/api/accounting/parties",
    partyType ? { type: partyType } : undefined,
    open && !!partyType
  );

  const applyPreset = (id: string) => {
    const preset = PRESETS.find((p) => p.id === id)!;
    setPresetId(id);
    setKind(preset.kind);
    setPartyId("");
    if (preset.code) setAccountId(usable.find((a) => a.code === preset.code)?.id ?? "");
  };

  useEffect(() => {
    if (!open) return;
    setAmount("");
    setMemo("");
    setPartyId("");
    setPresetId("deposit");
    setKind("payment");
    setAccountId(usable.find((a) => a.code === "1010")?.id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = useAcctAction((vars: Record<string, unknown>) => api.post("/api/accounting/cash-transactions", vars));
  const preset = PRESETS.find((p) => p.id === presetId)!;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) return toast.error("Enter an amount greater than zero");
    if (!accountId) return toast.error("Choose the account for the other side");
    if (!memo.trim()) return toast.error("Add a short description");
    if (partyType && !partyId) return toast.error(`Choose the ${partyType}`);
    try {
      await save.mutateAsync({
        storeId: ctx.storeId,
        date,
        kind,
        accountId,
        amount: value,
        memo: memo.trim(),
        partyType: partyType ?? undefined,
        partyId: partyType ? partyId : undefined,
      });
      toast.success(kind === "receipt" ? "Cash received recorded" : "Cash payment recorded");
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't record the transaction");
    }
  };

  const groups = (["asset", "liability", "equity", "income", "expense"] as const)
    .map((type) => ({ type, items: usable.filter((a) => a.type === type) }))
    .filter((g) => g.items.length);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Cash in / cash out</DialogTitle>
            <DialogDescription>
              Recorded in {ctx.storeName}'s cash book on {shortDate(date)}. Sales and expenses are posted automatically — use this for
              everything else.
            </DialogDescription>
          </DialogHeader>

          <Field label="What happened?" htmlFor="ct-preset">
            <select id="ct-preset" value={presetId} onChange={(e) => applyPreset(e.target.value)} className={fieldCls}>
              {PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Direction" htmlFor="ct-kind">
              <select id="ct-kind" value={kind} onChange={(e) => setKind(e.target.value as "receipt" | "payment")} className={fieldCls}>
                <option value="receipt">Cash in (receipt)</option>
                <option value="payment">Cash out (payment)</option>
              </select>
            </Field>
            <Field label={`Amount (${formatMoney(0).replace(/[\d.,\s]/g, "")})`} htmlFor="ct-amount">
              <Input id="ct-amount" type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
            </Field>
          </div>

          <Field label={kind === "receipt" ? "Money came from (account)" : "Money went to (account)"} htmlFor="ct-account">
            <select id="ct-account" value={accountId} onChange={(e) => { setAccountId(e.target.value); setPartyId(""); }} className={fieldCls}>
              <option value="">Select an account…</option>
              {groups.map((g) => (
                <optgroup key={g.type} label={g.type[0].toUpperCase() + g.type.slice(1)}>
                  {g.items.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>

          {partyType && (
            <Field label={partyType === "customer" ? "Customer" : "Supplier"} htmlFor="ct-party">
              <select id="ct-party" value={partyId} onChange={(e) => setPartyId(e.target.value)} className={fieldCls}>
                <option value="">Select…</option>
                {(partyData?.parties ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
          )}

          <Field label="Description" htmlFor="ct-memo">
            <Input id="ct-memo" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder={preset.placeholder} maxLength={200} />
          </Field>

          <div className="flex justify-end gap-2">
            <button type="button" className={btnOutline} onClick={() => onOpenChange(false)}>
              Cancel
            </button>
            <button type="submit" className={btnDark} disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Record"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
