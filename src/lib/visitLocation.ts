/**
 * Live caregiver location for one home-care visit, through two backend
 * functions (infra migration 061) instead of Supabase Realtime, which cannot
 * finish its set-up on Azure's managed PostgreSQL:
 *
 *   report_visit_location()  — this app, every few seconds while en route
 *   get_visit_location()     — the patient app, every few seconds while tracking
 *
 * The server keeps only the latest position per visit and deletes it once the
 * visit is no longer en route. Foreground only: sharing stops while the app is
 * not on screen (background tracking is deferred).
 *
 * The timing comes from home_care_tracking_settings, which a platform admin
 * changes in the admin console; DEFAULT_TRACKING is used if it can't be read.
 */
import { supabase } from './supabase';

export type LocationPing = { lat: number; lng: number; ts: number; accuracy?: number | null };

export type TrackingSettings = {
  /** How often the caregiver app sends its position, also while standing still. */
  caregiver_send_seconds: number;
  /** How far the caregiver must move before the phone reports a new position. */
  caregiver_send_metres: number;
  /** How often the patient app asks for the position (used by the patient app). */
  patient_poll_seconds: number;
};

export const DEFAULT_TRACKING: TrackingSettings = { caregiver_send_seconds: 8, caregiver_send_metres: 25, patient_poll_seconds: 5 };

export async function fetchTrackingSettings(): Promise<TrackingSettings> {
  try {
    const { data, error } = await supabase
      .from('home_care_tracking_settings')
      .select('caregiver_send_seconds, caregiver_send_metres, patient_poll_seconds')
      .maybeSingle();
    if (error || !data) return DEFAULT_TRACKING;
    return { ...DEFAULT_TRACKING, ...(data as TrackingSettings) };
  } catch {
    return DEFAULT_TRACKING;
  }
}

/**
 * Sends one position. `accepted: false` with reason "not_en_route" means the
 * visit moved on (stop sending); "too_soon" means it arrived within 2 s of the
 * previous one and was skipped, which is harmless. A network or server error
 * comes back as `error` — the caller shows that the location isn't reaching the
 * patient, and simply tries again on the next tick.
 */
export async function reportVisitLocation(
  visitId: string,
  ping: LocationPing,
): Promise<{ accepted: boolean; reason?: string; error?: string }> {
  try {
    const { data, error } = await supabase.rpc('report_visit_location', {
      p_visit_id: visitId,
      p_lat: ping.lat,
      p_lng: ping.lng,
      p_accuracy_m: ping.accuracy ?? null,
      p_recorded_at: new Date(ping.ts).toISOString(),
    });
    if (error) return { accepted: false, error: error.message };
    const result = (data ?? {}) as { accepted?: boolean; reason?: string };
    return { accepted: !!result.accepted, reason: result.reason };
  } catch (e) {
    return { accepted: false, error: e instanceof Error ? e.message : String(e) };
  }
}
