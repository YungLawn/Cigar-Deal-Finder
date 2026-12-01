import type { DatabaseSync } from "node:sqlite";
import { getState, setState } from "../db";
import { fetchPage, type PageResult } from "./fetch";
import { judgeLink, type DealForCheck, type LinkStatus, type LinkVerdict } from "./judge";

const DAY = 86_400_000;
/** A link that couldn't be reached (timeout, server error) is tried again after this long. */
const RETRY_UNREACHABLE_MS = 6 * 3_600_000;
/** Only deals seen this recently are worth checking. */
const ACTIVE_WITHIN_DAYS = 14;
const LOCK_KEY = "link_lock";
const LOCK_TTL_MS = 5 * 60_000;
/** Different websites are checked side by side, up to this many at a time. */
const CONCURRENT_HOSTS = 4;

export type FetchFn = (url: string) => Promise<PageResult>;

export interface LinkSummary {
  checked: number;
  /** True when another check was already running, so this one did nothing. */
  busy?: boolean;
  byStatus: Partial<Record<LinkStatus, number>>;
}

export interface CheckDeps {
  fetchFn?: FetchFn;
  now?: Date;
  /** How many distinct links to open in one run. */
  max?: number;
  /** Minimum gap between two requests to the same website. */
  hostDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface Row extends DealForCheck {
  id: number;
  url: string;
}

/**
 * Opens the link of each deal that hasn't been checked yet and records whether it goes where the
 * deal says. Each distinct link is opened once, at most `max` per run, and no more than one request
 * per website every `hostDelayMs`. Results are stored on the deals.
 */
export async function checkLinks(db: DatabaseSync, deps: CheckDeps = {}): Promise<LinkSummary> {
  const now = deps.now ?? new Date();
  const { max = 12, hostDelayMs = 1500, fetchFn = (u: string) => fetchPage(u), sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = deps;

  const rows = db
    .prepare(
      `SELECT id, title, brand, line, kind, sale_price_cents, unit_price_cents, url FROM deals
       WHERE url LIKE 'http%' AND last_seen_at >= ?
         AND (link_checked_at IS NULL OR link_url IS NOT url OR (link_status = 'unreachable' AND link_checked_at < ?))
       ORDER BY first_seen_at DESC, id DESC`,
    )
    .all(new Date(now.getTime() - ACTIVE_WITHIN_DAYS * DAY).toISOString(), new Date(now.getTime() - RETRY_UNREACHABLE_MS).toISOString()) as unknown as Row[];

  const lock = getState(db, LOCK_KEY);
  if (lock && now.getTime() - Number(lock) < LOCK_TTL_MS) return { checked: 0, busy: true, byStatus: {} };
  setState(db, LOCK_KEY, String(now.getTime()));
  try {
    return await run(db, rows, { now, max, hostDelayMs, fetchFn, sleep });
  } finally {
    db.prepare("DELETE FROM state WHERE key = ?").run(LOCK_KEY);
  }
}

async function run(
  db: DatabaseSync,
  rows: Row[],
  o: { now: Date; max: number; hostDelayMs: number; fetchFn: FetchFn; sleep: (ms: number) => Promise<void> },
): Promise<LinkSummary> {
  const byUrl = new Map<string, Row[]>();
  for (const r of rows) byUrl.set(r.url, [...(byUrl.get(r.url) ?? []), r]);

  // The newest `max` links, grouped by website: a website's links go one after another, with a pause.
  const byHost = new Map<string, [string, Row[]][]>();
  for (const [url, deals] of [...byUrl].slice(0, o.max)) {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      /* an unparseable link is judged unreachable below */
    }
    byHost.set(host, [...(byHost.get(host) ?? []), [url, deals]]);
  }

  const save = db.prepare("UPDATE deals SET link_status = ?, link_checked_at = ?, link_url = ?, link_note = ?, link_title = ?, link_final_url = ? WHERE id = ?");
  const summary: LinkSummary = { checked: 0, byStatus: {} };

  const doHost = async (links: [string, Row[]][]) => {
    let first = true;
    for (const [url, deals] of links) {
      if (!first && o.hostDelayMs > 0) await o.sleep(o.hostDelayMs);
      first = false;
      let res: PageResult;
      try {
        res = await o.fetchFn(url);
      } catch (e) {
        res = { status: 0, finalUrl: url, hops: 0, contentType: "", html: "", error: e instanceof Error ? e.message : String(e) };
      }
      summary.checked++;
      for (const d of deals) {
        const v: LinkVerdict = judgeLink(d, res);
        save.run(v.status, o.now.toISOString(), url, v.note.slice(0, 400), v.pageTitle?.slice(0, 160) ?? null, v.finalUrl, d.id);
        summary.byStatus[v.status] = (summary.byStatus[v.status] ?? 0) + 1;
      }
    }
  };

  const queue = [...byHost.values()];
  await Promise.all(Array.from({ length: Math.min(CONCURRENT_HOSTS, queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await doHost(next);
  }));
  return summary;
}

/** Forgets earlier results for deals that are still current, so the next run checks them all again. */
export function resetLinkChecks(db: DatabaseSync, now: Date = new Date()): number {
  return Number(
    db
      .prepare("UPDATE deals SET link_status = NULL, link_checked_at = NULL, link_url = NULL, link_note = NULL, link_title = NULL, link_final_url = NULL WHERE url IS NOT NULL AND last_seen_at >= ?")
      .run(new Date(now.getTime() - ACTIVE_WITHIN_DAYS * DAY).toISOString()).changes,
  );
}
