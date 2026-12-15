import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addDays, format } from "date-fns";
import { cn } from "@/lib/utils";
import { card, formatMoney } from "#/components/expenses";

export { formatMoney };

// ─── Dates (`yyyy-MM-dd` strings, the same format the API uses) ─────────────

export const toYmd = (d: Date) => format(d, "yyyy-MM-dd");

/** Parses `yyyy-MM-dd` as a LOCAL date (never `new Date("2026-11-30")`, which is UTC). */
export function fromYmd(value: string): Date {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export const shiftYmd = (value: string, days: number) => toYmd(addDays(fromYmd(value), days));
export const prettyDate = (value: string) => format(fromYmd(value), "EEE d MMM yyyy");
export const shortDate = (value: string) => format(fromYmd(value), "d MMM");
export const monthStart = (value: string) => `${value.slice(0, 7)}-01`;

// ─── Mutations ──────────────────────────────────────────────────────────────

/** Every accounting query key starts with `acct.` — one call refreshes them all. */
const isAcctKey = (key: unknown) => typeof key === "string" && key.startsWith("acct.");

export function useAcctAction<TVars, TData = any>(run: (vars: TVars) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation<TData, Error, TVars>({
    mutationFn: run,
    onSuccess: () => queryClient.invalidateQueries({ predicate: (q) => isAcctKey(q.queryKey[0]) }),
  });
}

// ─── Small UI pieces ────────────────────────────────────────────────────────

export const thCls = "py-2 px-2 text-xs font-medium text-[#5b6270]";
export const tdCls = "py-2.5 px-2";
export const numCls = "text-right tabular-nums";

export function Section({
  title,
  actions,
  children,
  className,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn(card, "min-w-0", className)}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          {title ? <h2 className="text-base font-semibold">{title}</h2> : <span />}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Pill({ tone, children }: { tone: "good" | "warn" | "bad" | "muted"; children: ReactNode }) {
  const tones = {
    good: "bg-[#e6f4ec] text-[#0f6b3a]",
    warn: "bg-[#fff4e0] text-[#8a5300]",
    bad: "bg-[#fdeceb] text-[#9a1c13]",
    muted: "bg-[#eef0f3] text-[#3d4452]",
  } as const;
  return <span className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", tones[tone])}>{children}</span>;
}

export function Notice({ tone, children }: { tone: "warn" | "info" | "bad"; children: ReactNode }) {
  const tones = {
    warn: "border-[#f1d9a8] bg-[#fff8e8] text-[#6b4500]",
    info: "border-[#c9d8f6] bg-[#eef3fe] text-[#1d3a8a]",
    bad: "border-[#f3c4c0] bg-[#fdf1f0] text-[#7a160f]",
  } as const;
  return <div className={cn("flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3 text-sm", tones[tone])}>{children}</div>;
}

export function Field({ label, htmlFor, children, hint }: { label: string; htmlFor?: string; children: ReactNode; hint?: string }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="text-sm font-medium text-[#14181f]">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-[#5b6270]">{hint}</p>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-sm text-[#5b6270]">{children}</p>;
}

/** Whole-number-friendly amount for tables; keeps the sign visible for negatives. */
export const money = (n: number) => formatMoney(n);
