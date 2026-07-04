/**
 * Expense Tracker types
 * Completely separate from the water-tracker types in src/types/index.ts —
 * nothing in that file was modified.
 */

export type ExpenseType = 'debit' | 'credit';

export interface Expense {
  id: number;
  amount: number;
  payee: string | null;
  txn_date: string; // YYYY-MM-DD
  upi_ref: string | null;
  raw_message: string;
  type: ExpenseType;
  source: 'regex' | 'gemini';
  created_at: string;
}

export interface ExpenseSummary {
  todayTotal: number;
  monthTotal: number;
  monthCreditTotal: number;
  last30DaysTotal: number;
  topPayees: Array<{ payee: string; total: number; count: number }>;
}
