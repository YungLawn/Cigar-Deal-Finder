import type { DatabaseSync } from "node:sqlite";
import { localDate } from "../lib/dates";
import { tokenize } from "../lib/text";
import { STALE_AFTER_DAYS, type DealRow } from "./store";
import { loadHistory, priceContext, type PriceContext } from "./history";
import { UNIT_SQL } from "./product";

export interface Offer {
  deal: DealRow;
  unit: number;
}

export interface ProductGroup {
  key: string;
  /** "Oliva Serie V Melanio Robusto", as the best offer's deal spells it. */
  name: string;
  wrapper: string | null;
  /** One offer per retailer (its cheapest), cheapest first. */
  offers: Offer[];
  /** How much cheaper the best offer is than the next retailer's, in cents; null with a single retailer. */
  savingsCents: number | null;
  savingsPct: number | null;
  /** Price history for the best offer. */
  context: PriceContext;
}

export interface CompareOptions {
  q?: string;
  /** Also list cigars only one retailer currently has. */
  includeSingle?: boolean;
  limit?: number;
  now?: Date;
}

export interface CompareResult {
  groups: ProductGroup[];
  /** Cigars matched across at least two retailers, and the count of single-retailer cigars left out. */
  compared: number;
  singleOnly: number;
}

/**
 * Current cigar deals grouped by product, ranked by price per cigar. Deals reported wrong, hidden,
 * or whose link was found broken are left out so they can't be shown as "best".
 */
export function compareProducts(db: DatabaseSync, opts: CompareOptions = {}): CompareResult {
  const now = opts.now ?? new Date();
  // Grouping 20,000 deals takes a few hundred milliseconds, so the answer is kept until the data changes.
  const v = db
    .prepare(
      `SELECT COUNT(*) AS n, MAX(id) AS id, MAX(last_seen_at) AS seen, SUM(hidden) AS hid, COUNT(ended_on) AS ended, TOTAL(julianday(expires_at)) AS ends,
         SUM(CASE WHEN link_status IN ('mismatch','dead') THEN 1 ELSE 0 END) AS bad,
         (SELECT COUNT(*) FROM deal_flags WHERE resolved_at IS NULL) AS flags, SUM(LENGTH(COALESCE(product_key, ''))) AS keys FROM deals`,
    )
    .get() as Record<string, unknown>;
  const cacheKey = `${localDate(now)}|${Math.floor(now.getTime() / 600_000)}|${opts.q ?? ""}|${opts.includeSingle ? 1 : 0}|${opts.limit ?? ""}`;
  const version = JSON.stringify(v);
  let perDb = cache.get(db);
  if (!perDb) cache.set(db, (perDb = new Map()));
  const hit = perDb.get(cacheKey);
  if (hit?.version === version) return hit.result;
  const result = computeCompare(db, opts, now);
  if (perDb.size >= 30) perDb.delete(perDb.keys().next().value as string);
  perDb.set(cacheKey, { version, result });
  return result;
}

const cache = new WeakMap<DatabaseSync, Map<string, { version: string; result: CompareResult }>>();

function computeCompare(db: DatabaseSync, opts: CompareOptions, now: Date): CompareResult {
  const where = [
    "kind = 'cigar'",
    "hidden = 0",
    "product_key IS NOT NULL",
    `${UNIT_SQL} IS NOT NULL`,
    "(link_status IS NULL OR link_status NOT IN ('mismatch', 'dead'))",
    "NOT EXISTS (SELECT 1 FROM deal_flags f WHERE f.deal_id = deals.id AND f.resolved_at IS NULL)",
    "ended_on IS NULL AND ((expires_at IS NOT NULL AND expires_at >= ?) OR (expires_at IS NULL AND last_seen_at >= ?))",
  ];
  const args: (string | number)[] = [localDate(now), new Date(now.getTime() - STALE_AFTER_DAYS * 86_400_000).toISOString()];
  for (const tok of tokenize((opts.q ?? "").slice(0, 100)).slice(0, 8)) {
    where.push("search_text LIKE ?");
    args.push(`% ${tok} %`);
  }
  const rows = db.prepare(`SELECT *, ${UNIT_SQL} AS unit_c FROM deals WHERE ${where.join(" AND ")}`).all(...args) as unknown as (DealRow & { unit_c: number })[];

  // Group by product, then by wrapper: a line's Maduro and Natural are different cigars. Deals that
  // state no wrapper join the others when the product has only one wrapper among current deals.
  const byKey = new Map<string, (DealRow & { unit_c: number })[]>();
  for (const d of rows) byKey.set(d.product_key as string, [...(byKey.get(d.product_key as string) ?? []), d]);

  const groups: { key: string; wrapper: string | null; deals: (DealRow & { unit_c: number })[] }[] = [];
  for (const [key, deals] of byKey) {
    const wrappers = [...new Set(deals.map((d) => d.wrapper_group).filter((w): w is string => !!w))];
    if (wrappers.length <= 1) {
      groups.push({ key, wrapper: wrappers[0] ?? null, deals });
    } else {
      for (const w of wrappers) groups.push({ key, wrapper: w, deals: deals.filter((d) => d.wrapper_group === w) });
      const unknown = deals.filter((d) => !d.wrapper_group);
      if (unknown.length) groups.push({ key, wrapper: null, deals: unknown });
    }
  }

  const built = groups.map((g) => {
    const cheapestPerRetailer = new Map<string, Offer>();
    for (const d of g.deals) {
      const unit = d.unit_c;
      const cur = cheapestPerRetailer.get(d.retailer.toLowerCase());
      if (!cur || unit < cur.unit) cheapestPerRetailer.set(d.retailer.toLowerCase(), { deal: d, unit });
    }
    const offers = [...cheapestPerRetailer.values()].sort((a, b) => a.unit - b.unit || a.deal.retailer.localeCompare(b.deal.retailer));
    return { ...g, offers };
  });

  const multi = built.filter((g) => g.offers.length >= 2);
  const single = built.filter((g) => g.offers.length === 1);
  const chosen = [...multi.sort(bySpread), ...(opts.includeSingle ? single.sort((a, b) => nameOf(a).localeCompare(nameOf(b))) : [])].slice(0, Math.min(Math.max(opts.limit ?? 100, 1), 300));

  const history = loadHistory(db, chosen.map((g) => g.key));
  const out: ProductGroup[] = chosen.map((g) => {
    const best = g.offers[0];
    const next = g.offers[1];
    const context = priceContext({ id: best.deal.id, wrapper_group: best.deal.wrapper_group, unit: best.unit }, history.get(g.key) ?? []);
    return {
      key: g.key,
      name: nameOf(g),
      wrapper: g.wrapper,
      offers: g.offers,
      savingsCents: next ? next.unit - best.unit : null,
      savingsPct: next && next.unit > 0 ? Math.round(((next.unit - best.unit) / next.unit) * 100) : null,
      context,
    };
  });
  return { groups: out, compared: multi.length, singleOnly: single.length };
}

function nameOf(g: { offers: Offer[] }): string {
  const d = g.offers[0].deal;
  const parts = [d.brand, d.line && d.brand && d.line.toLowerCase().startsWith(d.brand.toLowerCase()) ? d.line.slice(d.brand.length).trim() : d.line, d.vitola_group ?? d.vitola].filter(Boolean);
  return parts.join(" ") || d.title;
}

/** Most retailers first, then the biggest gap between cheapest and dearest (relative), then A to Z. */
function bySpread(a: { offers: Offer[] }, b: { offers: Offer[] }): number {
  if (b.offers.length !== a.offers.length) return b.offers.length - a.offers.length;
  const spread = (g: { offers: Offer[] }) => (g.offers[g.offers.length - 1].unit - g.offers[0].unit) / g.offers[g.offers.length - 1].unit;
  return spread(b) - spread(a) || nameOf(a).localeCompare(nameOf(b));
}

