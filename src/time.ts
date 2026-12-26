// Local dates and times in the installation's time zone, and the weekly posting time. It imports nothing.
export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;

const formats = new Map<string, Intl.DateTimeFormat>();
function parts(ms: number, zone: string) {
  let format = formats.get(zone);
  if (!format) { format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }); formats.set(zone, format); }
  const values: Record<string, number> = {};
  for (const part of format.formatToParts(ms)) if (part.type !== "literal") values[part.type] = Number(part.value);
  return { year: values.year!, month: values.month!, day: values.day!, hour: values.hour! % 24, minute: values.minute!, second: values.second! };
}
const pad = (value: number) => String(value).padStart(2, "0");

/** YYYY-MM-DD in the zone. */
export function localDate(ms: number, zone: string): string { const p = parts(ms, zone); return `${p.year}-${pad(p.month)}-${pad(p.day)}`; }

/** The zone's offset from UTC at an instant, in milliseconds. */
function offset(ms: number, zone: string): number {
  const p = parts(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** The instant of a local date and HH:MM. A time skipped by a clock change lands just after the gap. */
export function localInstant(date: string, time: string, zone: string): number {
  const wall = Date.parse(`${date}T${time}:00Z`);
  return wall - offset(wall - offset(wall, zone), zone);
}

export function addDays(date: string, days: number): string { const at = new Date(`${date}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + days); return at.toISOString().slice(0, 10); }
/** 0 for Sunday to 6 for Saturday. */
export const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** The first Monday after a date: the week a post on that date asks about. */
export const nextMonday = (date: string) => addDays(date, (8 - weekday(date)) % 7 || 7);
/** The Monday of a date's week. */
export const mondayOf = (date: string) => addDays(date, -((weekday(date) + 6) % 7));

export type Slot = { readonly atMs: number; readonly weekStart: string };

/** The latest posting time at or before `now`, and the week it asks about. */
export function latestSlot(postWeekday: number, postTime: string, zone: string, now: number): Slot {
  const today = localDate(now, zone);
  const date = addDays(today, -((weekday(today) - postWeekday + 7) % 7));
  const atMs = localInstant(date, postTime, zone);
  if (atMs <= now) return { atMs, weekStart: nextMonday(date) };
  const earlier = addDays(date, -7);
  return { atMs: localInstant(earlier, postTime, zone), weekStart: nextMonday(earlier) };
}

/** The next posting time after `now`. */
export function nextSlot(postWeekday: number, postTime: string, zone: string, now: number): Slot {
  const date = addDays(localDate(latestSlot(postWeekday, postTime, zone, now).atMs, zone), 7);
  return { atMs: localInstant(date, postTime, zone), weekStart: nextMonday(date) };
}

/** The reminder's time: the posting time, `days` local days after the post's date. */
export const reminderTime = (postedMs: number, postTime: string, days: number, zone: string) => localInstant(addDays(localDate(postedMs, zone), days), postTime, zone);
