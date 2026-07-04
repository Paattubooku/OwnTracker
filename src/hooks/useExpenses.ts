/**
 * React hook for the Expense Tracker feature.
 * Completely independent from useHydration.ts — no shared state, no
 * modification to the existing water-tracker hook.
 */

import { useState, useEffect, useCallback } from 'react';
import type { Expense, ExpenseSummary } from '../types/expense';
import { getRecentExpenses, getExpenseSummary } from '../lib/expenses';

export function useExpenses() {
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [summary, setSummary] = useState<ExpenseSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [recentExpenses, expenseSummary] = await Promise.all([
        getRecentExpenses(20),
        getExpenseSummary(),
      ]);
      setExpenses(recentExpenses);
      setSummary(expenseSummary);
      setError(null);
    } catch (err) {
      console.error('Failed to load expenses:', err);
      setError(err instanceof Error ? err.message : 'Failed to load expenses');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return {
    expenses,
    summary,
    isLoading,
    error,
    refresh,
  };
}
