import type { DatabaseSync } from "node:sqlite";
import nodemailer from "nodemailer";
import { formatPrice } from "../lib/format";
import { APP_NAME } from "../lib/brand";
import type { DealRow } from "../deals/store";
import { describeEnd } from "../lib/ends";
import { estimateEnd, loadEndStats, type EndStats } from "../deals/estimate";
import { appTimeZone, localDate } from "../lib/dates";

export interface Outgoing {
  to: string;
  subject: string;
  text: string;
}
export type SendFn = (m: Outgoing) => Promise<void>;

/** Sends through Gmail SMTP using the same app password as the inbox. Null if not configured. */
export function createSmtpSender(env: NodeJS.ProcessEnv = process.env): SendFn | null {
  const user = env.MAIL_USER;
  const pass = env.MAIL_APP_PASSWORD?.replace(/\s+/g, "");
  if (!user || !pass || env.ALERT_EMAILS === "off") return null;
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST ?? "smtp.gmail.com",
    port: Number(env.SMTP_PORT ?? 465),
    secure: true,
    auth: { user, pass },
  });
  return async (m) => {
    await transport.sendMail({ from: `${APP_NAME} <${user}>`, to: m.to, subject: m.subject, text: m.text });
  };
}

export function describeDeal(d: DealRow, stats?: EndStats): string {
  const bits = [`${d.title} (${d.retailer})`];
  if (d.sale_price_cents !== null) bits.push(formatPrice(d.sale_price_cents) + (d.pack_label ? ` for ${d.pack_label}` : ""));
  if (d.unit_price_cents !== null) bits.push(`${formatPrice(d.unit_price_cents)} each`);
  if (d.discount_pct !== null) bits.push(`${d.discount_pct}% off`);
  let line = bits.join(" — ");
  if (d.promo_code) line += `\n  Code: ${d.promo_code}`;
  if (d.conditions) line += `\n  ${d.conditions}`;
  const end = describeEnd(d, new Date(), undefined, undefined, stats ? estimateEnd(d, stats) : null);
  line += `\n  ${end.label}: ${end.detail}`;
  if (d.url) line += `\n  ${d.url}`;
  return line;
}

/**
 * One digest email per user covering all alerts not yet emailed. Alerts are marked
 * only after a successful send, so a failure is retried on the next poll.
 * `inboxAddress` is never emailed: our own inbox would ingest the alert as a promo.
 */
export async function sendAlertDigests(
  db: DatabaseSync,
  send: SendFn,
  opts: { inboxAddress?: string; baseUrl?: string; now: Date; digestHour?: number },
): Promise<{ sent: number; failed: number }> {
  const rows = db
    .prepare(
      `SELECT a.id AS alert_id, u.id AS user_id, u.email, u.email_mode, u.last_digest_on, w.label, d.*
       FROM alerts a JOIN watches w ON w.id = a.watch_id JOIN users u ON u.id = w.user_id JOIN deals d ON d.id = a.deal_id
       WHERE a.emailed_at IS NULL ORDER BY u.id, a.id`,
    )
    .all() as unknown as (DealRow & { alert_id: number; user_id: number; email: string; email_mode: string; last_digest_on: string | null; label: string })[];

  const stats = loadEndStats(db, opts.now);
  const byUser = new Map<number, typeof rows>();
  for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);

  const mark = db.prepare("UPDATE alerts SET emailed_at = ? WHERE id = ?");
  const today = localDate(opts.now);
  // Hour of day in the app's timezone, so "daily at 8" means 8 where the user is.
  const hourNow = Number(new Intl.DateTimeFormat("en-US", { timeZone: appTimeZone(), hour: "2-digit", hourCycle: "h23" }).format(opts.now));
  const digestHour = opts.digestHour ?? 8;
  const result = { sent: 0, failed: 0 };
  for (const items of byUser.values()) {
    const to = items[0].email;
    const mode = items[0].email_mode;
    // "off" and the inbox's own address are in-app only; marking them emailed keeps them from piling up.
    if (mode === "off" || (opts.inboxAddress && to.toLowerCase() === opts.inboxAddress.toLowerCase())) {
      for (const i of items) mark.run(opts.now.toISOString(), i.alert_id);
      continue;
    }
    if (mode === "daily" && (items[0].last_digest_on === today || hourNow < digestHour)) continue; // wait for the morning digest
    const body = items.map((i) => `[${i.label}] ${describeDeal(i, stats)}`).join("\n\n");
    const base = opts.baseUrl ? opts.baseUrl.replace(/\/$/, "") : "";
    const link = base ? `\n\nSee all alerts: ${base}/alerts\nChange how you get these emails: ${base}/account` : "";
    try {
      await send({
        to,
        subject: `${APP_NAME}: ${items.length} ${mode === "daily" ? "deal" : "new deal"}${items.length === 1 ? "" : "s"} you're watching${mode === "daily" ? " (daily digest)" : ""}`,
        text: body + link,
      });
      for (const i of items) mark.run(opts.now.toISOString(), i.alert_id);
      if (mode === "daily") db.prepare("UPDATE users SET last_digest_on = ? WHERE id = ?").run(today, items[0].user_id);
      result.sent++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
