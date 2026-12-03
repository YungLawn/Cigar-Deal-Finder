import type { DatabaseSync } from "node:sqlite";
import { coreTokens } from "../lib/text";
import { cleanUrl } from "../lib/publicLink";
import { localDate } from "../lib/dates";
import { tx } from "../db";

/** Days a deal can go unadvertised and still be the same run when it shows up again on its page. */
const MAX_GAP_DAYS = 4;
const DAY = 86_400_000;

interface Row {
  id: number;
  retailer: string;
  title: string;
  first_seen_at: string;
  last_seen_at: string;
  mail_count: number;
  expires_at: string | null;
  end_set_at: string | null;
  ended_on: string | null;
  link_final_url: string;
}

/** The shop page a deal's link was found to open, without query or fragment; null for a home page. */
function pageOf(r: Row): string | null {
  const clean = cleanUrl(r.link_final_url);
  if (!clean) return null;
  try {
    const u = new URL(clean);
    const path = u.pathname.replace(/\/+/g, "/").replace(/\/$/, "");
    return path ? `${r.retailer.toLowerCase()}|${u.hostname.replace(/^www\./, "")}${path.toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/** Most of the shorter title's distinctive words appear in the longer one. */
function similarTitles(a: string, b: string): boolean {
  const x = coreTokens(a);
  const y = coreTokens(b);
  const shared = [...x].filter((t) => y.has(t)).length;
  return shared >= 2 && shared / Math.min(x.size, y.size) >= 0.6;
}

/**
 * Two deals from one retailer whose links open the same shop page, with similar titles, are one deal
 * advertised twice (a later email re-headlines it, or words it differently, so it was saved as a new
 * row). They are merged into the newer row, which carries the current price, title and link, while
 * the run is counted from the first email, so end-date learning sees its real length. A page that comes
 * back after the earlier run ended (stated end passed, marked ended, or unadvertised for more than
 * MAX_GAP_DAYS) is a new run and is left alone, as are home pages. Returns how many rows were merged away.
 */
export function mergeSamePageDeals(db: DatabaseSync, now: Date = new Date()): number {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const rows = db
    .prepare(
      `SELECT id, retailer, title, first_seen_at, last_seen_at, mail_count, expires_at, end_set_at, ended_on, link_final_url FROM deals
       WHERE hidden = 0 AND link_final_url IS NOT NULL AND link_url = url AND last_seen_at >= ?
       ORDER BY first_seen_at, id`,
    )
    .all(since) as unknown as Row[];
  const byPage = new Map<string, Row[]>();
  for (const r of rows) {
    const p = pageOf(r);
    if (p) byPage.set(p, [...(byPage.get(p) ?? []), r]);
  }

  const update = db.prepare(
    `UPDATE deals SET first_seen_at = ?, last_seen_at = MAX(last_seen_at, ?), mail_count = mail_count + ?,
       expires_at = ?, end_set_at = ?, ends_text = COALESCE(ends_text, (SELECT ends_text FROM deals WHERE id = ?))
     WHERE id = ?`,
  );
  const moveAlerts = db.prepare("UPDATE OR IGNORE alerts SET deal_id = ? WHERE deal_id = ?");
  const moveFlags = db.prepare("UPDATE deal_flags SET deal_id = ? WHERE deal_id = ?");
  const drop = db.prepare("DELETE FROM deals WHERE id = ?");

  let merged = 0;
  for (const group of byPage.values()) {
    if (group.length < 2) continue;
    const alive = [...group];
    for (let i = 1; i < alive.length; i++) {
      const b = alive[i];
      const j = alive.slice(0, i).findIndex((a) => {
        if (!similarTitles(a.title, b.title) || a.ended_on) return false;
        if (a.expires_at && a.expires_at < localDate(new Date(b.first_seen_at))) return false;
        return Date.parse(b.first_seen_at) - Date.parse(a.last_seen_at) <= MAX_GAP_DAYS * DAY;
      });
      if (j < 0) continue;
      const a = alive[j];
      // An end date an admin set wins; otherwise the newer email's stated date, else the older one's.
      const [expires, setAt] = b.end_set_at ? [b.expires_at, b.end_set_at] : a.end_set_at ? [a.expires_at, a.end_set_at] : [b.expires_at ?? a.expires_at, null];
      tx(db, () => {
        update.run(a.first_seen_at < b.first_seen_at ? a.first_seen_at : b.first_seen_at, a.last_seen_at, a.mail_count, expires, setAt, a.id, b.id);
        moveAlerts.run(b.id, a.id);
        moveFlags.run(b.id, a.id);
        drop.run(a.id);
      });
      b.first_seen_at = a.first_seen_at < b.first_seen_at ? a.first_seen_at : b.first_seen_at;
      b.mail_count += a.mail_count;
      if (a.last_seen_at > b.last_seen_at) b.last_seen_at = a.last_seen_at;
      b.expires_at = expires;
      b.end_set_at = setAt;
      alive.splice(j, 1);
      i--;
      merged++;
    }
  }
  return merged;
}
