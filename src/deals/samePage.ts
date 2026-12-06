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
  link_final_url: string | null;
  link_url: string | null;
  url: string | null;
  promo_code: string | null;
  discount_pct: number | null;
  sale_price_cents: number | null;
}

/** The shop page a deal's link was found to open, without query or fragment; null for a home page. */
function pageOf(r: Row): string | null {
  // Only a check made on the deal's current link says where it leads now.
  if (!r.link_final_url || r.link_url !== r.url) return null;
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

/** The same coupon code for the same discount or price is the same offer, however the emails word it. */
function codeOf(r: Row): string | null {
  const code = r.promo_code?.trim().toUpperCase();
  if (!code || code.length < 4) return null;
  return `${r.retailer.toLowerCase()}|${code}|${r.sale_price_cents ?? ""}|${r.discount_pct ?? ""}`;
}

/**
 * Shops that block the link checker can't be matched by page, but their emails state when a sale ends:
 * the same shop, the same stated last day and matching titles are the same sale.
 */
function endOf(r: Row): string | null {
  return r.expires_at ? `${r.retailer.toLowerCase()}|${r.expires_at}` : null;
}

/**
 * Titles of one sale: similar titles, or one title's distinctive words all within the other's when
 * both give the same discount ("Nub cigars" and "Short Smokes Nub 56% OFF"). Two different prices
 * mean two different products.
 */
function sameSaleTitles(a: Row, b: Row): boolean {
  if (a.sale_price_cents !== null && b.sale_price_cents !== null && a.sale_price_cents !== b.sale_price_cents) return false;
  if (a.discount_pct !== null && b.discount_pct !== null && a.discount_pct !== b.discount_pct) return false;
  if (similarTitles(a.title, b.title)) return true;
  if (a.discount_pct === null || a.discount_pct !== b.discount_pct) return false;
  const [x, y] = [coreTokens(a.title), coreTokens(b.title)];
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return small.size > 0 && [...small].every((t) => big.has(t));
}

/** Most of the shorter title's distinctive words appear in the longer one. */
function similarTitles(a: string, b: string): boolean {
  const x = coreTokens(a);
  const y = coreTokens(b);
  const shared = [...x].filter((t) => y.has(t)).length;
  return shared >= 2 && shared / Math.min(x.size, y.size) >= 0.6;
}

/**
 * Two deals from one retailer are one deal advertised twice when their links open the same shop page
 * and their titles are similar, or when they carry the same coupon code for the same discount or price
 * ("10% off store-wide welcome offer" and "10% off your first order", both code M2SM-...). A later
 * email re-headlined it or worded it differently, so it was saved as a new row. The two are merged into the newer row, which carries the current price, title and link, while
 * the run is counted from the first email, so end-date learning sees its real length. A page or code that comes
 * back after the earlier run ended (stated end passed, marked ended, or unadvertised for more than
 * MAX_GAP_DAYS) is a new run and is left alone, as are home pages. Returns how many rows were merged away.
 */
export function mergeSamePageDeals(db: DatabaseSync, now: Date = new Date()): number {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const rows = db
    .prepare(
      `SELECT id, retailer, title, first_seen_at, last_seen_at, mail_count, expires_at, end_set_at, ended_on, link_final_url, link_url, url,
         promo_code, discount_pct, sale_price_cents FROM deals
       WHERE hidden = 0 AND last_seen_at >= ?
       ORDER BY first_seen_at, id`,
    )
    .all(since) as unknown as Row[];

  const update = db.prepare(
    `UPDATE deals SET first_seen_at = ?, last_seen_at = MAX(last_seen_at, ?), mail_count = mail_count + ?,
       expires_at = ?, end_set_at = ?, ends_text = COALESCE(ends_text, (SELECT ends_text FROM deals WHERE id = ?))
     WHERE id = ?`,
  );
  const moveAlerts = db.prepare("UPDATE OR IGNORE alerts SET deal_id = ? WHERE deal_id = ?");
  const moveFlags = db.prepare("UPDATE deal_flags SET deal_id = ? WHERE deal_id = ?");
  const drop = db.prepare("DELETE FROM deals WHERE id = ?");

  const gone = new Set<number>();
  let merged = 0;
  /** By default the newer row is kept; a pass can pick the better row instead (the one with a price, or the more specific title). */
  type Keep = (a: Row, b: Row) => "a" | "b";
  const newer: Keep = () => "b";
  const pass = (keyOf: (r: Row) => string | null, alike: (a: Row, b: Row) => boolean, keepOf: Keep = newer) => {
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      if (gone.has(r.id)) continue;
      const k = keyOf(r);
      if (k) groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const alive = [...group];
      for (let i = 1; i < alive.length; i++) {
        const b = alive[i];
        const j = alive.slice(0, i).findIndex((a) => {
          if (!alike(a, b) || a.ended_on) return false;
          if (a.expires_at && a.expires_at < localDate(new Date(b.first_seen_at))) return false;
          return Date.parse(b.first_seen_at) - Date.parse(a.last_seen_at) <= MAX_GAP_DAYS * DAY;
        });
        if (j < 0) continue;
        const [keep, lose] = keepOf(alive[j], b) === "a" ? [alive[j], b] : [b, alive[j]];
        // An end date an admin set wins; otherwise the newer email's stated date, else the older one's.
        const [expires, setAt] = b.end_set_at ? [b.expires_at, b.end_set_at] : alive[j].end_set_at ? [alive[j].expires_at, alive[j].end_set_at] : [b.expires_at ?? alive[j].expires_at, null];
        const first = keep.first_seen_at < lose.first_seen_at ? keep.first_seen_at : lose.first_seen_at;
        tx(db, () => {
          update.run(first, lose.last_seen_at, lose.mail_count, expires, setAt, lose.id, keep.id);
          moveAlerts.run(keep.id, lose.id);
          moveFlags.run(keep.id, lose.id);
          drop.run(lose.id);
        });
        keep.first_seen_at = first;
        keep.mail_count += lose.mail_count;
        if (lose.last_seen_at > keep.last_seen_at) keep.last_seen_at = lose.last_seen_at;
        keep.expires_at = expires;
        keep.end_set_at = setAt;
        gone.add(lose.id);
        alive.splice(alive.indexOf(lose), 1);
        // Look at the kept row again: it may match another earlier row too.
        i = alive.indexOf(keep) - 1;
        merged++;
      }
    }
  };
  pass(pageOf, (a, b) => similarTitles(a.title, b.title));
  pass(codeOf, () => true);
  pass(endOf, sameSaleTitles, (a, b) => {
    // Keep the copy with a price; between two, the more specific title; otherwise the newer one.
    if ((a.sale_price_cents !== null) !== (b.sale_price_cents !== null)) return a.sale_price_cents !== null ? "a" : "b";
    return coreTokens(a.title).size > coreTokens(b.title).size ? "a" : "b";
  });
  return merged;
}
