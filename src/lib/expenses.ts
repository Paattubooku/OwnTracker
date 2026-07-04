/**
 * Read-only client-side queries for the Expense Tracker feature.
 *
 * IMPORTANT: This file only ever READS from Supabase using the existing
 * anon-key client (see getSupabaseClient() in ./supabase.ts, which is
 * reused here unchanged). Row Level Security on the `expenses` table only
 * grants SELECT to the anon role — all writes happen exclusively through
 * the server-side webhook (api/expenses/webhook.ts) using the service role
 * key, so this file physically cannot insert/update/delete data even if it
 * tried. Nothing in the existing src/lib/supabase.ts was modified to add
 * this feature.
 */

import { getSupabaseClient } from './supabase';
import type { Expense, ExpenseSummary } from '../types/expense';

export async function getRecentExpenses(limit = 20): Promise<Expense[]> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase
    .from('expenses')
    .select('*')
    .order('txn_date', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to fetch expenses: ${error.message}`);
  }

  return (data || []) as Expense[];
}

function getMonthStartISO(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().split('T')[0];
}

function getDaysAgoISO(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().split('T')[0];
}

function getTodayISO(): string {
  return new Date().toISOString().split('T')[0];
}

export async function getExpenseSummary(): Promise<ExpenseSummary> {
  const supabase = getSupabaseClient();
  const monthStart = getMonthStartISO();
  const thirtyDaysAgo = getDaysAgoISO(30);
  const today = getTodayISO();

  const { data, error } = await supabase
    .from('expenses')
    .select('amount, payee, type, txn_date')
    .gte('txn_date', thirtyDaysAgo);

  if (error) {
    throw new Error(`Failed to fetch expense summary: ${error.message}`);
  }

  const rows = data || [];

  let todayTotal = 0;
  let monthTotal = 0;
  let monthCreditTotal = 0;
  let last30DaysTotal = 0;
  const payeeMap: Record<string, { total: number; count: number }> = {};

  for (const row of rows) {
    const amount = Number(row.amount) || 0;

    if (row.type === 'debit') {
      last30DaysTotal += amount;

      if (row.txn_date >= monthStart) {
        monthTotal += amount;
      }
      if (row.txn_date === today) {
        todayTotal += amount;
      }

      const payeeName = row.payee || 'Unknown';
      if (!payeeMap[payeeName]) {
        payeeMap[payeeName] = { total: 0, count: 0 };
      }
      payeeMap[payeeName].total += amount;
      payeeMap[payeeName].count += 1;
    } else if (row.type === 'credit' && row.txn_date >= monthStart) {
      monthCreditTotal += amount;
    }
  }

  const topPayees = Object.entries(payeeMap)
    .map(([payee, stats]) => ({ payee, total: stats.total, count: stats.count }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 5);

  return {
    todayTotal,
    monthTotal,
    monthCreditTotal,
    last30DaysTotal,
    topPayees,
  };
}
