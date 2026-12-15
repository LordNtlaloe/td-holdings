import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import api from "#/lib/api/client";
import { useApiQuery } from "#/lib/api/hooks";
import AppLayout from "#/layouts/app-layout";
import { SegmentedControl, fieldCls } from "#/components/expenses";
import {
  AccountsTab,
  CashBookTab,
  JournalTab,
  LedgersTab,
  OpeningBalancesPrompt,
  ReportsTab,
  SetupPanel,
  type AcctContext,
  type Overview,
} from "#/components/accounting";

export const Route = createFileRoute("/dashboard/accounting/")({
  component: AccountingPage,
});

type Tab = "cashbook" | "journal" | "ledgers" | "reports" | "accounts";

const TABS: { value: Tab; label: string }[] = [
  { value: "cashbook", label: "Cash book" },
  { value: "journal", label: "Journal" },
  { value: "ledgers", label: "Ledgers" },
  { value: "reports", label: "Reports" },
  { value: "accounts", label: "Accounts" },
];

function AccountingPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("cashbook");
  const [pickedStore, setPickedStore] = useState("");

  const { data: overview } = useApiQuery<Overview>("acct.overview", "/api/accounting/overview");

  const storeId = overview ? (overview.isGlobal ? pickedStore || overview.stores[0]?.id || "" : overview.defaultStoreId ?? "") : "";
  const configured = !!overview?.configured;

  // Post any sales/expenses that aren't in the ledger yet, in slices, then refresh.
  useEffect(() => {
    if (!configured || !storeId) return;
    let cancelled = false;
    (async () => {
      try {
        for (let i = 0; i < 60 && !cancelled; i++) {
          const result = await api.post<{ pending: boolean }>("/api/accounting/sync", { storeId });
          if (!result.pending) break;
        }
      } catch {
        // The pages show their own errors; a failed background sync shouldn't add noise.
      } finally {
        if (!cancelled) {
          queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("acct.") && q.queryKey[0] !== "acct.overview" });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [configured, storeId, queryClient]);

  const ctx = useMemo<AcctContext | null>(() => {
    if (!overview || !overview.configured || !overview.startDate || !storeId) return null;
    return {
      storeId,
      storeName: overview.stores.find((s) => s.id === storeId)?.name ?? "",
      stores: overview.stores,
      isGlobal: overview.isGlobal,
      isAdmin: overview.role === "admin" || overview.role === "super_admin",
      today: overview.today,
      startDate: overview.startDate,
    };
  }, [overview, storeId]);

  return (
    <AppLayout>
      <div className="min-h-full bg-[#f6f7f9] px-6 py-8 text-[#14181f]">
        <div className="mx-auto flex max-w-310 flex-col gap-5">
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold">Accounting</h1>
              <p className="mt-1 text-sm text-[#5b6270]">Cash book, journal, ledgers and financial statements.</p>
            </div>
            {configured && overview && (
              <div className="flex flex-wrap items-center gap-2">
                {overview.isGlobal && (
                  <select aria-label="Store" value={storeId} onChange={(e) => setPickedStore(e.target.value)} className={fieldCls}>
                    {overview.stores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
                <SegmentedControl<Tab> label="Section" options={TABS} value={tab} onChange={setTab} />
              </div>
            )}
          </header>

          {!overview && <p className="py-10 text-center text-sm text-[#5b6270]">Loading…</p>}
          {overview && !overview.configured && <SetupPanel overview={overview} />}

          {ctx && overview && (
            <>
              {ctx.isAdmin && !overview.openedStores.includes(ctx.storeId) && (
                <OpeningBalancesPrompt storeId={ctx.storeId} storeName={ctx.storeName} startDate={ctx.startDate} />
              )}
              {tab === "cashbook" && <CashBookTab key={ctx.storeId} ctx={ctx} />}
              {tab === "journal" && <JournalTab key={ctx.storeId} ctx={ctx} />}
              {tab === "ledgers" && <LedgersTab key={ctx.storeId} ctx={ctx} />}
              {tab === "reports" && <ReportsTab key={ctx.storeId} ctx={ctx} />}
              {tab === "accounts" && <AccountsTab key={ctx.storeId} ctx={ctx} postCogs={overview.postCogs} />}
            </>
          )}
          {overview?.configured && !storeId && (
            <p className="py-10 text-center text-sm text-[#5b6270]">No store is associated with your account.</p>
          )}
        </div>
      </div>
    </AppLayout>
  );
}
