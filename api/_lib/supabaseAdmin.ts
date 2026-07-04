/**
 * Server-only Supabase client using the SERVICE ROLE key.
 *
 * IMPORTANT: This file must NEVER be imported from any file inside `src/`
 * (the Vite-bundled frontend). It is only used by files inside `api/`,
 * which run exclusively as Vercel serverless functions on the server.
 * The service role key bypasses Row Level Security entirely, so it must
 * never reach the browser bundle.
 *
 * This is completely separate from `src/lib/supabase.ts` (the existing
 * client-side anon-key client used by the water tracker) — nothing in
 * that file was changed or is affected by this one.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let _adminClient: SupabaseClient | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  if (_adminClient) return _adminClient;

  // Accept either a dedicated SUPABASE_URL or fall back to the existing
  // VITE_SUPABASE_URL value (Vercel exposes all env vars to serverless
  // functions via process.env regardless of the VITE_ prefix).
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error(
      'Supabase admin client is not configured. Set SUPABASE_URL (or reuse VITE_SUPABASE_URL) ' +
      'and SUPABASE_SERVICE_ROLE_KEY in your Vercel project environment variables.'
    );
  }

  _adminClient = createClient(url, serviceRoleKey, {
    auth: { persistSession: false },
  });

  return _adminClient;
}
