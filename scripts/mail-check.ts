import { ImapFlow } from "imapflow";
import { mailConfig } from "../src/lib/config";
import { senderAuthenticated } from "../src/mail/auth";
import { domainOf } from "../src/mail/senders";

/** Connects to the inbox and lists the latest messages (sender, subject, auth verdict). No bodies are read or stored. */
async function main() {
  const cfg = mailConfig();
  if (!cfg) throw new Error("Set MAIL_USER and MAIL_APP_PASSWORD in .env.local first.");
  const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false });
  await client.connect();
  console.log(`Connected as ${cfg.user}.`);
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  try {
    const total = typeof client.mailbox === "object" ? client.mailbox.exists : 0;
    console.log(`INBOX has ${total} messages.`);
    if (total === 0) return console.log("Nothing to show yet. Subscribe to retailer emails, then run this again.");
    const rows: string[] = [];
    for await (const m of client.fetch(`${Math.max(1, total - 14)}:*`, { envelope: true, headers: ["authentication-results"] })) {
      const from = m.envelope?.from?.[0]?.address ?? "?";
      const header = m.headers?.toString("utf8") ?? "";
      const authLines = header.match(/^authentication-results:.*(?:\r?\n[ \t].*)*/gim) ?? [];
      const ok = senderAuthenticated(authLines, domainOf(from));
      rows.push(`${ok ? "auth ok  " : "NO AUTH  "} ${(m.envelope?.date ? new Date(m.envelope.date).toISOString().slice(0, 10) : "?")}  ${from}  |  ${m.envelope?.subject ?? ""}`);
    }
    console.log(rows.reverse().join("\n"));
    console.log('\n"NO AUTH" mail is never used. If a real retailer shows NO AUTH, send me one such header and I will take a look.');
  } finally {
    lock.release();
    await client.logout();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
