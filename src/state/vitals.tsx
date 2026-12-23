/**
 * Structured vitals/visit-notes — spec §9 (2026-09-16 revision), a new
 * table (`public.home_care_visit_vitals`) separate from the single
 * free-text `notes` field on `home_care_visits` itself. RLS: a caregiver
 * may insert only while the visit is `in_progress` and they're the
 * assigned caregiver; caregiver and patient may both read every entry for
 * a visit they're party to. This module never tries to update or delete a
 * row — the spec describes GET/POST only, so an entry is a permanent,
 * timestamped record once saved.
 */
import { supabase } from '../lib/supabase';

export type VisitVitals = {
  id: string;
  visit_id: string;
  blood_pressure_systolic: number | null;
  blood_pressure_diastolic: number | null;
  heart_rate: number | null;
  temperature_c: number | null;
  spo2: number | null;
  respiratory_rate: number | null;
  notes: string | null;
  recorded_at: string;
  recorded_by: string;
};

/** Every vitals entry recorded for a visit, newest first — visible to both the assigned caregiver and the patient. */
export async function fetchVisitVitals(visitId: string): Promise<VisitVitals[]> {
  const { data, error } = await supabase
    .from('home_care_visit_vitals')
    .select('*')
    .eq('visit_id', visitId)
    .order('recorded_at', { ascending: false });
  if (error) {
    console.warn('[vitals] failed to load entries:', error.message);
    return [];
  }
  return (data ?? []) as VisitVitals[];
}

export type NewVisitVitals = {
  blood_pressure_systolic?: number | null;
  blood_pressure_diastolic?: number | null;
  heart_rate?: number | null;
  temperature_c?: number | null;
  spo2?: number | null;
  respiratory_rate?: number | null;
  notes?: string | null;
};

/**
 * Records one vitals entry. `recorded_by` is sent explicitly as the
 * signed-in caregiver's own id rather than left to a default, since the
 * RLS insert check (caregiver must be both the recorder and the visit's
 * assigned caregiver) reads more safely when the client states its
 * identity than when it relies on an unstated server default lining up.
 */
export async function recordVisitVitals(visitId: string, fields: NewVisitVitals): Promise<{ entry?: VisitVitals; error?: string }> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { error: 'Not signed in.' };
  const { data, error } = await supabase
    .from('home_care_visit_vitals')
    .insert({ visit_id: visitId, recorded_by: session.user.id, ...fields })
    .select('*')
    .single();
  if (error) return { error: error.message };
  return { entry: data as VisitVitals };
}

/**
 * Plausible-reading limits: wide enough for genuinely abnormal readings (a
 * patient in trouble is exactly when vitals matter), narrow enough to stop
 * typos and impossible values (SpO2 150, temperature 80) reaching the record.
 * They are not "normal" ranges. Clinical team: adjust here; nowhere else.
 * `integer` mirrors the database column (int) so a decimal is caught here
 * instead of failing at the server with an unreadable error.
 */
export const VITAL_LIMITS = {
  blood_pressure_systolic: { label: 'Systolic BP', unit: 'mmHg', min: 50, max: 260, integer: true },
  blood_pressure_diastolic: { label: 'Diastolic BP', unit: 'mmHg', min: 20, max: 160, integer: true },
  heart_rate: { label: 'Heart rate', unit: 'bpm', min: 20, max: 250, integer: true },
  temperature_c: { label: 'Temperature', unit: '°C', min: 30, max: 45, integer: false },
  spo2: { label: 'SpO2', unit: '%', min: 50, max: 100, integer: true },
  respiratory_rate: { label: 'Respiratory rate', unit: 'breaths/min', min: 4, max: 70, integer: true },
} as const;

export type VitalKey = keyof typeof VITAL_LIMITS;

/** Checks the typed text of each field. Empty fields are fine (not measured); anything typed must be a valid reading. */
export function validateVitals(input: Record<VitalKey, string>): { fields: Record<VitalKey, number | null>; problems: string[] } {
  const fields = {} as Record<VitalKey, number | null>;
  const problems: string[] = [];
  (Object.keys(VITAL_LIMITS) as VitalKey[]).forEach((key) => {
    const lim = VITAL_LIMITS[key];
    const text = (input[key] ?? '').trim().replace(',', '.');
    if (!text) {
      fields[key] = null;
      return;
    }
    const n = Number(text);
    if (!/^-?\d+(\.\d+)?$/.test(text) || !Number.isFinite(n)) {
      problems.push(`${lim.label}: "${input[key].trim()}" is not a number.`);
    } else if (lim.integer && !Number.isInteger(n)) {
      problems.push(`${lim.label}: use a whole number.`);
    } else if (n < lim.min || n > lim.max) {
      problems.push(`${lim.label}: ${n} ${lim.unit} is outside ${lim.min}–${lim.max}. Check the reading.`);
    } else {
      fields[key] = n;
      return;
    }
    fields[key] = null;
  });
  const sys = fields.blood_pressure_systolic;
  const dia = fields.blood_pressure_diastolic;
  if ((sys === null) !== (dia === null) && !problems.some((p) => p.includes('BP'))) {
    problems.push('Blood pressure: enter both systolic and diastolic.');
  } else if (sys !== null && dia !== null && sys <= dia) {
    problems.push(`Blood pressure: systolic (${sys}) must be higher than diastolic (${dia}).`);
  }
  return { fields, problems };
}
