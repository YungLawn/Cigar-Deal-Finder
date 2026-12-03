import type { DatabaseSync } from "node:sqlite";
import { mergeSamePageDeals } from "../deals/samePage";
import type { MailSource } from "../mail/types";
import type { ToolInputFn } from "../extract/claude";
import { CLEAN_VERSION, cleanEmail, contentHash } from "../mail/clean";
import { senderAuthenticated } from "../mail/auth";
import { getState, setState, tx } from "../db";
import { createAlerts } from "../alerts/engine";
import { sendAlertDigests, type SendFn } from "../alerts/email";
import { enrichFromReference, type EnrichSummary, type LookupFn } from "../reference/enrich";
import { checkLinks, type FetchFn, type LinkSummary } from "../links/check";
import { processNewMessages, purgeOldBodies, type ProcessSummary } from "./process";

const LOCK_KEY = "poll_lock";
const LOCK_TTL_MS = 10 * 60_000;

export interface PollDeps {
  db: DatabaseSync;
  source: MailSource;
  callModel: ToolInputFn;
  send?: SendFn | null;
  inboxAddress?: string;
  baseUrl?: string;
  /** Looks up wrappers for new individual cigars; omit to skip lookups (known answers are still applied). */
  lookup?: LookupFn | null;
  maxLookups?: number;
  /** Cost guard, see DEFAULT_MAX_MODEL_CALLS. */
  maxModelCalls?: number;
  /** Most model tokens (input + output) to use per day; omit for no limit. */
  dailyTokenBudget?: number | null;
  /** Opens each new deal link to confirm it goes where the deal says; omit or null to skip. */
  linkCheck?: { fetchFn?: FetchFn; max?: number; hostDelayMs?: number; sleep?: (ms: number) => Promise<void> } | null;
  now?: Date;
}

export type PollResult =
  | { busy: true }
  | { busy: false; fetched: number; added: number; process: ProcessSummary; alerts: number; enrich: EnrichSummary; links: LinkSummary; emails: { sent: number; failed: number }; merged?: number };

function acquireLock(db: DatabaseSync, now: Date): boolean {
  return tx(db, () => {
    const held = getState(db, LOCK_KEY);
    if (held && now.getTime() - Number(held) < LOCK_TTL_MS) return false;
    setState(db, LOCK_KEY, String(now.getTime()));
    return true;
  });
}

/**
 * One full cycle: fetch new mail, store it, extract deals, raise alerts, send digests.
 * A lock keeps the CLI and the in-app timer from running at the same time.
 */
export async function runPoll(deps: PollDeps): Promise<PollResult> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  if (!acquireLock(db, now)) return { busy: true };
  try {
    const storedValidity = getState(db, "imap_uidvalidity");
    // After an upgrade that changes how emails are read, start from the first message once so stored
    // mail is cleaned again and any deals the old version missed are found.
    const reclean = getState(db, "clean_version") !== String(CLEAN_VERSION);
    const storedUid = reclean ? 0 : Number(getState(db, "imap_last_uid") ?? 0);

    let fetched = await deps.source.fetchSince(storedUid);
    // The mailbox was rebuilt on the server: UIDs restarted, so start over. Message-Ids dedupe.
    if (storedValidity && storedValidity !== fetched.uidValidity && storedUid > 0) fetched = await deps.source.fetchSince(0);

    const insert = db.prepare(
      `INSERT OR IGNORE INTO messages (message_id, uid, sender_domain, from_addr, subject, received_at, auth_ok, status, text_body, links_json, images_json, content_hash, clean_version)
       VALUES (?,?,?,?,?,?,?, 'new', ?, ?, ?, ?, ?)`,
    );
    // Mail stored by an older cleaner is cleaned again and queued for another read (never quarantined mail).
    const refresh = db.prepare(
      `UPDATE messages SET text_body = ?, links_json = ?, images_json = ?, content_hash = ?, clean_version = ?,
         status = 'new', attempts = 0, detail = NULL, processed_at = NULL
       WHERE message_id = ? AND clean_version < ? AND status != 'quarantined'`,
    );
    let added = 0;
    let maxUid = fetched.uidValidity === storedValidity || reclean ? storedUid : 0;
    tx(db, () => {
      for (const m of fetched.mails) {
        const cleaned = cleanEmail(m.html, m.text);
        const hash = contentHash(m.fromDomain, m.subject, cleaned);
        const r = insert.run(
          m.messageId, m.uid, m.fromDomain, m.fromAddr.slice(0, 200), m.subject.slice(0, 500), m.date.toISOString(),
          senderAuthenticated(m.authResults, m.fromDomain) ? 1 : 0, cleaned.text, JSON.stringify(cleaned.links), JSON.stringify(cleaned.images), hash, CLEAN_VERSION,
        );
        added += Number(r.changes);
        if (r.changes === 0) refresh.run(cleaned.text, JSON.stringify(cleaned.links), JSON.stringify(cleaned.images), hash, CLEAN_VERSION, m.messageId, CLEAN_VERSION);
        maxUid = Math.max(maxUid, m.uid);
      }
      setState(db, "clean_version", String(CLEAN_VERSION));
      setState(db, "imap_uidvalidity", fetched.uidValidity);
      setState(db, "imap_last_uid", String(maxUid));
    });

    const process = await processNewMessages(db, deps.callModel, now, deps.maxModelCalls, deps.dailyTokenBudget ?? null);
    // A stopped run is shown on the Senders page until a later run reads mail successfully.
    if (process.halted) {
      setState(db, "model_halt", `${now.toISOString()}|${process.halted}`);
      // When the trouble started, for the "deals not being read" email.
      if (!getState(db, "model_halt_since")) setState(db, "model_halt_since", now.toISOString());
    } else if (process.modelCalls > 0) db.prepare("DELETE FROM state WHERE key IN ('model_halt', 'model_halt_since')").run();
    // Wrappers first, so alerts can match on them.
    const enrich = await enrichFromReference(db, deps.lookup ?? null, now, deps.maxLookups);
    if (enrich.error) setState(db, "enrich_error", `${now.toISOString()} ${enrich.error}`);
    else if (enrich.looked > 0) db.prepare("DELETE FROM state WHERE key = 'enrich_error'").run();
    let links: LinkSummary = { checked: 0, byStatus: {} };
    if (deps.linkCheck) {
      try {
        links = await checkLinks(db, { ...deps.linkCheck, now });
      } catch (e) {
        setState(db, "link_check_error", `${now.toISOString()} ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // Once links are checked, a deal re-advertised under a new title can be recognised by its page.
    const merged = mergeSamePageDeals(db, now);
    const alerts = createAlerts(db, process.newDealIds.filter((id) => db.prepare("SELECT 1 FROM deals WHERE id = ?").get(id)), now);
    const emails = deps.send ? await sendAlertDigests(db, deps.send, { inboxAddress: deps.inboxAddress, baseUrl: deps.baseUrl, now }) : { sent: 0, failed: 0 };
    purgeOldBodies(db, now);
    // Lets SQLite refresh its query statistics and keeps the write-ahead log from growing.
    try {
      db.exec("PRAGMA optimize; PRAGMA wal_checkpoint(PASSIVE);");
    } catch {
      /* best effort */
    }
    setState(db, "last_poll_at", now.toISOString());
    return { busy: false, fetched: fetched.mails.length, added, process, alerts, enrich, links, emails, merged };
  } finally {
    db.prepare("DELETE FROM state WHERE key = ?").run(LOCK_KEY);
  }
}
