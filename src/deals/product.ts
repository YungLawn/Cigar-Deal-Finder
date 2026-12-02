import type { DatabaseSync } from "node:sqlite";
import { stem, tokenize } from "../lib/text";

/**
 * What makes two deals "the same cigar" for comparing prices: same brand, same line, same vitola.
 * Deliberately strict: a wrong match would show a misleading "best price", while a missed match only
 * means the cigar isn't compared. Deals that name a brand but no line or no vitola (mixed packs,
 * "Rocky Patel cigars") get no key and are never compared.
 */
export interface ProductFields {
  kind: string;
  brand: string | null;
  line: string | null;
  vitola: string | null;
  vitola_group: string | null;
}

/** Words that describe the packaging or the sale, not the cigar. */
const NOISE = new Set(["cigar", "cigars", "the", "pack", "packs", "box", "boxes", "bundle", "bundles", "sampler", "deal", "special", "each", "single", "singles", "of"]);
/** "5x50" style sizes; lines can legitimately contain other numbers ("1964", "Serie V 2020"). */
const SIZE = /^\d+(\.\d+)?x\d+$/;

function words(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...new Set(tokenize(text).map(stem).filter((t) => t && !NOISE.has(t) && !SIZE.test(t)))].sort();
}

export const PRODUCT_KEY_VERSION = "1";

export function productKeyFor(d: ProductFields): string | null {
  if (d.kind !== "cigar") return null;
  const brand = words(d.brand);
  const line = words(d.line);
  const vitola = d.vitola_group ? words(d.vitola_group) : words(d.vitola);
  if (brand.length === 0 || line.length === 0 || vitola.length === 0) return null;
  // The brand is often repeated inside the line ("Oliva" / "Oliva Serie V"); count it once.
  const lineOnly = line.filter((t) => !brand.includes(t));
  if (lineOnly.length === 0) return null;
  return `${brand.join(" ")}|${lineOnly.join(" ")}|${vitola.join(" ")}`;
}

/** Price per cigar in cents, from the stated unit price or the pack price and size. */
export function unitCents(d: { unit_price_cents: number | null; sale_price_cents: number | null; pack_size: number | null }): number | null {
  if (d.unit_price_cents !== null && d.unit_price_cents > 0) return d.unit_price_cents;
  if (d.sale_price_cents !== null && d.pack_size !== null && d.pack_size > 0) return Math.round(d.sale_price_cents / d.pack_size);
  return null;
}

/** The same calculation in SQL, for filtering and sorting. */
export const UNIT_SQL =
  "COALESCE(CASE WHEN unit_price_cents > 0 THEN unit_price_cents END, CASE WHEN pack_size > 0 AND sale_price_cents IS NOT NULL THEN (sale_price_cents + pack_size / 2) / pack_size END)";

/** Words for a watch that follows this cigar: brand, line and vitola, or the title when those are missing. */
export function watchQueryFor(d: { title: string; brand: string | null; line: string | null; vitola: string | null; vitola_group: string | null }): string {
  const named = [d.brand, d.line, d.vitola_group ?? d.vitola].filter(Boolean).join(" ");
  const toks = tokenize(named || d.title);
  // The line usually repeats the brand; keep the first occurrence only.
  const seen = new Set<string>();
  const out = toks.filter((t) => (seen.has(t) ? false : (seen.add(t), true)));
  return out.slice(0, 8).join(" ");
}

/** Computes keys for every deal once per algorithm version (and for any deal still missing one). */
export function backfillProductKeys(db: DatabaseSync): void {
  const stored = db.prepare("SELECT value FROM state WHERE key = 'product_key_version'").get() as { value: string } | undefined;
  const all = stored?.value !== PRODUCT_KEY_VERSION;
  const rows = db
    .prepare(`SELECT id, kind, brand, line, vitola, vitola_group, product_key FROM deals ${all ? "" : "WHERE product_key IS NULL AND kind = 'cigar'"}`)
    .all() as unknown as (ProductFields & { id: number; product_key: string | null })[];
  if (rows.length === 0 && !all) return;
  const set = db.prepare("UPDATE deals SET product_key = ? WHERE id = ?");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const r of rows) {
      const key = productKeyFor(r);
      if (key !== r.product_key) set.run(key, r.id);
    }
    db.prepare("INSERT INTO state (key, value) VALUES ('product_key_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(PRODUCT_KEY_VERSION);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
