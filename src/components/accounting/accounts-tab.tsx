"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { btnDark, btnOutline, fieldCls } from "#/components/expenses";
import type { Account, AccountType, AcctContext } from "./types";
import { Field, Pill, Section, formatMoney, numCls, prettyDate, tdCls, thCls, useAcctAction } from "./shared";

const TYPES: { value: AccountType; label: string }[] = [
  { value: "asset", label: "Asset" },
  { value: "liability", label: "Liability" },
  { value: "equity", label: "Equity" },
  { value: "income", label: "Income" },
  { value: "expense", label: "Expense" },
];

export function AccountsTab({ ctx, postCogs }: { ctx: AcctContext; postCogs: boolean }) {
  const [editing, setEditing] = useState<Account | "new" | null>(null);
  const { data } = useApiQuery<{ accounts: Account[] }>("acct.accounts", "/api/accounting/accounts", { storeId: ctx.storeId });

  const toggle = useAcctAction((vars: { id: string; isActive: boolean }) => api.patch(`/api/accounting/accounts/${vars.id}`, { isActive: vars.isActive }));
  const settings = useAcctAction((vars: { postCogs: boolean }) => api.post("/api/accounting/settings", vars));
  const rebuild = useAcctAction((vars: { storeId: string }) => api.post("/api/accounting/rebuild", vars));

  const handleRebuild = async () => {
    if (!window.confirm(`Re-post every sale and expense on days that are still open for ${ctx.storeName}? Closed days are not touched.`)) return;
    try {
      const r = await rebuild.mutateAsync({ storeId: ctx.storeId });
      toast.success(`Rebuilt ${r.removed} entries`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Rebuild failed");
    }
  };

  const accounts = data?.accounts ?? [];

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Chart of accounts"
        actions={
          ctx.isAdmin && (
            <button type="button" className={btnDark} onClick={() => setEditing("new")}>
              Add account
            </button>
          )
        }
      >
        <p className="mb-3 text-sm text-[#5b6270]">Balances are for {ctx.storeName} up to today.</p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-150 border-collapse text-sm">
            <thead>
              <tr className="text-left">
                <th className={thCls}>Code</th>
                <th className={thCls}>Name</th>
                <th className={thCls}>Type</th>
                <th className={cn(thCls, "text-right")}>Balance</th>
                <th className={thCls}>Status</th>
                {ctx.isAdmin && <th className="w-28" />}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id} className={cn("border-t border-[#eef0f3]", !a.isActive && "opacity-60")}>
                  <td className={cn(tdCls, "font-mono text-xs")}>{a.code}</td>
                  <td className={tdCls}>{a.name}</td>
                  <td className={cn(tdCls, "capitalize")}>{a.type}</td>
                  <td className={cn(tdCls, numCls)}>{formatMoney(a.balance)}</td>
                  <td className={tdCls}>{a.isSystem ? <Pill tone="muted">System</Pill> : a.isActive ? <Pill tone="good">Active</Pill> : <Pill tone="warn">Inactive</Pill>}</td>
                  {ctx.isAdmin && (
                    <td className={cn(tdCls, "whitespace-nowrap text-right")}>
                      <button type="button" className="mr-3 text-sm font-medium text-[#1d4ed8]" onClick={() => setEditing(a)}>
                        Edit
                      </button>
                      {!a.isSystem && (
                        <button
                          type="button"
                          className="text-sm font-medium text-[#1d4ed8]"
                          onClick={() => toggle.mutateAsync({ id: a.id, isActive: !a.isActive }).catch((e) => toast.error(e.message))}
                        >
                          {a.isActive ? "Deactivate" : "Activate"}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {ctx.isAdmin && (
        <Section title="Settings & maintenance">
          <div className="grid gap-4 text-sm">
            <p>
              Accounting started on <strong>{prettyDate(ctx.startDate)}</strong>. Sales, cancellations and expenses from that day on are posted to the ledger automatically.
            </p>
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 size-4"
                checked={postCogs}
                onChange={(e) => settings.mutateAsync({ postCogs: e.target.checked }).then(() => toast.success("Saved — applies to sales posted from now on")).catch((err) => toast.error(err.message))}
              />
              <span>
                <span className="font-medium">Post cost of goods sold with every sale</span>
                <span className="block text-[#5b6270]">
                  Only turn this on after entering your opening inventory (Chart of accounts → Opening balances) and recording stock purchases as journal entries (debit Inventory, credit Accounts Payable or Cash). Otherwise Inventory goes negative.
                </span>
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-3 border-t border-[#eef0f3] pt-4">
              <button type="button" className={btnOutline} onClick={handleRebuild} disabled={rebuild.isPending}>
                {rebuild.isPending ? "Rebuilding…" : "Rebuild open days"}
              </button>
              <span className="text-[#5b6270]">Use after editing a sale's payment method or deleting an expense on a day that hasn't been closed.</span>
            </div>
          </div>
        </Section>
      )}

      <AccountDialog editing={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function AccountDialog({ editing, onClose }: { editing: Account | "new" | null; onClose: () => void }) {
  const isNew = editing === "new";
  const account = editing && editing !== "new" ? editing : null;
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("expense");
  const [description, setDescription] = useState("");

  useEffect(() => {
    if (editing === null) return;
    setCode(account?.code ?? "");
    setName(account?.name ?? "");
    setType(account?.type ?? "expense");
    setDescription(account?.description ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const save = useAcctAction((vars: { id?: string; body: Record<string, unknown> }) =>
    vars.id ? api.patch(`/api/accounting/accounts/${vars.id}`, vars.body) : api.post("/api/accounting/accounts", vars.body)
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await save.mutateAsync(isNew ? { body: { code, name, type, description } } : { id: account!.id, body: { name, description } });
      toast.success(isNew ? "Account added" : "Account updated");
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't save the account");
    }
  };

  return (
    <Dialog open={editing !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{isNew ? "Add account" : `Edit ${account?.code}`}</DialogTitle>
            <DialogDescription>{isNew ? "The code and type can't be changed afterwards." : "Only the name and description can be changed."}</DialogDescription>
          </DialogHeader>
          {isNew && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Code (3–6 digits)" htmlFor="ac-code">
                <Input id="ac-code" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={6} autoFocus />
              </Field>
              <Field label="Type" htmlFor="ac-type">
                <select id="ac-type" className={fieldCls} value={type} onChange={(e) => setType(e.target.value as AccountType)}>
                  {TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          <Field label="Name" htmlFor="ac-name">
            <Input id="ac-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Description (optional)" htmlFor="ac-desc">
            <Input id="ac-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className={btnOutline} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={btnDark} disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
