import type { DatabaseSync } from "node:sqlite";
import type { Usage } from "../extract/claude";
import { appTimeZone, localDate } from "../lib/dates";

/** Usage is tallied by calendar day in the app's timezone (APP_TIMEZONE), so "today" matches the user's day. */
const day = (now: Date) => localDate(now, appTimeZone());

/** Adds one model call's token counts to today's total. */
export function recordUsage(db: DatabaseSync, u: Usage, now: Date = new Date()): void {
  db.prepare(
    `INSERT INTO api_usage (day, calls, input_tokens, output_tokens, images) VALUES (?, 1, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET calls = calls + 1, input_tokens = input_tokens + excluded.input_tokens,
       output_tokens = output_tokens + excluded.output_tokens, images = images + excluded.images`,
  ).run(day(now), u.input, u.output, u.images);
}

/** Counts model calls that were avoided (duplicate email, banner already read). */
export function recordSaved(db: DatabaseSync, n: number, now: Date = new Date()): void {
  if (n <= 0) return;
  db.prepare("INSERT INTO api_usage (day, saved_calls) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET saved_calls = saved_calls + excluded.saved_calls").run(day(now), n);
}

export interface UsageDay {
  day: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
  images: number;
  saved_calls: number;
}

export function recentUsage(db: DatabaseSync, days = 7): UsageDay[] {
  return db.prepare("SELECT * FROM api_usage ORDER BY day DESC LIMIT ?").all(days) as unknown as UsageDay[];
}

/** Input plus output tokens the model has used so far today. */
export function tokensToday(db: DatabaseSync, now: Date = new Date()): number {
  const r = db.prepare("SELECT input_tokens + output_tokens AS t FROM api_usage WHERE day = ?").get(day(now)) as { t: number } | undefined;
  return r?.t ?? 0;
}
