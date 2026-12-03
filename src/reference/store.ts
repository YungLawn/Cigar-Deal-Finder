import type { DatabaseSync } from "node:sqlite";
import { tokenize } from "../lib/text";
import { localDate } from "../lib/dates";
import { searchTextFor, STALE_AFTER_DAYS } from "../deals/store";
import { vitolaGroup, wrapperGroup } from "../deals/attributes";

/** Only individual cigars are looked up: a brand plus a product line and/or a size name. */
export interface CigarQuery {
  brand: string;
  line?: string;
  /** Canonical vitola group (e.g. "Robusto"), if the deal names one. */
  vitola?: string;
  /** The deal title as advertised, for context. */
  title: string;
}

export const NOT_FOUND_RETRY_DAYS = 30;
const DAY = 86_400_000;

export function refKey(brand: string, line?: string | null, vitola?: string | null): string {
  return [tokenize(brand).join(" "), tokenize(line ?? "").join(" "), (vitola ?? "").toLowerCase()].join("|");
}

interface Candidate {
  id: number;
  title: string;
  brand: string;
  line: string | null;
  vitola_group: string | null;
}

/** Active cigar deals that name a specific cigar but have no wrapper yet. */
function candidates(db: DatabaseSync, now: Date): Candidate[] {
  const cutoff = new Date(now.getTime() - STALE_AFTER_DAYS * DAY).toISOString();
  return db
    .prepare(
      `SELECT id, title, brand, line, vitola_group FROM deals
       WHERE kind = 'cigar' AND brand IS NOT NULL AND brand != '' AND (line IS NOT NULL OR vitola_group IS NOT NULL)
         AND wrapper_group IS NULL AND attrs_source IS NULL
         AND ended_on IS NULL AND ((expires_at IS NOT NULL AND expires_at >= ?) OR (expires_at IS NULL AND last_seen_at >= ?))
       ORDER BY id DESC`,
    )
    .all(localDate(now), cutoff) as unknown as Candidate[];
}

interface RefRow {
  wrapper: string | null;
  wrapper_group: string | null;
  status: string;
  checked_at: string;
}

const lookupRef = (db: DatabaseSync, key: string) =>
  db.prepare("SELECT wrapper, wrapper_group, status, checked_at FROM cigar_reference WHERE ref_key = ?").get(key) as RefRow | undefined;

/** Exact (brand, line, size) first, then the whole product line. */
function bestReference(db: DatabaseSync, c: Candidate): RefRow | undefined {
  const exact = lookupRef(db, refKey(c.brand, c.line, c.vitola_group));
  if (exact?.status === "found") return exact;
  if (c.line) {
    const lineWide = lookupRef(db, refKey(c.brand, c.line, null));
    if (lineWide?.status === "found") return lineWide;
  }
  return undefined;
}

/** Copy known wrappers onto deals that lack one. Free; no lookups. Returns deals updated. */
export function applyReferences(db: DatabaseSync, now: Date): number {
  const set = db.prepare("UPDATE deals SET wrapper = COALESCE(wrapper, ?), wrapper_group = ?, attrs_source = 'reference', search_text = ? WHERE id = ?");
  const full = db.prepare("SELECT retailer, title, brand, line, vitola, wrapper FROM deals WHERE id = ?");
  let n = 0;
  for (const c of candidates(db, now)) {
    const ref = bestReference(db, c);
    if (!ref?.wrapper_group) continue;
    const d = full.get(c.id) as { retailer: string; title: string; brand: string | null; line: string | null; vitola: string | null; wrapper: string | null };
    const text = searchTextFor(d.retailer, { ...d, wrapper: ref.wrapper, vitolaGroup: c.vitola_group ?? vitolaGroup(d.vitola, d.title), wrapperGroup: ref.wrapper_group });
    set.run(ref.wrapper, ref.wrapper_group, text, c.id);
    n++;
  }
  return n;
}

/** Distinct cigars that still need a lookup, newest first. */
export function pendingLookups(db: DatabaseSync, now: Date, limit: number): CigarQuery[] {
  const seen = new Set<string>();
  const out: CigarQuery[] = [];
  for (const c of candidates(db, now)) {
    const key = refKey(c.brand, c.line, c.vitola_group);
    if (seen.has(key)) continue;
    seen.add(key);
    const known = lookupRef(db, key);
    if (known) {
      const recent = now.getTime() - Date.parse(known.checked_at) < NOT_FOUND_RETRY_DAYS * DAY;
      if (known.status === "found" || recent) continue;
    }
    // A found line-wide answer already covers this cigar.
    if (c.line && lookupRef(db, refKey(c.brand, c.line, null))?.status === "found") continue;
    out.push({ brand: c.brand, line: c.line ?? undefined, vitola: c.vitola_group ?? undefined, title: c.title });
    if (out.length >= limit) break;
  }
  return out;
}

export interface SaveInput {
  brand: string;
  line?: string | null;
  vitola?: string | null;
  wrapper?: string | null;
  source: "web" | "import";
  sourceUrl?: string | null;
}

/** Store what we learned (or that nothing could be found). The wrapper must be a recognized type. */
export function saveReference(db: DatabaseSync, r: SaveInput, now: Date): "found" | "not_found" {
  const group = r.wrapper ? wrapperGroup(r.wrapper, "") : null;
  const status = group ? "found" : "not_found";
  db.prepare(
    `INSERT INTO cigar_reference (ref_key, brand, line, vitola, wrapper, wrapper_group, vitola_group, status, source, source_url, checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(ref_key) DO UPDATE SET wrapper = excluded.wrapper, wrapper_group = excluded.wrapper_group, status = excluded.status,
       source = excluded.source, source_url = excluded.source_url, checked_at = excluded.checked_at`,
  ).run(
    refKey(r.brand, r.line, r.vitola),
    r.brand.slice(0, 80),
    r.line?.slice(0, 80) ?? null,
    r.vitola ?? null,
    group ? r.wrapper!.slice(0, 40) : null,
    group,
    r.vitola ?? null,
    status,
    r.source,
    r.sourceUrl?.slice(0, 500) ?? null,
    now.toISOString(),
  );
  return status;
}

export function referenceStats(db: DatabaseSync): { found: number; notFound: number; web: number; imported: number } {
  const row = db
    .prepare(
      `SELECT SUM(status = 'found') AS found, SUM(status = 'not_found') AS notFound,
              SUM(status = 'found' AND source = 'web') AS web, SUM(status = 'found' AND source = 'import') AS imported FROM cigar_reference`,
    )
    .get() as { found: number | null; notFound: number | null; web: number | null; imported: number | null };
  return { found: row.found ?? 0, notFound: row.notFound ?? 0, web: row.web ?? 0, imported: row.imported ?? 0 };
}
