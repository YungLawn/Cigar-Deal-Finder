import type { DatabaseSync } from "node:sqlite";
import type { ToolInputFn } from "../extract/claude";
import { extractDeals, hasOffer } from "../extract";
import { classifyFailure, accountProblem, MAX_ATTEMPTS_BY_KIND } from "../extract/errors";
import { recordSaved, tokensToday } from "./usage";
import { isPersonalizedImage } from "../mail/clean";
import { upsertDeals } from "../deals/store";
import { guessRetailerName, resolveSender } from "../mail/senders";
import { tx } from "../db";

/** Cost guard: at most this many model calls per poll; the rest wait for the next poll. */
export const DEFAULT_MAX_MODEL_CALLS = 25;

/**
 * When the retailer sent the email. Deals are dated by this, so an email read hours later (a busy
 * check, a token budget, the server being off) still counts from the day the sale was advertised.
 * A missing or future date falls back to now.
 */
export function sentAt(m: { received_at: string }, now: Date): Date {
  const t = Date.parse(m.received_at);
  return Number.isFinite(t) && t <= now.getTime() ? new Date(t) : now;
}
const DAY = 86_400_000;
export const BODY_RETENTION_DAYS = 90;
/** A banner image read this recently is not sent to the model again. */
export const IMAGE_MEMORY_DAYS = 14;

interface MessageRow {
  id: number;
  sender_domain: string;
  subject: string;
  received_at: string;
  auth_ok: number;
  attempts: number;
  text_body: string | null;
  links_json: string | null;
  images_json: string | null;
  content_hash: string | null;
}

export interface ProcessSummary {
  extracted: number;
  skipped: number;
  quarantined: number;
  waitingForApproval: number;
  /** Model calls avoided because the email or its banners had already been read. */
  saved: number;
  /** Approved mail left for the next poll because the per-poll model-call limit was reached. */
  deferred: number;
  /** Model calls attempted this run. */
  modelCalls: number;
  /** Set when the run stopped early and why (a bad key or empty account, or the service being down). */
  halted?: string;
  /** True when emails were left for tomorrow because the daily token budget was used up. */
  budgetReached?: boolean;
  failed: number;
  retrying: number;
  newDealIds: number[];
}

/**
 * Handles every message in status 'new'. Unknown senders stay 'new' until an admin
 * decides; blocked or unauthenticated mail is quarantined and its body dropped.
 * A failed model call is handled by what went wrong (see classifyFailure): temporary trouble is
 * retried on later polls, a permanent failure isn't retried, and a problem with the account or key
 * stops the run and leaves the email alone.
 */
export async function processNewMessages(
  db: DatabaseSync,
  callModel: ToolInputFn,
  now: Date,
  maxModelCalls: number = DEFAULT_MAX_MODEL_CALLS,
  /** Stop reading new emails once today's model use (input + output tokens) reaches this; the rest wait. */
  dailyTokenBudget: number | null = null,
): Promise<ProcessSummary> {
  let calls = 0;
  const counted: ToolInputFn = (system, user, images) => {
    calls++;
    return callModel(system, user, images);
  };
  const s: ProcessSummary = { extracted: 0, skipped: 0, quarantined: 0, waitingForApproval: 0, saved: 0, deferred: 0, modelCalls: 0, failed: 0, retrying: 0, newDealIds: [] };
  const rows = db.prepare("SELECT id, sender_domain, subject, received_at, auth_ok, attempts, text_body, links_json, images_json, content_hash FROM messages WHERE status = 'new' ORDER BY id").all() as unknown as MessageRow[];
  const done = db.prepare("UPDATE messages SET status = ?, detail = ?, processed_at = ?, text_body = ?, links_json = ? WHERE id = ?");
  const twinOf = db.prepare("SELECT id FROM messages WHERE content_hash = ? AND id != ? AND status = 'extracted' ORDER BY id LIMIT 1");
  const touchFromMessage = db.prepare("UPDATE deals SET last_seen_at = MAX(last_seen_at, ?), mail_count = mail_count + 1 WHERE message_id = ?");
  const touchFromImage = db.prepare("UPDATE deals SET last_seen_at = MAX(last_seen_at, ?), mail_count = mail_count + 1 WHERE image_url = ?");
  const imageKnown = db.prepare("SELECT 1 FROM image_reads WHERE url = ? AND last_seen_at >= ?");
  const rememberImage = db.prepare(
    `INSERT INTO image_reads (url, first_read_at, last_seen_at) VALUES (?, ?, ?)
     ON CONFLICT(url) DO UPDATE SET last_seen_at = excluded.last_seen_at, first_read_at = CASE WHEN image_reads.last_seen_at >= ? THEN image_reads.first_read_at ELSE excluded.first_read_at END`,
  );
  const memoryCutoff = new Date(now.getTime() - IMAGE_MEMORY_DAYS * DAY).toISOString();

  let transientStreak = 0;
  for (const m of rows) {
    const verdict = resolveSender(db, m.sender_domain, now);
    if (verdict.status === "pending") {
      s.waitingForApproval++;
      continue;
    }
    if (verdict.status === "blocked" || !m.auth_ok) {
      done.run("quarantined", verdict.status === "blocked" ? "sender is blocked" : "sender authentication failed", now.toISOString(), null, null, m.id);
      s.quarantined++;
      continue;
    }

    // The very same email again (a resend): its deals are still current, and nothing needs reading.
    const twin = m.content_hash ? (twinOf.get(m.content_hash, m.id) as { id: number } | undefined) : undefined;
    if (twin) {
      tx(db, () => {
        touchFromMessage.run(sentAt(m, now).toISOString(), twin.id);
        done.run("skipped", `same email as #${twin.id}; not read again`, now.toISOString(), m.text_body, m.links_json, m.id);
      });
      s.skipped++;
      s.saved++;
      continue;
    }

    // Banners already read from an earlier email are not paid for again; their deals are just refreshed.
    const allImages = m.images_json ? (JSON.parse(m.images_json) as string[]) : [];
    const known = allImages.filter((url) => imageKnown.get(url, memoryCutoff));
    const fresh = allImages.map((url, i) => ({ n: i + 1, url })).filter((i) => !known.includes(i.url) && !isPersonalizedImage(i.url)); // personalized pictures are never read
    const text = m.text_body ?? "";
    if (allImages.length > 0 && fresh.length === 0 && !hasOffer(text)) {
      tx(db, () => {
        for (const url of known) (touchFromImage.run(sentAt(m, now).toISOString(), url), rememberImage.run(url, now.toISOString(), now.toISOString(), memoryCutoff));
        done.run("skipped", "banner images already read in an earlier email", now.toISOString(), m.text_body, m.links_json, m.id);
      });
      s.skipped++;
      s.saved++;
      continue;
    }

    if (calls >= maxModelCalls) {
      s.deferred++;
      continue;
    }
    if (dailyTokenBudget !== null && tokensToday(db, now) >= dailyTokenBudget) {
      s.deferred++;
      s.budgetReached = true;
      continue;
    }
    const retailer = verdict.retailer ?? guessRetailerName(m.sender_domain);
    try {
      const result = await extractDeals(counted, {
        retailer,
        subject: m.subject,
        date: new Date(m.received_at),
        text,
        links: m.links_json ? (JSON.parse(m.links_json) as string[]) : [],
        images: fresh,
      });
      tx(db, () => {
        for (const url of known) touchFromImage.run(sentAt(m, now).toISOString(), url);
        if (!result.skipped) for (const i of fresh) rememberImage.run(i.url, now.toISOString(), now.toISOString(), memoryCutoff);
        const up = upsertDeals(db, m.id, retailer, result.deals, sentAt(m, now));
        s.newDealIds.push(...up.newIds);
        const detail = result.skipped ?? (result.deals.length === 0 ? "no deals found" : [`${result.deals.length} deals`, ...result.problems].join("; "));
        const status = result.deals.length > 0 ? "extracted" : "skipped";
        done.run(status, detail.slice(0, 500), now.toISOString(), m.text_body, m.links_json, m.id);
        status === "extracted" ? s.extracted++ : s.skipped++;
      });
      transientStreak = 0;
    } catch (err) {
      const kind = classifyFailure(err);
      if (kind === "account") {
        // Not this email's fault: leave it as it was (no attempt used) and stop spending on calls that will all fail.
        s.halted = accountProblem(err);
        break;
      }
      const attempts = m.attempts + 1;
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      if (attempts >= MAX_ATTEMPTS_BY_KIND[kind]) {
        db.prepare("UPDATE messages SET status = 'failed', detail = ?, attempts = ?, processed_at = ? WHERE id = ?").run(msg, attempts, now.toISOString(), m.id);
        s.failed++;
      } else {
        db.prepare("UPDATE messages SET detail = ?, attempts = ? WHERE id = ?").run(msg, attempts, m.id);
        s.retrying++;
      }
      // Two temporary failures in a row means the service is struggling; stop instead of hammering it.
      transientStreak = kind === "transient" ? transientStreak + 1 : 0;
      if (transientStreak >= 2) {
        s.halted = "Anthropic is temporarily unavailable; the rest will be tried at the next check.";
        break;
      }
    }
  }
  s.modelCalls = calls;
  recordSaved(db, s.saved, now);
  return s;
}

/** Message bodies are only needed for extraction; drop them once they're old. */
export function purgeOldBodies(db: DatabaseSync, now: Date): void {
  // Remembered banner images only matter inside the memory window; older ones would just be re-read.
  db.prepare("DELETE FROM image_reads WHERE last_seen_at < ?").run(new Date(now.getTime() - IMAGE_MEMORY_DAYS * 2 * DAY).toISOString());
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now.toISOString());
  db.prepare("UPDATE messages SET text_body = NULL, links_json = NULL, images_json = NULL WHERE processed_at IS NOT NULL AND processed_at < ?").run(
    new Date(now.getTime() - BODY_RETENTION_DAYS * DAY).toISOString(),
  );
}

/** Queue every skipped message again (e.g. after the extractor learned to read images). */
export function rereadSkipped(db: DatabaseSync): number {
  const r = db.prepare("UPDATE messages SET status = 'new', attempts = 0, detail = NULL, processed_at = NULL, content_hash = NULL WHERE status = 'skipped'").run();
  db.exec("DELETE FROM image_reads"); // forget which banners were read, so they are read again
  // Start the next fetch from the beginning so older messages get their image list filled in.
  db.prepare("INSERT INTO state (key, value) VALUES ('imap_last_uid', '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
  return Number(r.changes);
}

/** Put a failed message back in the queue (admin retry button). */
export function retryMessage(db: DatabaseSync, id: number): void {
  db.prepare("UPDATE messages SET status = 'new', attempts = 0, detail = NULL, processed_at = NULL WHERE id = ? AND status =  'failed'").run(id);
}
