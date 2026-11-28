/** Money and date helpers. Money is integer kobo; the owner lives in Africa/Lagos (WAT, UTC+1, no DST). */

export const TZ = "Africa/Lagos";

export function naira(kobo: number | null | undefined): string {
  if (kobo === null || kobo === undefined) return "—";
  const major = kobo / 100;
  const digits = Number.isInteger(major) ? 0 : 2;
  return "₦" + major.toLocaleString("en-NG", { minimumFractionDigits: digits, maximumFractionDigits: 2 });
}

export function toKobo(major: number): number {
  return Math.round(major * 100);
}

/** Today's date (YYYY-MM-DD) in Lagos. */
export function todayWAT(now: Date = new Date()): string {
  return isoDateWAT(now);
}

export function isoDateWAT(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function monthKeyWAT(d: Date = new Date()): string {
  return isoDateWAT(d).slice(0, 7);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso + "T12:00:00Z") - Date.parse(fromIso + "T12:00:00Z")) / 86_400_000);
}

/** "Fri 4 Dec" */
export function shortDate(isoDate: string | null | undefined): string {
  if (!isoDate) return "—";
  const d = new Date(isoDate.slice(0, 10) + "T12:00:00Z");
  const wd = d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  const day = d.getUTCDate();
  const mon = d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  return `${wd} ${day} ${mon}`;
}

/** End of a date in Lagos (23:59:59.999 WAT) as a Date. */
export function endOfDayWAT(isoDate: string): Date {
  return new Date(isoDate + "T23:59:59.999+01:00");
}

/** Start of the current Lagos calendar month as a Date. */
export function startOfMonthWAT(now: Date = new Date()): Date {
  return new Date(monthKeyWAT(now) + "-01T00:00:00+01:00");
}

export function timeWAT(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString("en-GB", {
    timeZone: TZ,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function ageSeconds(d: Date | string | null | undefined, now = Date.now()): number | null {
  if (!d) return null;
  return Math.max(0, Math.round((now - new Date(d).getTime()) / 1000));
}

export function humanAge(seconds: number | null): string {
  if (seconds === null) return "never";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export const providerNames: Record<string, string> = {
  spotify: "Spotify",
  netflix: "Netflix",
  dstv: "DSTV/GOtv",
  data: "MTN data",
};
