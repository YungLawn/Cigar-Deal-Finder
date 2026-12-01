import type { DatabaseSync } from "node:sqlite";
import { applyReferences, pendingLookups, saveReference, type CigarQuery } from "./store";

export interface LookupResult {
  wrapper: string;
  sourceUrl?: string;
}
/** Finds a cigar's wrapper. Returns null when it can't be established with confidence. */
export type LookupFn = (q: CigarQuery) => Promise<LookupResult | null>;

export const DEFAULT_MAX_LOOKUPS = 5;

export interface EnrichSummary {
  /** Deals that got a wrapper from the reference table (known answers, free). */
  applied: number;
  looked: number;
  found: number;
  /** First lookup error, if any (lookups stop at the first error so a bad key doesn't burn money). */
  error?: string;
}

/**
 * Fills in wrappers for individual-cigar deals: first from what we already know, then by looking
 * up cigars we have never seen (at most `max` per run), then applying the new answers.
 */
export async function enrichFromReference(db: DatabaseSync, lookup: LookupFn | null, now: Date, max = DEFAULT_MAX_LOOKUPS): Promise<EnrichSummary> {
  const out: EnrichSummary = { applied: applyReferences(db, now), looked: 0, found: 0 };
  if (!lookup || max <= 0) return out;

  for (const q of pendingLookups(db, now, max)) {
    out.looked++;
    try {
      const r = await lookup(q);
      const status = saveReference(db, { brand: q.brand, line: q.line, vitola: q.vitola, wrapper: r?.wrapper, source: "web", sourceUrl: r?.sourceUrl }, now);
      if (status === "found") out.found++;
    } catch (e) {
      out.error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      break;
    }
  }
  out.applied += applyReferences(db, now);
  return out;
}
