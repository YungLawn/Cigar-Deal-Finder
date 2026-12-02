import type { DatabaseSync } from "node:sqlite";
import { getState, setState } from "../db";
import type { SendFn } from "../alerts/email";
import { APP_NAME } from "../lib/brand";

export const STALE_HOURS = 24;
const HOUR = 3_600_000;

export interface Health {
  ok: boolean;
  /** When the inbox was last checked successfully, or null if never. */
  lastOk: string | null;
  hoursSince: number | null;
}

/**
 * The inbox counts as healthy when a check has succeeded in the last 24 hours. A brand-new install
 * gets the same grace period, measured from the first time we looked.
 */
export function inboxHealth(db: DatabaseSync, now: Date = new Date(), hours = STALE_HOURS): Health {
  const lastOk = getState(db, "last_poll_at");
  let ref = lastOk;
  if (!ref) {
    ref = getState(db, "health_first_seen_at");
    if (!ref) {
      ref = now.toISOString();
      setState(db, "health_first_seen_at", ref);
    }
  }
  const since = (now.getTime() - Date.parse(ref)) / HOUR;
  return { ok: since < hours, lastOk, hoursSince: lastOk ? Math.floor(since) : null };
}

/**
 * Emails the admins once when the inbox has been unreadable for a day, then again each day it stays
 * that way. Returns true when a message went out. The in-app banner covers the case where this
 * email can't be sent (it uses the same Gmail login that just failed).
 */
export async function alertIfUnhealthy(
  db: DatabaseSync,
  send: SendFn | null,
  opts: { now?: Date; lastError?: string | null } = {},
): Promise<boolean> {
  const now = opts.now ?? new Date();
  const h = inboxHealth(db, now);
  if (h.ok) {
    db.prepare("DELETE FROM state WHERE key = 'health_alert_at'").run();
    return false;
  }
  if (!send) return false;
  const last = getState(db, "health_alert_at");
  if (last && now.getTime() - Date.parse(last) < 24 * HOUR) return false;
  const admins = db.prepare("SELECT email FROM users WHERE is_admin = 1").all() as unknown as { email: string }[];
  if (admins.length === 0) return false;
  const text = [
    `${APP_NAME} hasn't been able to read its inbox for ${h.lastOk ? `${h.hoursSince} hours (last success ${h.lastOk})` : "a day"}.`,
    "",
    opts.lastError ? `Last error: ${opts.lastError}` : "",
    "Common causes: the Gmail app password was revoked or changed, the Anthropic key or credit ran out, or the server isn't running.",
    "Run `npm run mail:check` to test the login.",
  ].filter((l, i, a) => l || (i > 0 && a[i - 1])).join("\n");
  let sent = false;
  for (const a of admins) {
    try {
      await send({ to: a.email, subject: `${APP_NAME}: inbox not checked for a day`, text });
      sent = true;
    } catch {
      /* the banner still shows it */
    }
  }
  if (sent) setState(db, "health_alert_at", now.toISOString());
  return sent;
}
