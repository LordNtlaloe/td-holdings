// ─────────────────────────────────────────────────────────────────────────────
// Business-day helpers for the accounting module.
//
// A "business day" is a `yyyy-MM-dd` string in a FIXED UTC offset, so the server
// never depends on its own timezone (Vercel runs in UTC; your shops run in
// Lesotho, UTC+2 with no daylight saving). Override with
//   ACCOUNTING_UTC_OFFSET_MINUTES=120
// in `.env` if the business ever operates in another zone.
// ─────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

function offsetMinutes(): number {
  const raw = Number(process.env.ACCOUNTING_UTC_OFFSET_MINUTES ?? 120);
  return Number.isFinite(raw) ? raw : 120;
}

export function isBusinessDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** The business day a timestamp falls on. */
export function toBusinessDate(ts: number): string {
  return new Date(ts + offsetMinutes() * 60_000).toISOString().slice(0, 10);
}

export function todayBusinessDate(): string {
  return toBusinessDate(Date.now());
}

/** First millisecond of the business day. */
export function dayStartMs(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`) - offsetMinutes() * 60_000;
}

/** Last millisecond of the business day. */
export function dayEndMs(date: string): number {
  return dayStartMs(date) + DAY_MS - 1;
}

/** Noon of the business day — used for manual entries, as the Expenses page does. */
export function dayNoonMs(date: string): number {
  return dayStartMs(date) + DAY_MS / 2;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Every business day from `from` to `to`, inclusive. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
