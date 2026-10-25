/**
 * Supabase client — talks to the self-hosted Auth/PostgREST/Realtime/Storage
 * stack behind the Kong gateway, on the shared SmartCare backend in Azure
 * UAE North (same backend and database as the patient app).
 *
 * The URL and anon key come only from EXPO_PUBLIC_SUPABASE_URL /
 * EXPO_PUBLIC_SUPABASE_ANON_KEY, set in one place per build path: eas.json
 * `env` (all three EAS profiles) and, for local development, `.env` copied
 * from `.env.example`. No fallback: a missing value fails loudly at start-up
 * instead of silently pointing at some other server.
 */
import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

/**
 * Trims whitespace and strips anything outside the printable-ASCII range.
 * Both values end up as literal HTTP header content (`apikey`,
 * `Authorization: Bearer <key>`) on every request — headers can only hold
 * Latin-1 bytes, so a stray non-ASCII character here (an invisible
 * character picked up from copy/pasting into a dashboard, a trailing
 * newline, a smart-quote autocorrect) throws deep inside the browser's
 * fetch implementation with a near-useless error ("Type error" in Safari,
 * a raw byte-value message in Firefox/Chrome) instead of failing clearly
 * at the one place that actually knows what's wrong.
 */
function sanitizeEnvValue(name: string, raw: string | undefined): string {
  const value = (raw ?? '').trim();
  // eslint-disable-next-line no-control-regex
  const stripped = value.replace(/[^\x20-\x7E]/g, '');
  if (!stripped) {
    throw new Error(`${name} is missing — check your environment configuration.`);
  }
  if (stripped.length !== value.length) {
    console.error(
      `[supabase] ${name} contained ${value.length - stripped.length} non-ASCII character(s) — ` +
        `they were stripped, but the stored value is corrupted and should be re-entered.`,
    );
  }
  return stripped;
}

const supabaseUrl = sanitizeEnvValue('EXPO_PUBLIC_SUPABASE_URL', process.env.EXPO_PUBLIC_SUPABASE_URL);
const supabaseAnonKey = sanitizeEnvValue('EXPO_PUBLIC_SUPABASE_ANON_KEY', process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);

// Which backend this build talks to — same line the patient app prints, so a
// misconfigured build is obvious from the Metro log. Dev builds only.
if (__DEV__) console.log('[smartcare] database/sign-in:', supabaseUrl);

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
