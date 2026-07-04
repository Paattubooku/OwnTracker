/**
 * ICICI Bank SMS Parser
 *
 * Strategy (cheapest first):
 *   1. Regex-match NON-TRANSACTIONAL messages first (bill reminders, failed
 *      autopay, statement notices, promotional/fee notices) and reject them
 *      immediately — these NEVER reach Gemini and NEVER hit the expenses table.
 *   2. Regex-match the known ACTUAL TRANSACTION formats (UPI debit, UPI
 *      credit, IMPS credit, cardless ATM withdrawal, credit card spend,
 *      bill auto-debit paid confirmation, credit card autopay confirmation).
 *      This covers ~90% of real messages instantly, for free, with no
 *      network call.
 *   3. Only if NEITHER of the above matched, fall back to Gemini Flash with
 *      a strict classification+extraction prompt. This catches format
 *      variants without needing to hand-write a new regex for every one.
 */

import { createHash } from 'node:crypto';

export type ExpenseClassification = 'actual_debit' | 'actual_credit' | 'not_a_transaction';

export type NonTransactionReason =
  | 'bill_reminder'
  | 'failed_autopay'
  | 'statement_notice'
  | 'noise';

export interface ParsedTransaction {
  classification: 'actual_debit' | 'actual_credit';
  amount: number;
  payee: string | null;
  txn_date: string; // YYYY-MM-DD
  upi_ref: string | null;
  source: 'regex' | 'gemini';
}

export interface ParsedNonTransaction {
  classification: 'not_a_transaction';
  reason: NonTransactionReason;
  source: 'regex' | 'gemini';
}

export type ParseResult = ParsedTransaction | ParsedNonTransaction;

// ============================================================================
// Helpers
// ============================================================================

const MONTH_MAP: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * Parses ICICI's two observed date formats into YYYY-MM-DD:
 *   - "01-Jun-26"   (DD-MMM-YY)
 *   - "12-06-2026"  (DD-MM-YYYY)
 */
export function parseIciciDate(raw: string): string {
  const ddMmmYy = raw.match(/^(\d{2})-([A-Za-z]{3})-(\d{2})$/);
  if (ddMmmYy) {
    const [, day, monAbbrev, yy] = ddMmmYy;
    const month = MONTH_MAP[monAbbrev.toLowerCase()];
    if (month) return `20${yy}-${month}-${day}`;
  }

  const ddMmYyyy = raw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (ddMmYyyy) {
    const [, day, month, year] = ddMmYyyy;
    return `${year}-${month}-${day}`;
  }

  // Unrecognized format — fall back to today rather than throwing, since a
  // slightly-wrong date is far less harmful than crashing the whole request.
  return new Date().toISOString().split('T')[0];
}

/** Strips commas ("10,000.00" -> 10000.00) and parses to a number. */
function parseAmount(raw: string): number {
  return parseFloat(raw.replace(/,/g, ''));
}

/**
 * Generates a stable synthetic reference for messages that legitimately have
 * no UPI/IMPS/Txn reference number (e.g. plain credit card spend alerts).
 * Hashing the exact raw message means a genuine retry/resend of the SAME
 * SMS text still dedups correctly against the unique index on upi_ref.
 */
function syntheticRef(message: string): string {
  return 'sig_' + createHash('sha256').update(message.trim()).digest('hex').slice(0, 20);
}

function cleanPayee(raw: string | undefined | null): string | null {
  if (!raw) return null;
  return raw.replace(/\s+/g, ' ').trim() || null;
}

// ============================================================================
// Step 1 — Non-transactional message detection (checked FIRST, cheapest)
// ============================================================================

function classifyNonTransaction(message: string): NonTransactionReason | null {
  const m = message.toLowerCase();

  // Bill reminder — money has NOT moved yet, just a heads-up
  if (m.includes('will be auto-debited on') || m.includes('will auto-deduct on')) {
    return 'bill_reminder';
  }
  if (m.includes('amount will be debited from') && m.includes('please ignore if paid')) {
    return 'bill_reminder';
  }

  // Failed autopay — explicitly says money was NOT debited
  if (m.includes('not debited') && m.includes('cbs rejection')) {
    return 'failed_autopay';
  }

  // Statement notice — informational, no money movement
  if (m.includes('statement is sent to')) {
    return 'statement_notice';
  }

  // Generic promotional / fee-change notices with no transaction verbs
  if (
    (m.includes('revised') && m.includes('fee') && m.includes('updated')) ||
    (m.includes('for details, visit') && !m.includes('debited') && !m.includes('credited'))
  ) {
    return 'noise';
  }

  return null;
}

// ============================================================================
// Step 2 — Regex extraction for known ACTUAL TRANSACTION formats
// ============================================================================

function tryRegexTransaction(message: string): ParsedTransaction | null {
  // --- UPI debit: "Acct XX219 debited for Rs 40.00 on 01-Jun-26; HOT N SPICY credited. UPI:651870302957."
  let match = message.match(
    /Acct\s+XX\d+\s+debited for Rs\s*([\d,]+\.\d{2})\s+on\s+(\d{2}-[A-Za-z]{3}-\d{2});\s*(.+?)\s+credited\.?\s*UPI:(\d+)/i
  );
  if (match) {
    const [, amount, date, payee, ref] = match;
    return {
      classification: 'actual_debit',
      amount: parseAmount(amount),
      payee: cleanPayee(payee),
      txn_date: parseIciciDate(date),
      upi_ref: ref,
      source: 'regex',
    };
  }

  // --- UPI credit: "Acct XX219 is credited with Rs 16.80 on 01-Jun-26 from supermoney. UPI:615210447014-ICICI Bank."
  match = message.match(
    /Acct\s+XX\d+\s+is credited with Rs\s*([\d,]+\.\d{2})\s+on\s+(\d{2}-[A-Za-z]{3}-\d{2})\s+from\s+(.+?)\.\s*UPI:(\d+)/i
  );
  if (match) {
    const [, amount, date, payee, ref] = match;
    return {
      classification: 'actual_credit',
      amount: parseAmount(amount),
      payee: cleanPayee(payee),
      txn_date: parseIciciDate(date),
      upi_ref: ref,
      source: 'regex',
    };
  }

  // --- IMPS credit: "Account XX219 is credited with Rs 10,000.00 on 02-Jun-26 by Account linked to mobile number XXXXX00000. IMPS Ref. no. 615313747552"
  match = message.match(
    /Account\s+XX\d+\s+is credited with Rs\s*([\d,]+\.\d{2})\s+on\s+(\d{2}-[A-Za-z]{3}-\d{2})\s+by\s+(.+?)\.\s*IMPS Ref\.?\s*no\.?\s*(\d+)/i
  );
  if (match) {
    const [, amount, date, payee, ref] = match;
    return {
      classification: 'actual_credit',
      amount: parseAmount(amount),
      payee: cleanPayee(payee),
      txn_date: parseIciciDate(date),
      upi_ref: ref,
      source: 'regex',
    };
  }

  // --- Cardless ATM withdrawal: "Rs. 2,000.00 cardless withdrawal at ICICI Bank ATM on 10-Jun-26. Info: CCW*27801HHR*14970530*6723*C."
  match = message.match(
    /Rs\.?\s*([\d,]+\.\d{2})\s+cardless withdrawal at ICICI Bank ATM on\s+(\d{2}-[A-Za-z]{3}-\d{2})\.\s*Info:\s*([\w*]+)/i
  );
  if (match) {
    const [, amount, date, ref] = match;
    return {
      classification: 'actual_debit',
      amount: parseAmount(amount),
      payee: 'ATM Cash Withdrawal',
      txn_date: parseIciciDate(date),
      upi_ref: ref,
      source: 'regex',
    };
  }

  // --- Credit card spend: "INR 1,237.82 spent using ICICI Bank Card XX8006 on 12-Jun-26 on ICICI BILL PAY. Avl Limit: ..."
  match = message.match(
    /INR\s*([\d,]+\.\d{2})\s+spent using ICICI Bank Card\s+XX\d+\s+on\s+(\d{2}-[A-Za-z]{3}-\d{2})\s+on\s+(.+?)\.\s*Avl/i
  );
  if (match) {
    const [, amount, date, payee] = match;
    return {
      classification: 'actual_debit',
      amount: parseAmount(amount),
      payee: cleanPayee(payee),
      txn_date: parseIciciDate(date),
      upi_ref: syntheticRef(message),
      source: 'regex',
    };
  }

  // --- Bill auto-debit PAID confirmation: "ACT Fibernet bill of Rs 1237.82 for Account Number/User Name 108863157766 paid on 12-06-2026 12:10 PM. Txn ID: IC3161630000001U8AK6-ICICI Bank"
  match = message.match(
    /^(.+?)\s+bill of Rs\s*([\d,.]+)\s+for .*?paid on\s+(\d{2}-\d{2}-\d{4})\s+[\d:]+\s*[AP]M\.\s*Txn ID:\s*(\S+)/i
  );
  if (match) {
    const [, payee, amount, date, txnId] = match;
    return {
      classification: 'actual_debit',
      amount: parseAmount(amount),
      payee: cleanPayee(payee),
      txn_date: parseIciciDate(date),
      upi_ref: txnId.replace(/-ICICI Bank\.?$/i, ''),
      source: 'regex',
    };
  }

  // --- Credit card autopay payment confirmation: "thank you for your payment of INR 1,237.82 towards ICICI Bank Credit Card Account XX3224 through Auto Debit from Account XX0219 on 20-Jun-26"
  match = message.match(
    /thank you for your payment of INR\s*([\d,]+\.\d{2})\s+towards\s+(.+?)\s+through Auto Debit from Account\s+XX\d+\s+on\s+(\d{2}-[A-Za-z]{3}-\d{2})/i
  );
  if (match) {
    const [, amount, payee, date] = match;
    return {
      classification: 'actual_debit',
      amount: parseAmount(amount),
      payee: cleanPayee(payee),
      txn_date: parseIciciDate(date),
      upi_ref: syntheticRef(message),
      source: 'regex',
    };
  }

  return null;
}

// ============================================================================
// Step 3 — Gemini Flash fallback (only reached if steps 1 & 2 both miss)
// ============================================================================

const GEMINI_MODEL = 'gemini-2.0-flash';

const GEMINI_SYSTEM_PROMPT = `You are a strict parser for Indian bank SMS alerts (ICICI Bank).
Classify the given SMS into EXACTLY one of: actual_debit, actual_credit, not_a_transaction.

Rules:
- actual_debit: money has ACTUALLY left the account (UPI debit, ATM withdrawal, card spend, a bill that says "paid" or "payment ... through Auto Debit").
- actual_credit: money has ACTUALLY arrived in the account (UPI/IMPS credit).
- not_a_transaction: bill reminders ("will be auto-debited on", "due on"), failed/rejected autopay ("not debited", "cbs rejection"), statement notices, promotional or fee-change notices, or anything else where money has NOT actually moved.

Only actual_debit or actual_credit should include transaction fields — for not_a_transaction, set amount, payee, and upi_ref to null.

Dates in the message may appear as DD-MMM-YY (e.g. 01-Jun-26) or DD-MM-YYYY (e.g. 12-06-2026). Always output txn_date as YYYY-MM-DD.

Respond with STRICT JSON ONLY (no markdown, no code fences, no explanation) matching exactly this schema:
{"classification": "actual_debit" | "actual_credit" | "not_a_transaction", "amount": number | null, "payee": string | null, "txn_date": string | null, "upi_ref": string | null}`;

interface GeminiJsonResult {
  classification: ExpenseClassification;
  amount: number | null;
  payee: string | null;
  txn_date: string | null;
  upi_ref: string | null;
}

async function callGeminiFallback(message: string, apiKey: string): Promise<ParseResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: message }] }],
      systemInstruction: { parts: [{ text: GEMINI_SYSTEM_PROMPT }] },
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Gemini API request failed (${response.status}): ${errorText.slice(0, 200)}`);
  }

  const data = await response.json();
  const text: string | undefined = data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!text) {
    throw new Error('Gemini API returned an empty response');
  }

  let parsed: GeminiJsonResult;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Gemini API returned non-JSON output: ${text.slice(0, 200)}`);
  }

  if (parsed.classification === 'not_a_transaction') {
    return { classification: 'not_a_transaction', reason: 'noise', source: 'gemini' };
  }

  if (parsed.amount === null || parsed.txn_date === null) {
    // Gemini said it was a transaction but couldn't extract required fields —
    // treat conservatively as non-transactional rather than risk a bad row.
    return { classification: 'not_a_transaction', reason: 'noise', source: 'gemini' };
  }

  return {
    classification: parsed.classification as 'actual_debit' | 'actual_credit',
    amount: parsed.amount,
    payee: cleanPayee(parsed.payee),
    txn_date: parsed.txn_date,
    upi_ref: parsed.upi_ref || syntheticRef(message),
    source: 'gemini',
  };
}

// ============================================================================
// Public entry point
// ============================================================================

/**
 * Classifies and (if applicable) extracts transaction data from a raw SMS.
 * `geminiApiKey` is optional — if omitted and both regex passes miss, the
 * message is conservatively classified as `noise` rather than throwing.
 */
export async function classifyMessage(
  message: string,
  geminiApiKey?: string
): Promise<ParseResult> {
  const trimmed = message.trim();

  // Step 1: cheap non-transaction rejection — never touches Gemini.
  const nonTxnReason = classifyNonTransaction(trimmed);
  if (nonTxnReason) {
    return { classification: 'not_a_transaction', reason: nonTxnReason, source: 'regex' };
  }

  // Step 2: cheap regex extraction — covers ~90% of real messages, free & instant.
  const regexResult = tryRegexTransaction(trimmed);
  if (regexResult) {
    return regexResult;
  }

  // Step 3: fallback to Gemini Flash only for genuinely unrecognized formats.
  if (geminiApiKey) {
    try {
      return await callGeminiFallback(trimmed, geminiApiKey);
    } catch (err) {
      // If Gemini itself fails (quota, network, bad key), don't crash the
      // webhook — log it as noise so the caller still gets a clean 200.
      console.error('[expenseParser] Gemini fallback failed:', err);
      return { classification: 'not_a_transaction', reason: 'noise', source: 'gemini' };
    }
  }

  // No Gemini key configured and regex couldn't match — safest default.
  return { classification: 'not_a_transaction', reason: 'noise', source: 'regex' };
}
