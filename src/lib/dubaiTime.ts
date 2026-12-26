/**
 * The clinic's clock. Every visit and slot is in the UAE (UTC+4, no daylight
 * saving), so a 09:00 visit is always SHOWN as 09:00, whatever time zone the
 * phone is set to (a phone left on another country's time read "10:00" for a
 * 09:00 visit, 26 Dec). Worked out by hand rather than with Intl time zones
 * so it is the same on every phone and engine. Same rule as the patient
 * app's src/lib/time.ts and the console's lib/dubai.ts.
 */
const OFFSET_MS = 4 * 3600_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The moment, moved so its UTC fields read as Dubai's wall clock. */
function onDubaiClock(at: string | number | Date): Date {
  return new Date(new Date(at).getTime() + OFFSET_MS);
}

/** "2026-12-29": Dubai's calendar day of a moment. */
export function dubaiDayKey(at: string | number | Date): string {
  return onDubaiClock(at).toISOString().slice(0, 10);
}

export function isDubaiToday(at: string | number | Date, now: number = Date.now()): boolean {
  return dubaiDayKey(at) === dubaiDayKey(now);
}

/** "09:00" (24-hour, as the app has always shown). */
export function dubaiTime(at: string | number | Date): string {
  const d = onDubaiClock(at);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** "29 Dec", "Tue 29 Dec" with weekday, "29 Dec 2026" with year. */
export function dubaiDate(at: string | number | Date, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const d = onDubaiClock(at);
  if (Number.isNaN(d.getTime())) return '';
  const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${opts.year ? ` ${d.getUTCFullYear()}` : ''}`;
  return opts.weekday ? `${WEEKDAYS[d.getUTCDay()]} ${day}` : day;
}

/** "29 Dec, 09:00" (same shape as before, now always Dubai time). */
export function dubaiDateTime(at: string | number | Date, opts: { weekday?: boolean; year?: boolean } = {}): string {
  const date = dubaiDate(at, opts);
  return date ? `${date}, ${dubaiTime(at)}` : '';
}
