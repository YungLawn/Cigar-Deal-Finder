import type { DatabaseSync } from "node:sqlite";
import { getState, setState } from "../db";
import type { SendFn } from "../alerts/email";
import { APP_NAME } from "../lib/brand";
import { alertRecipients, parseEmailList } from "../lib/config";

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
  const { sent } = await emailAdmins(db, send, `${APP_NAME}: inbox not checked for a day`, inboxAlertText(h, opts.lastError ?? null));
  if (sent > 0) setState(db, "health_alert_at", now.toISOString());
  return sent > 0;
}

export function inboxAlertText(h: Health, lastError: string | null): string {
  return [
    `${APP_NAME} hasn't been able to read its inbox for ${h.lastOk ? `${h.hoursSince} hours (last success ${h.lastOk})` : "a day"}.`,
    "",
    lastError ? `Last error: ${lastError}` : "",
    "Common causes: the Gmail app password was revoked or changed, or the server's network is down.",
    "Run `npm run mail:check` to test the login.",
  ].filter((l, i, a) => l || (i > 0 && a[i - 1])).join("\n");
}

export type RecipientSource = "app" | "settings file" | "admin accounts";

const MAX_RECIPIENTS = 10;

/**
 * Where warning emails go: the addresses an admin saved in the app (Senders page), else ALERT_TO in
 * .env.local, else every admin account's email.
 */
export function warningRecipients(db: DatabaseSync, env: Record<string, string | undefined> = process.env): { to: string[]; source: RecipientSource } {
  const saved = parseEmailList(getState(db, "alert_to") ?? "").valid;
  if (saved.length) return { to: saved, source: "app" };
  const fromEnv = alertRecipients(env);
  if (fromEnv) return { to: fromEnv, source: "settings file" };
  return { to: (db.prepare("SELECT email FROM users WHERE is_admin = 1").all() as unknown as { email: string }[]).map((a) => a.email), source: "admin accounts" };
}

/** Saves the warning addresses typed on the Senders page. Empty clears them (back to ALERT_TO or the admin accounts). */
export function setWarningRecipients(db: DatabaseSync, text: string): string[] {
  const { valid, invalid } = parseEmailList(text);
  if (invalid.length) throw new Error(`Not an email address: ${invalid.slice(0, 3).join(", ")}`);
  if (valid.length > MAX_RECIPIENTS) throw new Error(`At most ${MAX_RECIPIENTS} addresses.`);
  if (valid.length === 0) db.prepare("DELETE FROM state WHERE key = 'alert_to'").run();
  else setState(db, "alert_to", valid.join(", "));
  return valid;
}

/** The body of a test warning: says plainly that nothing is wrong, then shows the real message. */
export function testAlertText(h: Health): string {
  return [
    "This is a TEST of the alert you'd get if the inbox couldn't be read for a day. Nothing is wrong.",
    "",
    "The real message would read:",
    "",
    inboxAlertText({ ok: false, lastOk: h.lastOk, hoursSince: 25 }, "(the error would appear here)"),
  ].join("\n");
}

/**
 * Sends a warning to the warning addresses (see warningRecipients).
 * Returns how many went out and to whom; failures are skipped (the banner still shows the problem).
 */
export async function emailAdmins(
  db: DatabaseSync,
  send: SendFn,
  subject: string,
  text: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ sent: number; to: string[]; errors: string[] }> {
  const recipients = warningRecipients(db, env).to;
  const out = { sent: 0, to: [] as string[], errors: [] as string[] };
  for (const to of recipients) {
    try {
      await send({ to, subject, text });
      out.sent++;
      out.to.push(to);
    } catch (e) {
      out.errors.push(`${to}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

/** Hours deals can go unread (the inbox works, but every email fails to be read) before admins are emailed. */
export const MODEL_HALT_HOURS = 6;

/**
 * The inbox can be read while the deals in it can't: an Anthropic key that was revoked, credit that ran
 * out, or the service being down. Inbox checks still succeed then, so the inbox alert never fires; the
 * Senders page shows it, but nobody may be looking. This emails the admins once the problem has lasted
 * MODEL_HALT_HOURS, then once a day while it lasts. `model_halt_since` is set by the inbox check.
 */
export async function alertIfModelHalted(db: DatabaseSync, send: SendFn | null, opts: { now?: Date } = {}): Promise<boolean> {
  const now = opts.now ?? new Date();
  const since = getState(db, "model_halt_since");
  if (!since) {
    db.prepare("DELETE FROM state WHERE key = 'model_alert_at'").run();
    return false;
  }
  if (!send || now.getTime() - Date.parse(since) < MODEL_HALT_HOURS * HOUR) return false;
  const last = getState(db, "model_alert_at");
  if (last && now.getTime() - Date.parse(last) < 24 * HOUR) return false;
  const reason = (getState(db, "model_halt") ?? "").split("|").slice(1).join("|");
  const hours = Math.floor((now.getTime() - Date.parse(since)) / HOUR);
  const text = [
    `${APP_NAME} has been receiving emails but hasn't been able to read the deals in them for ${hours} hours (since ${since}).`,
    "",
    reason ? `Reason: ${reason}` : "",
    "Common causes: the Anthropic API key was revoked, or the account ran out of credit. Waiting emails are read automatically once it works again.",
  ].filter((l, i, a) => l || (i > 0 && a[i - 1])).join("\n");
  const { sent } = await emailAdmins(db, send, `${APP_NAME}: deals not being read`, text);
  if (sent > 0) setState(db, "model_alert_at", now.toISOString());
  return sent > 0;
}
