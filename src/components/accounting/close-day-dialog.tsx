"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import api from "#/lib/api/client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { btnDark, btnOutline } from "#/components/expenses";
import type { AcctContext, CashBook } from "./types";
import { Field, Notice, formatMoney, prettyDate, useAcctAction } from "./shared";

export function CloseDayDialog({
  open,
  onOpenChange,
  ctx,
  book,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: AcctContext;
  book: CashBook;
}) {
  const [counted, setCounted] = useState("");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (open) {
      setCounted("");
      setNotes("");
    }
  }, [open]);

  const close = useAcctAction((vars: Record<string, unknown>) => api.post("/api/accounting/cash-book/close", vars));

  const hasCount = counted.trim() !== "" && Number.isFinite(Number(counted));
  const countedValue = hasCount ? Number(counted) : null;
  const variance = countedValue === null ? 0 : Math.round((countedValue - book.closingBalance) * 100) / 100;
  const carried = countedValue ?? book.closingBalance;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (countedValue !== null && countedValue < 0) return toast.error("Counted cash can't be negative");
    try {
      await close.mutateAsync({
        storeId: ctx.storeId,
        date: book.date,
        countedBalance: countedValue,
        notes: notes.trim() || undefined,
      });
      toast.success(`Day closed — ${formatMoney(carried)} carried forward`);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't close the day");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Close {prettyDate(book.date)}</DialogTitle>
            <DialogDescription>
              Count the cash in the drawer and enter it below. The closing balance is carried forward as tomorrow's balance brought forward.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-3 gap-3 rounded-[10px] bg-[#f6f7f9] p-3 text-sm">
            <div>
              <div className="text-xs text-[#5b6270]">Brought forward</div>
              <div className="font-semibold tabular-nums">{formatMoney(book.openingBalance)}</div>
            </div>
            <div>
              <div className="text-xs text-[#5b6270]">In − out today</div>
              <div className="font-semibold tabular-nums">{formatMoney(book.totalReceipts - book.totalPayments)}</div>
            </div>
            <div>
              <div className="text-xs text-[#5b6270]">Should be in drawer</div>
              <div className="font-semibold tabular-nums">{formatMoney(book.closingBalance)}</div>
            </div>
          </div>

          <Field label="Cash counted" htmlFor="cd-counted" hint="Leave blank to close without a count — the book balance is carried forward.">
            <Input
              id="cd-counted"
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              placeholder={book.closingBalance.toFixed(2)}
              value={counted}
              onChange={(e) => setCounted(e.target.value)}
              autoFocus
            />
          </Field>

          {countedValue !== null && Math.abs(variance) >= 0.005 && (
            <Notice tone="warn">
              <span>
                Cash is <strong>{variance > 0 ? "over" : "short"} by {formatMoney(Math.abs(variance))}</strong>. This is posted to Cash Over / Short so the books match the drawer.
              </span>
            </Notice>
          )}

          <Field label="Notes (optional)" htmlFor="cd-notes">
            <Input id="cd-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={200} />
          </Field>

          <div className="flex items-center justify-between gap-2">
            <span className="text-sm text-[#5b6270]">
              Carried forward: <strong className="text-[#14181f]">{formatMoney(carried)}</strong>
            </span>
            <div className="flex gap-2">
              <button type="button" className={btnOutline} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="submit" className={btnDark} disabled={close.isPending}>
                {close.isPending ? "Closing…" : "Close day"}
              </button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
