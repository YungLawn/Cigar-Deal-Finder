import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { coreTokens, stem, tokenize } from "../lib/text";
import type { ExtractedDeal } from "../extract/schema";
import { addDays, localDate } from "../lib/dates";
import { vitolaGroup, wrapperGroup } from "./attributes";
import { productKeyFor } from "./product";

export interface DealRow {
  id: number;
  retailer: string;
  title: string;
  brand: string | null;
  line: string | null;
  vitola: string | null;
  wrapper: string | null;
  vitola_group: string | null;
  wrapper_group: string | null;
  ends_text: string | null;
  /** "reference" when wrapper/vitola came from the cigar reference table instead of the email. */
  attrs_source: string | null;
  kind: "cigar" | "sampler" | "accessory" | "promo" | "other";
  pack_label: string | null;
  pack_size: number | null;
  /** Null for deals that state only a discount. */
  sale_price_cents: number | null;
  original_price_cents: number | null;
  unit_price_cents: number | null;
  discount_pct: number | null;
  promo_code: string | null;
  conditions: string | null;
  expires_at: string | null;
  url: string | null;
  search_text: string;
  first_seen_at: string;
  last_seen_at: string;
  mail_count: number;
  /** The banner image this deal was read from, if any. */
  image_url: string | null;
  link_status: "ok" | "mismatch" | "dead" | "blocked" | "unclear" | "unreachable" | null;
  link_note: string | null;
  link_title: string | null;
  link_final_url: string | null;
  /** The email link the link check was run on. */
  link_url: string | null;
  /** Brand, line and vitola, normalized; null when the deal can't be matched to a specific cigar. */
  product_key: string | null;
  /** 1 when an admin removed the deal after it was reported wrong. */
  hidden: number;
  /** Day (YYYY-MM-DD) an admin marked the deal over after it was reported; its real end day is unknown. Cleared if it is advertised again. */
  ended_on: string | null;
  /** When an admin set expires_at by hand (from the shop's own countdown); later emails don't overwrite it. */
  end_set_at: string | null;
  /** Emails read from this deal's sender since it was last advertised (filled in by searchDeals). */
  mails_since?: number;
}

/** Deals with no stated end date are treated as over this long after we last saw them. */
export const STALE_AFTER_DAYS = 14;
const DAY = 86_400_000;

/** "packs" and "pack" are the same word for matching the same deal described two ways. */

export function dedupeKey(retailer: string, d: Pick<ExtractedDeal, "title" | "packSize" | "salePriceCents"> & { discountPct?: number | null }): string {
  const title = [...new Set(tokenize(d.title).map(stem))].sort().join(" ");
  const price = d.salePriceCents !== undefined && d.salePriceCents !== null ? String(d.salePriceCents) : `pct${d.discountPct ?? ""}`;
  return createHash("sha1").update(`${retailer.toLowerCase()}|${title}|${d.packSize ?? ""}|${price}`).digest("hex");
}

export interface DealSig {
  title: string;
  packSize: number | null;
  salePriceCents: number | null;
  discountPct: number | null;
}

/**
 * Are these two the same offer described two ways? Same price (or, with no price, same percent),
 * compatible pack size, and one title's distinctive words all appear in the other's:
 * "Jas Sum Kral cigars" vs "Jas Sum Kral Nica Uber-Bouty Darlings". The shorter title needs at
 * least three distinctive words so a bare brand ("Rocky Patel") never swallows every product.
 */
export function sameDeal(a: DealSig, b: DealSig): boolean {
  // One side with a price and the other with only a percentage is the same offer when the titles
  // agree: "Working Man's 90+ Rated Five Packs, up to 82% off" and "... Five Packs (mix-n-match)" $18.99.
  const mixed = (a.salePriceCents === null) !== (b.salePriceCents === null);
  if (!mixed) {
    if (a.salePriceCents !== null || b.salePriceCents !== null) {
      if (a.salePriceCents !== b.salePriceCents) return false;
    } else if (a.discountPct === null || a.discountPct !== b.discountPct) return false;
  }
  if (a.packSize !== null && b.packSize !== null && a.packSize !== b.packSize) return false;
  const [x, y] = [coreTokens(a.title), coreTokens(b.title)];
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  if (small.size < 3) return !mixed && small.size > 0 && small.size === big.size && [...small].every((t) => big.has(t));
  return [...small].every((t) => big.has(t));
}

/** Words are stored space-padded so a whole-word match is `LIKE '% word %'`. */
export function searchTextFor(
  retailer: string,
  d: { title: string; brand?: string | null; line?: string | null; vitola?: string | null; wrapper?: string | null; vitolaGroup?: string | null; wrapperGroup?: string | null },
): string {
  const words = new Set(tokenize([retailer, d.title, d.brand, d.line, d.vitola, d.wrapper, d.vitolaGroup, d.wrapperGroup].filter(Boolean).join(" ")));
  return ` ${[...words].join(" ")} `;
}

export interface UpsertResult {
  /** Deals seen for the first time; only these can trigger alerts. */
  newIds: number[];
  updated: number;
}

/** `now` is when the email was sent: deals are dated by the email, not by when the app got round to reading it. */
export function upsertDeals(db: DatabaseSync, messageRowId: number, retailer: string, deals: ExtractedDeal[], now: Date): UpsertResult {
  const ts = now.toISOString();
  const find = db.prepare("SELECT id FROM deals WHERE dedupe_key = ?");
  const candidates = db.prepare(
    `SELECT id, title, pack_size AS packSize, sale_price_cents AS salePriceCents, discount_pct AS discountPct FROM deals
     WHERE retailer = ? COLLATE NOCASE AND ((? IS NOT NULL AND sale_price_cents = ?) OR (? IS NULL AND sale_price_cents IS NULL AND discount_pct = ?)
       OR ((sale_price_cents IS NULL) != (? IS NULL)))`,
  );
  /** A discount-only deal that turns out to have a price (same offer, seen with its price) takes the price. */
  const pricePending = db.prepare(
    `UPDATE deals SET title = ?, kind = ?, pack_label = COALESCE(?, pack_label), pack_size = COALESCE(?, pack_size),
       sale_price_cents = ?, original_price_cents = ?, unit_price_cents = ?, discount_pct = COALESCE(?, discount_pct),
       brand = COALESCE(?, brand), line = COALESCE(?, line), vitola = COALESCE(?, vitola), wrapper = COALESCE(?, wrapper),
       vitola_group = COALESCE(?, vitola_group), wrapper_group = COALESCE(?, wrapper_group), search_text = ?, dedupe_key = ?
     WHERE id = ?`,
  );
  // An email read late (or out of order) never moves the dates the wrong way.
  const touch = db.prepare(
    `UPDATE deals SET last_seen_at = MAX(last_seen_at, ?), first_seen_at = MIN(first_seen_at, ?), mail_count = mail_count + 1,
       expires_at = CASE WHEN end_set_at IS NOT NULL THEN expires_at ELSE COALESCE(?, expires_at) END, url = COALESCE(?, url),
       promo_code = COALESCE(?, promo_code), conditions = COALESCE(?, conditions),
       ends_text = COALESCE(?, ends_text), image_url = COALESCE(image_url, ?),
       ended_on = CASE WHEN ? >= ended_on THEN NULL ELSE ended_on END
     WHERE id = ?`,
  );
  const insert = db.prepare(
    `INSERT INTO deals (retailer, message_id, title, brand, line, vitola, kind, pack_label, pack_size,
       sale_price_cents, original_price_cents, unit_price_cents, discount_pct, promo_code, conditions,
       expires_at, url, search_text, dedupe_key, first_seen_at, last_seen_at, wrapper, vitola_group, wrapper_group, ends_text, image_url, product_key)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const rekey = db.prepare("SELECT kind, brand, line, vitola, vitola_group FROM deals WHERE id = ?");
  const setKey = db.prepare("UPDATE deals SET product_key = ? WHERE id = ?");

  const out: UpsertResult = { newIds: [], updated: 0 };
  for (const d of deals) {
    const key = dedupeKey(retailer, d);
    const price = d.salePriceCents ?? null;
    const sig: DealSig = { title: d.title, packSize: d.packSize ?? null, salePriceCents: price, discountPct: d.discountPct ?? null };
    let existing = find.get(key) as { id: number } | undefined;
    if (!existing) {
      const pool = candidates.all(retailer, price, price, price, sig.discountPct, price) as unknown as (DealSig & { id: number })[];
      const match = pool.find((c) => sameDeal(sig, c));
      existing = match;
      if (match && match.salePriceCents === null && price !== null) {
        const vg = vitolaGroup(d.vitola, d.title);
        const wg = wrapperGroup(d.wrapper, d.title);
        pricePending.run(
          d.title, d.kind, d.packLabel ?? null, d.packSize ?? null, price, d.originalPriceCents ?? null, d.unitPriceCents ?? null, d.discountPct ?? null,
          d.brand ?? null, d.line ?? null, d.vitola ?? null, d.wrapper ?? null, vg, wg,
          searchTextFor(retailer, { ...d, vitolaGroup: vg, wrapperGroup: wg }), key, match.id,
        );
        // The merge may have filled in a brand, line or vitola, so the product match can change.
        setKey.run(productKeyFor(rekey.get(match.id) as unknown as Parameters<typeof productKeyFor>[0]), match.id);
      }
    }
    if (existing) {
      touch.run(ts, ts, d.expiresAt ?? null, d.url ?? null, d.promoCode ?? null, d.conditions ?? null, d.endsText ?? null, d.imageUrl ?? null, ts, existing.id);
      out.updated++;
      continue;
    }
    const vg = vitolaGroup(d.vitola, d.title);
    const wg = wrapperGroup(d.wrapper, d.title);
    const r = insert.run(
      retailer, messageRowId, d.title, d.brand ?? null, d.line ?? null, d.vitola ?? null, d.kind,
      d.packLabel ?? null, d.packSize ?? null, price, d.originalPriceCents ?? null,
      d.unitPriceCents ?? null, d.discountPct ?? null, d.promoCode ?? null, d.conditions ?? null,
      d.expiresAt ?? null, d.url ?? null, searchTextFor(retailer, { ...d, vitolaGroup: vg, wrapperGroup: wg }), key, ts, ts,
      d.wrapper ?? null, vg, wg, d.endsText ?? null, d.imageUrl ?? null,
      productKeyFor({ kind: d.kind, brand: d.brand ?? null, line: d.line ?? null, vitola: d.vitola ?? null, vitola_group: vg }),
    );
    out.newIds.push(Number(r.lastInsertRowid));
  }
  return out;
}

/** Longest an admin-set end can be after the deal was first seen (a month-long offer, with room to spare). */
const MAX_SET_END_DAYS = 92;

/**
 * An admin records a deal's real last day, read from the shop's own page (Cigarpage shows a countdown
 * there that the link checker can't read). It counts as a stated end date, so it also teaches the
 * end-date estimates. A later email never overwrites it. `date` null clears the end date.
 */
export function setDealEnd(db: DatabaseSync, dealId: number, date: string | null, now: Date): void {
  const d = db.prepare("SELECT id, first_seen_at FROM deals WHERE id = ?").get(dealId) as { id: number; first_seen_at: string } | undefined;
  if (!d) throw new Error("That deal no longer exists.");
  if (date === null) {
    db.prepare("UPDATE deals SET expires_at = NULL, end_set_at = NULL WHERE id = ?").run(dealId);
    return;
  }
  const t = Date.parse(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) throw new Error("Choose a valid date.");
  const first = localDate(new Date(d.first_seen_at));
  if (date < first) throw new Error("The end date can't be before the deal was first advertised.");
  if (date > addDays(first, MAX_SET_END_DAYS)) throw new Error("That end date is more than three months after the deal was first advertised.");
  // A real end date replaces a "marked ended" note.
  db.prepare("UPDATE deals SET expires_at = ?, end_set_at = ?, ended_on = NULL WHERE id = ?").run(date, now.toISOString(), dealId);
}

export type DealSort = "newest" | "unit" | "discount" | "ending";

export interface DealFilters {
  q?: string;
  retailer?: string;
  kind?: DealRow["kind"];
  /** Dollars-per-cigar ceiling, in cents. */
  maxUnitCents?: number;
  minDiscountPct?: number;
  /** Brand as spelled in listBrands (matched case-insensitively). */
  brand?: string;
  /** Canonical names from listFacets (e.g. "Robusto", "Maduro"). */
  vitola?: string;
  wrapper?: string;
  /** Only deals with a stated end date within the next N days (today counts). */
  endsWithinDays?: number;
  /** Include deals that have ended or gone stale. */
  includeInactive?: boolean;
  /** Leave out deals whose link was found broken or pointing at a different product. */
  hideFlagged?: boolean;
  sort?: DealSort;
  limit?: number;
  now?: Date;
}

/**
 * How many emails with deals the same sender has sent since this deal last appeared in one. A deal that
 * was in several emails (a retailer's running list of current deals) and then drops out of the next
 * few has most likely ended.
 */
export const MAILS_SINCE_SQL = `(SELECT COUNT(*) FROM messages m2
  WHERE m2.sender_domain = (SELECT m1.sender_domain FROM messages m1 WHERE m1.id = deals.message_id)
    AND m2.status = 'extracted' AND m2.received_at > deals.last_seen_at)`;

export function isActive(d: Pick<DealRow, "expires_at" | "last_seen_at"> & { ended_on?: string | null }, now: Date): boolean {
  if (d.ended_on) return false;
  if (d.expires_at) return d.expires_at >= localDate(now);
  return Date.parse(d.last_seen_at) >= now.getTime() - STALE_AFTER_DAYS * DAY;
}

export function searchDeals(db: DatabaseSync, f: DealFilters = {}): DealRow[] {
  const now = f.now ?? new Date();
  const where: string[] = ["hidden = 0"];
  const args: (string | number)[] = [];

  for (const tok of tokenize((f.q ?? "").slice(0, 100)).slice(0, 8)) {
    where.push("search_text LIKE ?");
    args.push(`% ${tok} %`);
  }
  if (f.retailer) (where.push("retailer = ?"), args.push(f.retailer));
  if (f.kind) (where.push("kind = ?"), args.push(f.kind));
  if (f.brand) (where.push("brand = ? COLLATE NOCASE"), args.push(f.brand));
  if (f.vitola) (where.push("vitola_group = ?"), args.push(f.vitola));
  if (f.wrapper) (where.push("wrapper_group = ?"), args.push(f.wrapper));
  if (f.endsWithinDays !== undefined) {
    const today = localDate(now);
    where.push("expires_at IS NOT NULL AND expires_at >= ? AND expires_at <= ?");
    args.push(today, addDays(today, f.endsWithinDays));
  }
  if (f.maxUnitCents !== undefined) (where.push("unit_price_cents IS NOT NULL AND unit_price_cents <= ?"), args.push(f.maxUnitCents));
  if (f.minDiscountPct !== undefined) (where.push("discount_pct IS NOT NULL AND discount_pct >= ?"), args.push(f.minDiscountPct));
  if (f.hideFlagged) where.push("(link_status IS NULL OR link_status NOT IN ('mismatch', 'dead'))");
  if (!f.includeInactive) {
    where.push("ended_on IS NULL AND ((expires_at IS NOT NULL AND expires_at >= ?) OR (expires_at IS NULL AND last_seen_at >= ?))");
    args.push(localDate(now), new Date(now.getTime() - STALE_AFTER_DAYS * DAY).toISOString());
  }

  const order =
    f.sort === "unit" ? "unit_price_cents IS NULL, unit_price_cents ASC, last_seen_at DESC"
    : f.sort === "discount" ? "discount_pct IS NULL, discount_pct DESC, last_seen_at DESC"
    : f.sort === "ending" ? "expires_at IS NULL, expires_at ASC, last_seen_at DESC"
    : "last_seen_at DESC, id DESC";
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);

  return db
    .prepare(`SELECT deals.*, ${MAILS_SINCE_SQL} AS mails_since FROM deals ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order} LIMIT ${limit}`)
    .all(...args) as unknown as DealRow[];
}

export interface Facet {
  name: string;
  count: number;
}

/** The vitolas and wrappers that actually appear in current cigar deals, for the filter dropdowns. */
export function listFacets(db: DatabaseSync, now: Date = new Date()): { vitolas: Facet[]; wrappers: Facet[] } {
  const active = "kind = 'cigar' AND hidden = 0 AND ended_on IS NULL AND ((expires_at IS NOT NULL AND expires_at >= ?) OR (expires_at IS NULL AND last_seen_at >= ?))";
  const args = [localDate(now), new Date(now.getTime() - STALE_AFTER_DAYS * DAY).toISOString()];
  const q = (col: string) =>
    db.prepare(`SELECT ${col} AS name, COUNT(*) AS count FROM deals WHERE ${active} AND ${col} IS NOT NULL GROUP BY ${col} ORDER BY count DESC, name`).all(...args) as unknown as Facet[];
  return { vitolas: q("vitola_group"), wrappers: q("wrapper_group") };
}

/** Brands that appear in current deals (any type), spelled the way they most often appear. */
export function listBrands(db: DatabaseSync, now: Date = new Date()): Facet[] {
  const active = "hidden = 0 AND ended_on IS NULL AND ((expires_at IS NOT NULL AND expires_at >= ?) OR (expires_at IS NULL AND last_seen_at >= ?))";
  const args = [localDate(now), new Date(now.getTime() - STALE_AFTER_DAYS * DAY).toISOString()];
  const rows = db
    .prepare(`SELECT brand AS name, COUNT(*) AS count FROM deals WHERE brand IS NOT NULL AND brand != '' AND ${active} GROUP BY brand`)
    .all(...args) as unknown as Facet[];
  // Merge spellings that differ only by case ("Oliva" / "OLIVA"), keeping the most common one.
  // Ties go to a mixed-case spelling ("Oliva") over ALL CAPS or lowercase.
  const score = (r: Facet) => r.count * 2 + (r.name !== r.name.toUpperCase() && r.name !== r.name.toLowerCase() ? 1 : 0);
  const merged = new Map<string, { name: string; best: number; count: number }>();
  for (const r of rows) {
    const k = r.name.toLowerCase();
    const m = merged.get(k);
    if (!m) merged.set(k, { name: r.name, best: score(r), count: r.count });
    else {
      m.count += r.count;
      if (score(r) > m.best) (m.name = r.name), (m.best = score(r));
    }
  }
  return [...merged.values()].map(({ name, count }) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
}

export function listRetailers(db: DatabaseSync): string[] {
  return (db.prepare("SELECT DISTINCT retailer FROM deals ORDER BY retailer").all() as { retailer: string }[]).map((r) => r.retailer);
}
