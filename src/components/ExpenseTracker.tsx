/**
 * Expense Tracker dashboard card.
 * Displays auto-logged ICICI Bank transactions (via the SMS webhook) —
 * read-only view, matches the existing app's visual language.
 */

import { useState } from 'react';
import { useExpenses } from '../hooks/useExpenses';

function formatCurrency(amount: number): string {
  return `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function formatDate(dateStr: string): string {
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
  });
}

export function ExpenseTracker() {
  const { expenses, summary, isLoading, error, refresh } = useExpenses();
  const [showAll, setShowAll] = useState(false);

  const visibleExpenses = showAll ? expenses : expenses.slice(0, 6);

  return (
    <div className="w-full bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden">
      <div className="p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <span className="text-2xl">💳</span>
            <div>
              <h3 className="font-semibold text-slate-800">Expense Tracker</h3>
              <p className="text-xs text-slate-400">Auto-logged from ICICI Bank SMS</p>
            </div>
          </div>
          <button
            onClick={refresh}
            className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-50 rounded-lg transition-colors"
            title="Refresh"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path
                d="M4 4v5h5M20 20v-5h-5M4 9a8 8 0 0114-4.9M20 15a8 8 0 01-14 4.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {isLoading && (
          <div className="text-center py-8 text-slate-400 text-sm">Loading expenses…</div>
        )}

        {error && !isLoading && (
          <div className="bg-red-50 border border-red-100 rounded-xl p-4 text-sm text-red-600">
            {error}
          </div>
        )}

        {!isLoading && !error && summary && (
          <>
            {/* Summary stats */}
            <div className="grid grid-cols-3 gap-3 mb-5">
              <div className="text-center p-3 bg-gradient-to-br from-rose-50 to-red-50 rounded-xl">
                <span className="text-lg font-bold text-rose-600 block">
                  {formatCurrency(summary.todayTotal)}
                </span>
                <span className="text-xs text-rose-700 font-medium">Today</span>
              </div>
              <div className="text-center p-3 bg-gradient-to-br from-orange-50 to-amber-50 rounded-xl">
                <span className="text-lg font-bold text-orange-600 block">
                  {formatCurrency(summary.monthTotal)}
                </span>
                <span className="text-xs text-orange-700 font-medium">This Month</span>
              </div>
              <div className="text-center p-3 bg-gradient-to-br from-emerald-50 to-teal-50 rounded-xl">
                <span className="text-lg font-bold text-emerald-600 block">
                  {formatCurrency(summary.monthCreditTotal)}
                </span>
                <span className="text-xs text-emerald-700 font-medium">Received</span>
              </div>
            </div>

            {/* Top payees */}
            {summary.topPayees.length > 0 && (
              <div className="mb-5">
                <h4 className="text-sm font-medium text-slate-600 mb-2">Top Spends (30 days)</h4>
                <div className="space-y-1.5">
                  {summary.topPayees.map((p) => (
                    <div key={p.payee} className="flex items-center justify-between text-sm">
                      <span className="text-slate-600 truncate">{p.payee}</span>
                      <span className="font-medium text-slate-800">{formatCurrency(p.total)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Recent transactions */}
            <div>
              <h4 className="text-sm font-medium text-slate-600 mb-2">Recent Transactions</h4>
              {expenses.length === 0 ? (
                <div className="text-center py-6">
                  <span className="text-3xl mb-2 block">📭</span>
                  <p className="text-sm text-slate-400">
                    No transactions yet — waiting for your first SMS webhook call.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {visibleExpenses.map((expense) => (
                    <div
                      key={expense.id}
                      className="flex items-center justify-between p-3 bg-slate-50 rounded-xl"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="text-xl">{expense.type === 'debit' ? '↗️' : '↘️'}</span>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-700 truncate">
                            {expense.payee || 'Unknown'}
                          </p>
                          <p className="text-xs text-slate-400">{formatDate(expense.txn_date)}</p>
                        </div>
                      </div>
                      <span
                        className={`text-sm font-semibold whitespace-nowrap ${
                          expense.type === 'debit' ? 'text-red-600' : 'text-emerald-600'
                        }`}
                      >
                        {expense.type === 'debit' ? '-' : '+'}
                        {formatCurrency(expense.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {expenses.length > 6 && (
                <button
                  onClick={() => setShowAll(!showAll)}
                  className="w-full mt-3 py-2 text-sm text-blue-600 hover:text-blue-700 font-medium"
                >
                  {showAll ? 'Show Less' : `Show All (${expenses.length})`}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
