import type { DatabaseSync } from "node:sqlite";
import { UNIT_SQL } from "./product";

/** One price we have seen for a cigar: a deal row, which keeps its price from first sighting to last. */
export interface PricePoint {
  dealId: number;
  retailer: string;
  wrapper: string | null;
  at: string;
  cents: number;
}

/** A "lowest seen" badge needs enough history to mean something. */
export const MIN_SIGHTINGS = 3;
export const MIN_SPAN_DAYS = 7;
const DAY = 86_400_000;

const historyCache = new WeakMap<DatabaseSync, { version: string; byKey: Map<string, PricePoint[]> }>();
const MAX_CACHED_KEYS = 5000;

/**
 * Every price seen for each product key (hidden deals excluded), oldest first. Answers are kept
 * until a deal is added, removed or hidden, since a page asks for the same popular cigars every time.
 */
export function loadHistory(db: DatabaseSync, keys: string[]): Map<string, PricePoint[]> {
  const out = new Map<string, PricePoint[]>();
  const v = db.prepare("SELECT COUNT(*) AS n, MAX(id) AS id, SUM(hidden) AS hid, SUM(LENGTH(COALESCE(product_key, ''))) AS k FROM deals").get() as Record<string, unknown>;
  const version = JSON.stringify(v);
  let cached = historyCache.get(db);
  if (!cached || cached.version !== version || cached.byKey.size > MAX_CACHED_KEYS) historyCache.set(db, (cached = { version, byKey: new Map() }));
  const unique: string[] = [];
  for (const k of new Set(keys)) {
    const hit = cached.byKey.get(k);
    if (hit) out.set(k, hit);
    else unique.push(k);
  }
  const fresh = new Map<string, PricePoint[]>();
  // Chunks keep each statement far below SQLite's variable limit.
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const rows = db
      .prepare(
        `SELECT id, product_key, retailer, wrapper_group, first_seen_at, ${UNIT_SQL} AS unit FROM deals
         WHERE product_key IN (${chunk.map(() => "?").join(",")}) AND hidden = 0 AND kind = 'cigar'
         ORDER BY first_seen_at, id`,
      )
      .all(...chunk) as unknown as { id: number; product_key: string; retailer: string; wrapper_group: string | null; first_seen_at: string; unit: number | null }[];
    for (const r of rows) {
      if (r.unit === null) continue;
      const list = fresh.get(r.product_key) ?? [];
      list.push({ dealId: r.id, retailer: r.retailer, wrapper: r.wrapper_group, at: r.first_seen_at, cents: r.unit });
      fresh.set(r.product_key, list);
    }
  }
  for (const k of unique) {
    const list = fresh.get(k) ?? [];
    cached.byKey.set(k, list);
    if (list.length) out.set(k, list);
  }
  return out;
}

export interface PriceContext {
  /** "lowest": cheaper than every other sighting; "ties": equal to the cheapest. Null: no claim. */
  low: "lowest" | "ties" | null;
  sightings: number;
  /** Cheapest and typical (median) price among the *other* sightings, in cents. */
  otherMin: number | null;
  typical: number | null;
  /** Prices over time for the sparkline, oldest first, at most MAX_POINTS. */
  series: number[];
  /** Cheaper than the last time this retailer's price for this cigar was seen; null when it isn't, or it's too small to matter. */
  drop: PriceDrop | null;
}

export interface PriceDrop {
  /** Whole percent below the earlier price. */
  pct: number;
  /** The earlier price per cigar, and when it was first seen. */
  fromCents: number;
  at: string;
  retailer: string;
}

/** A drop smaller than this is noise (a few cents on a box), not news. */
export const MIN_DROP_PCT = 5;

const MAX_POINTS = 24;

/**
 * History for one deal. Wrapper variants of a line are different cigars, so sightings with a
 * different known wrapper are left out, and a deal with no stated wrapper is compared only with
 * other sightings that also state none.
 */
export function priceContext(deal: { id: number; wrapper_group: string | null; unit: number | null }, points: PricePoint[]): PriceContext {
  const same = points.filter((p) => p.wrapper === deal.wrapper_group);
  const others = same.filter((p) => p.dealId !== deal.id);
  const sorted = others.map((p) => p.cents).sort((a, b) => a - b);
  const otherMin = sorted.length ? sorted[0] : null;
  const typical = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;

  let low: PriceContext["low"] = null;
  if (deal.unit !== null && otherMin !== null && others.length >= MIN_SIGHTINGS) {
    const times = same.map((p) => Date.parse(p.at));
    const span = (Math.max(...times) - Math.min(...times)) / DAY;
    if (span >= MIN_SPAN_DAYS) low = deal.unit < otherMin ? "lowest" : deal.unit === otherMin ? "ties" : null;
  }

  // Drop: this deal against the retailer's previous price for the same cigar. Needs the deal itself
  // in the history (to know its retailer and place in time); anything else makes no claim.
  let drop: PriceDrop | null = null;
  const at = same.findIndex((p) => p.dealId === deal.id);
  const now = deal.unit ?? (at >= 0 ? same[at].cents : null);
  if (at > 0 && now !== null) {
    for (let i = at - 1; i >= 0; i--) {
      if (same[i].retailer !== same[at].retailer) continue;
      const before = same[i].cents;
      const pct = Math.round(((before - now) / before) * 100);
      if (before > now && pct >= MIN_DROP_PCT) drop = { pct, fromCents: before, at: same[i].at, retailer: same[i].retailer };
      break;
    }
  }

  let series = same.map((p) => p.cents);
  if (series.length > MAX_POINTS) {
    // Keep the shape: the cheapest price in each bucket of consecutive sightings.
    const size = series.length / MAX_POINTS;
    series = Array.from({ length: MAX_POINTS }, (_, i) => Math.min(...series.slice(Math.floor(i * size), Math.floor((i + 1) * size) || undefined)));
  }
  return { low, sightings: same.length, otherMin, typical, series, drop };
}
