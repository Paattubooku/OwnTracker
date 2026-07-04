/**
 * POST /api/expenses/webhook
 *
 * Receives the raw SMS text forwarded by an iPhone Automation ("When I
 * receive a message" from ICICI Bank -> Get Contents of URL -> POST here).
 *
 * Flow:
 *   1. Verify the shared secret header (x-webhook-secret) — this endpoint
 *      writes to your database, so it must not be publicly callable.
 *   2. Classify the message (regex first, Gemini Flash fallback) via
 *      api/_lib/expenseParser.ts.
 *   3. Non-transactional messages are logged to `expense_skipped_messages`
 *      (best-effort) and never touch the `expenses` table.
 *   4. Real debits/credits are upserted into `expenses`, deduped on
 *      `upi_ref` so retried/resent webhook calls never double-count spend.
 *
 * This is a Vercel Serverless Function — deployed automatically because it
 * lives under the top-level `api/` directory. It runs entirely server-side
 * and uses the SERVICE ROLE key (via api/_lib/supabaseAdmin.ts), which is
 * never exposed to the frontend bundle.
 */

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getSupabaseAdmin } from '../_lib/supabaseAdmin';
import { classifyMessage } from '../_lib/expenseParser';

interface WebhookBody {
  message?: string;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed. Use POST.' });
    return;
  }

  try {
    // ---- 1. Authenticate the webhook caller ----
    const providedSecret = req.headers['x-webhook-secret'];
    const expectedSecret = process.env.EXPENSE_WEBHOOK_SECRET;

    if (!expectedSecret) {
      res.status(500).json({
        success: false,
        error: 'Server misconfiguration: EXPENSE_WEBHOOK_SECRET is not set.',
      });
      return;
    }

    if (providedSecret !== expectedSecret) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    // ---- 2. Validate input ----
    const body = req.body as WebhookBody;
    const message = typeof body?.message === 'string' ? body.message.trim() : '';

    if (!message) {
      res.status(400).json({ success: false, error: '"message" (string) is required in the request body.' });
      return;
    }

    // ---- 3. Classify (regex first, Gemini Flash fallback) ----
    const geminiApiKey = process.env.GEMINI_API_KEY;
    const result = await classifyMessage(message, geminiApiKey);

    const supabase = getSupabaseAdmin();

    // ---- 4a. Non-transactional -> log separately, never insert into expenses ----
    if (result.classification === 'not_a_transaction') {
      const { error } = await supabase.from('expense_skipped_messages').insert({
        raw_message: message,
        classification: result.reason,
        source: result.source,
      });

      if (error) {
        // Non-fatal: the classification decision itself is still correct,
        // we just failed to log it for later debugging.
        console.error('[webhook] Failed to log skipped message:', error.message);
      }

      res.status(200).json({
        success: true,
        type: 'skipped',
        reason: result.reason,
        source: result.source,
      });
      return;
    }

    // ---- 4b. Real transaction -> upsert into expenses, deduped on upi_ref ----
    const type = result.classification === 'actual_debit' ? 'debit' : 'credit';

    const { data, error } = await supabase
      .from('expenses')
      .upsert(
        {
          amount: result.amount,
          payee: result.payee,
          txn_date: result.txn_date,
          upi_ref: result.upi_ref,
          raw_message: message,
          type,
          source: result.source,
        },
        { onConflict: 'upi_ref', ignoreDuplicates: true }
      )
      .select();

    if (error) {
      throw new Error(`Failed to insert expense: ${error.message}`);
    }

    const wasDuplicate = !data || data.length === 0;

    res.status(200).json({
      success: true,
      type: wasDuplicate ? 'duplicate_ignored' : type,
      source: result.source,
      record: wasDuplicate ? null : data[0],
    });
  } catch (err) {
    console.error('[webhook] Unexpected error:', err);
    res.status(500).json({
      success: false,
      error: err instanceof Error ? err.message : 'Unknown internal error',
    });
  }
}
