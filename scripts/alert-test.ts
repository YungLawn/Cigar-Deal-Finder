import { getDb, getState } from "../src/db";
import { createSmtpSender } from "../src/alerts/email";
import { emailAdmins, inboxAlertText, inboxHealth } from "../src/ops/health";
import { APP_NAME } from "../src/lib/brand";

/**
 * Sends a test copy of the "inbox not checked for a day" alert through the same mail login and to the
 * same addresses the real alert uses (ALERT_TO, or every admin account), and reports what it found.
 * Changes nothing in the database.
 */
async function main() {
  const db = getDb();
  const h = inboxHealth(db);
  console.log(`Inbox: last successful check ${h.lastOk ?? "never"}${h.ok ? " (healthy)" : " (STALE: the real alert is due)"}.`);
  const halt = getState(db, "model_halt");
  console.log(halt ? `Reading deals: stopped since ${getState(db, "model_halt_since") ?? "?"} (${halt.split("|").slice(1).join("|")}).` : "Reading deals: working.");

  const send = createSmtpSender();
  if (!send) throw new Error("Alert emails are off: MAIL_USER and MAIL_APP_PASSWORD must be set in .env.local, and ALERT_EMAILS must not be 'off'.");
  const text = [
    "This is a TEST of the alert you'd get if the inbox couldn't be read for a day. Nothing is wrong.",
    "",
    "The real message would read:",
    "",
    inboxAlertText({ ok: false, lastOk: h.lastOk, hoursSince: 25 }, "(the error would appear here)"),
  ].join("\n");
  const r = await emailAdmins(db, send, `[Test] ${APP_NAME}: inbox not checked for a day`, text);
  if (r.sent === 0 && r.errors.length === 0) throw new Error("Nobody to email: set ALERT_TO in .env.local, or add an admin account.");
  for (const to of r.to) console.log(`Sent to ${to}`);
  for (const e of r.errors) console.error(`FAILED ${e}`);
  if (r.errors.length) process.exit(1);
  console.log("Check that inbox (and its spam folder) for the test message.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
