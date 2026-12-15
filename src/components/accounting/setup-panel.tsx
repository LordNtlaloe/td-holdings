"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { btnDark, btnOutline, fieldCls } from "#/components/expenses";
import type { Account, Overview } from "./types";
import { Field, Notice, Section, formatMoney, prettyDate, shiftYmd, toYmd, useAcctAction } from "./shared";

/** First-run screen: choose the day the books begin. */
export function SetupPanel({ overview }: { overview: Overview }) {
  const [startDate, setStartDate] = useState(toYmd(new Date()));
  const save = useAcctAction((vars: { startDate: string }) => api.post("/api/accounting/settings", vars));
  const isAdmin = overview.role === "admin" || overview.role === "super_admin";

  if (!isAdmin) {
    return (
      <Section title="Accounting isn't set up yet">
        <p className="text-sm text-[#5b6270]">Ask an administrator to open Accounting and choose the start date.</p>
      </Section>
    );
  }

  return (
    <Section title="Set up accounting">
      <div className="grid max-w-xl gap-4 text-sm">
        <p>
          Choose the first day the books should cover. Sales, cancellations and expenses from that day on are posted to the ledger automatically; anything earlier is ignored.
          You'll then enter the cash and bank balances you have on hand, which become the first day's <strong>balance brought forward</strong>.
        </p>
        <Field label="Start date" htmlFor="setup-start" hint="Usually today, or the first day of a month. This can't be changed once entries exist.">
          <input id="setup-start" type="date" className={fieldCls} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </Field>
        <div>
          <button
            type="button"
            className={btnDark}
            disabled={!startDate || save.isPending}
            onClick={() =>
              save
                .mutateAsync({ startDate })
                .then(() => toast.success("Accounting is ready"))
                .catch((e) => toast.error(e.message))
            }
          >
            {save.isPending ? "Saving…" : "Start accounting"}
          </button>
        </div>
      </div>
    </Section>
  );
}

/** Banner + dialog asking for opening balances of a store that has none yet. */
export function OpeningBalancesPrompt({ storeId, storeName, startDate }: { storeId: string; storeName: string; startDate: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Notice tone="warn">
        <span>
          <strong>{storeName}</strong> has no opening balances. Its cash book starts at zero until you enter what was in the till and bank on {prettyDate(shiftYmd(startDate, -1))}.
        </span>
        <button type="button" className={btnDark} onClick={() => setOpen(true)}>
          Enter opening balances
        </button>
      </Notice>
      <OpeningBalancesDialog open={open} onOpenChange={setOpen} storeId={storeId} storeName={storeName} startDate={startDate} />
    </>
  );
}

function OpeningBalancesDialog({
  open,
  onOpenChange,
  storeId,
  storeName,
  startDate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  storeName: string;
  startDate: string;
}) {
  const { data } = useApiQuery<{ accounts: Account[] }>("acct.accounts", "/api/accounting/accounts", undefined, open);
  const [values, setValues] = useState<Record<string, string>>({});
  const save = useAcctAction((vars: { storeId: string; balances: { accountId: string; amount: number }[] }) => api.post("/api/accounting/opening-balances", vars));

  useEffect(() => {
    if (open) setValues({});
  }, [open]);

  const accounts = (data?.accounts ?? []).filter((a) => a.isActive && ["asset", "liability", "equity"].includes(a.type) && a.code !== "3900");
  const total = (type: string) => accounts.filter((a) => a.type === type).reduce((s, a) => s + (Number(values[a.id]) || 0), 0);
  const plug = Math.round((total("asset") - total("liability") - total("equity")) * 100) / 100;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const balances = accounts.map((a) => ({ accountId: a.id, amount: Number(values[a.id]) || 0 })).filter((b) => b.amount > 0);
    if (!balances.length) return toast.error("Enter at least one balance");
    try {
      await save.mutateAsync({ storeId, balances });
      toast.success("Opening balances posted");
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't post opening balances");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Opening balances — {storeName}</DialogTitle>
            <DialogDescription>
              Amounts as at close of {prettyDate(shiftYmd(startDate, -1))}. Leave blank what doesn't apply. <strong>Cash on Hand</strong> is the cash physically in the till — it becomes the first day's balance brought forward.
            </DialogDescription>
          </DialogHeader>
          {(["asset", "liability", "equity"] as const).map((type) => (
            <div key={type} className="grid gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[#5b6270]">{type === "asset" ? "What the business owns" : type === "liability" ? "What it owes" : "Owner's money in the business"}</h3>
              {accounts
                .filter((a) => a.type === type)
                .map((a) => (
                  <div key={a.id} className="grid grid-cols-[1fr_9rem] items-center gap-3">
                    <label htmlFor={`ob-${a.id}`} className="text-sm">
                      {a.code} · {a.name}
                    </label>
                    <input
                      id={`ob-${a.id}`}
                      type="number"
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                      className={`${fieldCls} text-right`}
                      value={values[a.id] ?? ""}
                      onChange={(e) => setValues((v) => ({ ...v, [a.id]: e.target.value }))}
                    />
                  </div>
                ))}
            </div>
          ))}
          <p className="text-sm text-[#5b6270]">
            Balancing figure to Opening Balance Equity: <strong className="text-[#14181f]">{formatMoney(plug)}</strong>
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className={btnOutline} onClick={() => onOpenChange(false)}>
              Cancel
            </button>
            <button type="submit" className={btnDark} disabled={save.isPending}>
              {save.isPending ? "Posting…" : "Post opening balances"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
