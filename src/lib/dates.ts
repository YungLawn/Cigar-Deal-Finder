/** Deals end on a calendar day in the retailer's (and your) timezone, not in UTC. */
const validZones = new Map<string, string>();
export function appTimeZone(env: Record<string, string | undefined> = process.env): string {
  const tz = env.APP_TIMEZONE || "America/New_York";
  let ok = validZones.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      ok = tz;
    } catch {
      ok = "UTC";
    }
    validZones.set(tz, ok);
  }
  return ok;
}

// Building an Intl.DateTimeFormat is slow (milliseconds); building one per row made a page take seconds.
const formatters = new Map<string, Intl.DateTimeFormat>();

/** "YYYY-MM-DD" for the given instant in the app's timezone. */
export function localDate(now: Date, tz: string = appTimeZone()): string {
  let f = formatters.get(tz);
  if (!f) formatters.set(tz, (f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })));
  return f.format(now);
}

/** Whole calendar days from a to b (both "YYYY-MM-DD"); positive when b is later. */
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** "Good morning" / "Good afternoon" / "Good evening" by the hour in the app's timezone. */
export function greeting(now: Date, tz: string = appTimeZone()): string {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

const stampFormatters = new Map<string, Intl.DateTimeFormat>();

/** "12/3/2026, 11:07:31 AM" in the app's timezone, so a server running in UTC still shows your local time. */
export function formatStamp(when: Date | number | string, tz: string = appTimeZone()): string {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return "unknown";
  let f = stampFormatters.get(tz);
  if (!f) {
    stampFormatters.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" })));
  }
  return f.format(d);
}
