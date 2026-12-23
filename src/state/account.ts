/**
 * Account-level actions (backend migration 062 unless noted):
 * account deletion requests, password reset, the licence status shown in
 * Profile, and the work summary (salary model: visits and hours, no money).
 */
import { supabase } from '../lib/supabase';
import type { CaregiverProfile } from './profile';

// ------------------------------------------------------------ licence
export type LicenceStatus =
  | { kind: 'missing' }
  | { kind: 'valid'; daysLeft: number }
  | { kind: 'expiring'; daysLeft: number }
  | { kind: 'expired'; since: string };

/** Today's date in Dubai as 'YYYY-MM-DD' (the backend compares in Dubai time). */
export function dubaiToday(now = new Date()): string {
  return new Date(now.getTime() + 4 * 3600_000).toISOString().slice(0, 10);
}

export function licenceStatus(profile: Pick<CaregiverProfile, 'caregiver_licence_number' | 'caregiver_licence_expiry'> | null, today = dubaiToday()): LicenceStatus {
  const expiry = profile?.caregiver_licence_expiry;
  if (!profile?.caregiver_licence_number || !expiry) return { kind: 'missing' };
  if (expiry < today) return { kind: 'expired', since: expiry };
  const daysLeft = Math.round((Date.parse(expiry) - Date.parse(today)) / 86_400_000);
  return daysLeft <= 30 ? { kind: 'expiring', daysLeft } : { kind: 'valid', daysLeft };
}

export function formatDate(isoDate: string): string {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

// ------------------------------------------------------------ deletion
export type DeletionRequest = { id: string; requested_at: string; status: 'pending' | 'completed' | 'cancelled' };

export async function fetchPendingDeletion(): Promise<DeletionRequest | null> {
  const { data, error } = await supabase
    .from('account_deletion_requests')
    .select('id, requested_at, status')
    .eq('status', 'pending')
    .maybeSingle();
  if (error) return null; // before 062 the table does not exist: nothing pending
  return (data as DeletionRequest) ?? null;
}

export async function requestAccountDeletion(reason: string | null): Promise<{ request?: DeletionRequest; error?: string }> {
  const { data, error } = await supabase.rpc('request_account_deletion', { p_reason: reason });
  if (error) return { error: error.message };
  return { request: data as DeletionRequest };
}

export async function cancelAccountDeletion(): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('cancel_account_deletion');
  return error ? { error: error.message } : {};
}

// ------------------------------------------------------------ password reset
/**
 * Same reset flow as the patient app: GoTrue e-mails a link that opens the
 * website's reset-password page, where the new password is set. Needs the
 * server's outgoing e-mail to work (defect D-001).
 */
export const RESET_PAGE = `${(process.env.EXPO_PUBLIC_WEBSITE_URL || 'https://www.smartcareclinic.ae').replace(/\/+$/, '')}/reset-password`;

export async function sendPasswordReset(email: string): Promise<{ error?: string }> {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return { error: 'Enter the email address you sign in with.' };
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(address, { redirectTo: RESET_PAGE });
    if (error) {
      if (/rate|seconds/i.test(error.message)) return { error: 'Please wait a minute before asking for another link.' };
      return { error: "We couldn't send the email right now. Try again later, or ask your clinic to reset your password." };
    }
    return {};
  } catch {
    return { error: "Couldn't reach the server. Check your connection and try again." };
  }
}

// ------------------------------------------------------------ work summary
export type WorkPeriod = { label: string; visits: number; minutes: number };

type CompletedVisit = { scheduled_at: string; started_at: string | null; completed_at: string | null };

/** Minutes spent at the patient's home: arrival (started_at) to completion. */
export function visitMinutes(v: CompletedVisit): number {
  if (!v.started_at || !v.completed_at) return 0;
  const m = (Date.parse(v.completed_at) - Date.parse(v.started_at)) / 60_000;
  return m > 0 && m < 16 * 60 ? Math.round(m) : 0; // ignore impossible spans
}

/** Week (Monday start), this month and last month, in Dubai time. */
export function summarise(visits: CompletedVisit[], now = new Date()): WorkPeriod[] {
  const dubai = (iso: string) => new Date(Date.parse(iso) + 4 * 3600_000);
  const today = dubai(now.toISOString());
  const dayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const weekStart = dayStart - ((today.getUTCDay() + 6) % 7) * 86_400_000;
  const monthStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1);
  const lastMonthStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1);
  const periods = [
    { label: 'This week', from: weekStart, to: Infinity },
    { label: 'This month', from: monthStart, to: Infinity },
    { label: 'Last month', from: lastMonthStart, to: monthStart },
  ];
  return periods.map((p) => {
    const inside = visits.filter((v) => {
      const at = dubai(v.completed_at ?? v.scheduled_at).getTime();
      return at >= p.from && at < p.to;
    });
    return { label: p.label, visits: inside.length, minutes: inside.reduce((s, v) => s + visitMinutes(v), 0) };
  });
}

export function formatHours(minutes: number): string {
  if (minutes <= 0) return '0 h';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export async function fetchWorkSummary(now = new Date()): Promise<{ periods?: WorkPeriod[]; error?: string }> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { periods: summarise([], now) };
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1) - 4 * 3600_000).toISOString();
  const { data, error } = await supabase
    .from('home_care_visits')
    .select('scheduled_at, started_at, completed_at')
    .eq('caregiver_user_id', session.user.id)
    .eq('status', 'completed')
    .gte('completed_at', from)
    .limit(1000);
  if (error) return { error: error.message };
  return { periods: summarise((data ?? []) as CompletedVisit[], now) };
}
