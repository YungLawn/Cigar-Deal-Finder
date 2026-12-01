import crypto from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { MailConfig } from "../lib/config";
import { domainOf } from "./senders";
import type { MailSource, RawMail } from "./types";

const MAX_MESSAGE_BYTES = 5_000_000;

/**
 * Reads the promo inbox over IMAP. It opens INBOX read-only, so it never marks mail as
 * read, moves it, or deletes it.
 */
export function createImapSource(cfg: MailConfig): MailSource {
  return {
    async fetchSince(lastUid: number) {
      const client = new ImapFlow({
        host: cfg.host,
        port: cfg.port,
        secure: true,
        auth: { user: cfg.user, pass: cfg.pass },
        logger: false,
      });
      await client.connect();
      try {
        const lock = await client.getMailboxLock("INBOX", { readOnly: true });
        try {
          if (!client.mailbox) throw new Error("INBOX could not be opened.");
          const uidValidity = String(client.mailbox.uidValidity);
          const mails: RawMail[] = [];

          // "N:*" always returns the newest message even when it is older than N, hence the uid check.
          for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
            if (msg.uid <= lastUid || !msg.source || msg.source.length > MAX_MESSAGE_BYTES) continue;
            const parsed = await simpleParser(msg.source);
            const fromAddr = parsed.from?.value[0]?.address?.toLowerCase() ?? "";
            if (!fromAddr) continue;
            const date = parsed.date ?? new Date();
            const subject = parsed.subject ?? "(no subject)";
            mails.push({
              uid: msg.uid,
              messageId:
                parsed.messageId ??
                `synthetic:${crypto.createHash("sha1").update(`${fromAddr}|${subject}|${date.toISOString()}`).digest("hex")}`,
              fromAddr,
              fromDomain: domainOf(fromAddr),
              subject,
              date,
              authResults: parsed.headerLines.filter((h) => h.key === "authentication-results").map((h) => h.line),
              html: typeof parsed.html === "string" ? parsed.html : null,
              text: parsed.text ?? null,
            });
          }
          return { uidValidity, mails };
        } finally {
          lock.release();
        }
      } finally {
        await client.logout().catch(() => undefined);
      }
    },
  };
}
