-- ============================================================================
--  HydroFlow — Expense Tracker (ICICI Bank SMS Auto-Logger)
--  Run this ONCE in your Supabase SQL Editor (Dashboard → SQL Editor → New query)
--  This is a NEW, isolated feature. It does not modify water_logs, settings,
--  or reminder_logs in any way — completely additive to your existing schema.
-- ============================================================================

-- 1) Expenses table
CREATE TABLE IF NOT EXISTS expenses (
    id SERIAL PRIMARY KEY,
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    payee TEXT,
    txn_date DATE NOT NULL,
    upi_ref TEXT,                      -- UPI/IMPS/Txn reference number, used for dedup
    raw_message TEXT NOT NULL,         -- original SMS text, kept for audits/debugging
    type VARCHAR(10) NOT NULL CHECK (type IN ('debit', 'credit')),
    source VARCHAR(20) NOT NULL DEFAULT 'regex', -- 'regex' or 'gemini' (which parser handled it)
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Dedup safeguard: the SAME upi_ref can never be inserted twice.
-- (Postgres allows multiple NULLs under a UNIQUE constraint, which is fine —
-- messages without any reference number simply skip dedup-by-ref; the API
-- route additionally guards against exact duplicate raw_message content.)
CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_upi_ref_unique
  ON expenses (upi_ref)
  WHERE upi_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_expenses_txn_date ON expenses(txn_date);
CREATE INDEX IF NOT EXISTS idx_expenses_type ON expenses(type);

-- 2) Table for messages that were received but NOT logged as a transaction
--    (bill reminders, failed autopay, statement notices, noise). Useful for
--    debugging your parser without polluting the expenses table.
CREATE TABLE IF NOT EXISTS expense_skipped_messages (
    id SERIAL PRIMARY KEY,
    raw_message TEXT NOT NULL,
    classification VARCHAR(30) NOT NULL, -- bill_reminder / failed_autopay / statement_notice / noise / not_a_transaction
    source VARCHAR(20) NOT NULL DEFAULT 'regex',
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_expense_skipped_received_at ON expense_skipped_messages(received_at);

-- ============================================================================
--  Row Level Security
--  Frontend (anon key) can only READ expenses (for the dashboard charts).
--  All WRITES happen exclusively through the Vercel API route using the
--  SERVICE ROLE key (server-side only, bypasses RLS) — the anon key can
--  never insert/update/delete a row, so a leaked anon key cannot forge
--  fake transactions into your expense history.
-- ============================================================================

ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_skipped_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow read-only access to expenses"
    ON expenses FOR SELECT
    USING (true);

CREATE POLICY "Allow read-only access to expense_skipped_messages"
    ON expense_skipped_messages FOR SELECT
    USING (true);

-- No INSERT/UPDATE/DELETE policies are created for the anon role on purpose.
-- The webhook API route uses the service_role key, which bypasses RLS entirely.

-- ============================================================================
--  Automatic Cleanup — delete expense data older than 1 YEAR
--  (separate pg_cron job from the existing hydroflow-daily-cleanup job,
--  which only touches water_logs/reminder_logs and is untouched by this file)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION hydroflow_delete_old_expenses()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM expenses
  WHERE txn_date < (CURRENT_DATE - INTERVAL '1 year');

  DELETE FROM expense_skipped_messages
  WHERE received_at < (NOW() - INTERVAL '1 year');
END;
$$;

SELECT cron.unschedule('hydroflow-expenses-cleanup')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'hydroflow-expenses-cleanup'
);

SELECT cron.schedule(
  'hydroflow-expenses-cleanup',   -- job name
  '30 3 * * *',                   -- every day at 03:30 UTC (offset from the 03:00 water cleanup job)
  'SELECT hydroflow_delete_old_expenses();'
);

-- ============================================================================
--  VERIFICATION QUERIES
-- ============================================================================

-- Confirm the scheduled job exists
SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'hydroflow-expenses-cleanup';

-- View recent expenses
SELECT * FROM expenses ORDER BY txn_date DESC, id DESC LIMIT 20;

-- View recently skipped (non-transactional) messages
SELECT * FROM expense_skipped_messages ORDER BY received_at DESC LIMIT 20;

-- Manually trigger cleanup right now (optional — useful for testing)
-- SELECT hydroflow_delete_old_expenses();

-- Health check: row counts + oldest remaining row
SELECT
  (SELECT COUNT(*) FROM expenses) AS expenses_rows,
  (SELECT MIN(txn_date) FROM expenses) AS oldest_expense_date,
  (SELECT COUNT(*) FROM expense_skipped_messages) AS skipped_rows;
