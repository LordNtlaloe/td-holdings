export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

export interface Overview {
  configured: boolean;
  startDate: string | null;
  postCogs: boolean;
  role: string;
  isGlobal: boolean;
  defaultStoreId: string | null;
  today: string;
  stores: { id: string; name: string }[];
  /** Stores that already have an opening-balance entry. */
  openedStores: string[];
}

/** Everything a tab needs to know about who is looking at what. */
export interface AcctContext {
  storeId: string;
  storeName: string;
  stores: { id: string; name: string }[];
  isGlobal: boolean;
  isAdmin: boolean;
  today: string;
  startDate: string;
}

export interface Account {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subType: string | null;
  description: string | null;
  isSystem: boolean;
  isActive: boolean;
  debit: number;
  credit: number;
  balance: number;
}

export interface CashRow {
  key: string;
  kind: string;
  label: string;
  narration: string | null;
  counterAccount: string | null;
  count: number;
  amount: number;
  at: number;
  entryId: string | null;
  entryNumber: string | null;
}

export interface CashClosing {
  id: string;
  businessDate: string;
  openingBalance: number;
  receipts: number;
  payments: number;
  expectedClosing: number;
  countedBalance: number | null;
  variance: number;
  closingBalance: number;
  notes: string | null;
  closedAt: number;
}

export interface CashBook {
  configured: boolean;
  storeId: string;
  storeName: string;
  date: string;
  startDate: string;
  today: string;
  openingBalance: number;
  receipts: CashRow[];
  payments: CashRow[];
  totalReceipts: number;
  totalPayments: number;
  closingBalance: number;
  closing: CashClosing | null;
  staleBy: number;
  previous: { date: string; beforeStart: boolean; closed: boolean; closingBalance: number };
  pending: boolean;
}

export interface CashDay {
  date: string;
  openingBalance: number;
  receipts: number;
  payments: number;
  closingBalance: number;
  closed: boolean;
  countedBalance: number | null;
  variance: number;
}

export interface JournalLine {
  id: string;
  entryId: string;
  accountId: string;
  code: string;
  accountName: string;
  debit: number;
  credit: number;
  description: string | null;
  partyType: "customer" | "supplier" | null;
  partyId: string | null;
}

export interface JournalEntry {
  id: string;
  entryNumber: string;
  storeId: string;
  storeName: string;
  businessDate: string;
  memo: string | null;
  sourceType: string;
  status: "posted" | "reversed";
  createdByName: string | null;
  total: number;
  lines: JournalLine[];
}

export interface LedgerLine {
  lineId: string;
  entryId: string;
  entryNumber: string;
  date: string;
  memo: string | null;
  sourceType: string;
  code: string;
  accountName: string;
  description: string | null;
  debit: number;
  credit: number;
  balance: number;
}

export interface Ledger {
  from: string;
  to: string;
  account: { id: string; code: string; name: string; type: AccountType } | null;
  partyName: string | null;
  normalSide: "debit" | "credit";
  openingBalance: number;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  truncated: boolean;
  lines: LedgerLine[];
}

export interface PartyBalance {
  partyId: string;
  name: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface StatementLine {
  id: string;
  code: string;
  name: string;
  amount: number;
}

export interface TrialBalance {
  asOf: string;
  rows: { id: string; code: string; name: string; type: AccountType; debit: number; credit: number }[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

export interface IncomeStatement {
  from: string;
  to: string;
  income: StatementLine[];
  totalIncome: number;
  costOfSales: StatementLine[];
  totalCostOfSales: number;
  grossProfit: number;
  expenses: StatementLine[];
  totalExpenses: number;
  netProfit: number;
  estimatedCostOfSales: number | null;
  estimatedGrossProfit: number | null;
}

export interface BalanceSheet {
  asOf: string;
  assets: StatementLine[];
  totalAssets: number;
  liabilities: StatementLine[];
  totalLiabilities: number;
  equity: StatementLine[];
  profitToDate: number;
  totalEquity: number;
  difference: number;
  balanced: boolean;
}
