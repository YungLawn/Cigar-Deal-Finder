import type { DatabaseSync } from "node:sqlite";
import { tokenize } from "../lib/text";
import type { DealRow } from "../deals/store";

export interface WatchRow {
  id: number;
  user_id: number;
  label: string;
  query: string;
  max_unit_price_cents: number | null;
  min_discount_pct: number | null;
  active: number;
}

/** A watch matches when every query word is in the deal and any price/discount limits are met. */
export function watchMatchesDeal(w: Pick<WatchRow, "query" | "max_unit_price_cents" | "min_discount_pct">, d: DealRow): boolean {
  const toks = tokenize(w.query);
  if (toks.length === 0) return false;
  if (!toks.every((t) => d.search_text.includes(` ${t} `))) return false;
  if (w.max_unit_price_cents !== null && (d.unit_price_cents === null || d.unit_price_cents > w.max_unit_price_cents)) return false;
  if (w.min_discount_pct !== null && (d.discount_pct === null || d.discount_pct < w.min_discount_pct)) return false;
  return true;
}

/**
 * Checks brand-new deals against every active watch and records one alert per
 * (watch, deal). Re-running is harmless: the UNIQUE constraint ignores repeats.
 * Returns the number of alerts created.
 */
export function createAlerts(db: DatabaseSync, dealIds: number[], now: Date): number {
  if (dealIds.length === 0) return 0;
  const watches = db.prepare("SELECT * FROM watches WHERE active = 1").all() as unknown as WatchRow[];
  const getDeal = db.prepare("SELECT * FROM deals WHERE id = ?");
  const ins = db.prepare("INSERT OR IGNORE INTO alerts (watch_id, deal_id, created_at) VALUES (?, ?, ?)");
  let created = 0;
  for (const id of dealIds) {
    const deal = getDeal.get(id) as unknown as DealRow | undefined;
    if (!deal) continue;
    for (const w of watches) {
      if (watchMatchesDeal(w, deal)) created += Number(ins.run(w.id, id, now.toISOString()).changes);
    }
  }
  return created;
}

export interface AlertView {
  id: number;
  created_at: string;
  read_at: string | null;
  watch_label: string;
  deal: DealRow;
}

export function listAlerts(db: DatabaseSync, userId: number, opts: { unreadOnly?: boolean; limit?: number } = {}): AlertView[] {
  const rows = db
    .prepare(
      `SELECT a.id AS alert_id, a.created_at, a.read_at, w.label AS watch_label, d.*
       FROM alerts a JOIN watches w ON w.id = a.watch_id JOIN deals d ON d.id = a.deal_id
       WHERE w.user_id = ? ${opts.unreadOnly ? "AND a.read_at IS NULL" : ""}
       ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
    )
    .all(userId, Math.min(opts.limit ?? 100, 500)) as unknown as (DealRow & { alert_id: number; created_at: string; read_at: string | null; watch_label: string })[];
  return rows.map(({ alert_id, created_at, read_at, watch_label, ...deal }) => ({
    id: alert_id,
    created_at,
    read_at,
    watch_label,
    deal: { ...deal, id: (deal as DealRow).id } as DealRow,
  }));
}

export function unreadCount(db: DatabaseSync, userId: number): number {
  const r = db
    .prepare("SELECT COUNT(*) AS n FROM alerts a JOIN watches w ON w.id = a.watch_id WHERE w.user_id = ? AND a.read_at IS NULL")
    .get(userId) as { n: number };
  return r.n;
}

export function markAllRead(db: DatabaseSync, userId: number, now: Date): void {
  db.prepare("UPDATE alerts SET read_at = ? WHERE read_at IS NULL AND watch_id IN (SELECT id FROM watches WHERE user_id = ?)").run(now.toISOString(), userId);
}

export function listWatches(db: DatabaseSync, userId: number): WatchRow[] {
  return db.prepare("SELECT * FROM watches WHERE user_id = ? ORDER BY id DESC").all(userId) as unknown as WatchRow[];
}

export const MAX_WATCHES = 50;

export interface WatchInput {
  label?: string;
  query: string;
  maxUnitPriceCents?: number | null;
  minDiscountPct?: number | null;
}

export function addWatch(db: DatabaseSync, userId: number, w: WatchInput, now: Date): number {
  const query = tokenize(w.query.slice(0, 100)).slice(0, 8).join(" ");
  if (!query) throw new Error("Enter at least one word to watch for.");
  const count = (db.prepare("SELECT COUNT(*) AS n FROM watches WHERE user_id = ?").get(userId) as { n: number }).n;
  if (count >= MAX_WATCHES) throw new Error(`You can have up to ${MAX_WATCHES} watches. Delete one first.`);
  const label = (w.label?.trim() || w.query.trim()).slice(0, 80);
  const r = db
    .prepare("INSERT INTO watches (user_id, label, query, max_unit_price_cents, min_discount_pct, created_at) VALUES (?,?,?,?,?,?)")
    .run(userId, label, query, w.maxUnitPriceCents ?? null, w.minDiscountPct ?? null, now.toISOString());
  return Number(r.lastInsertRowid);
}

/** Scoped to the owner so one user can't change another's watches. */
export function deleteWatch(db: DatabaseSync, userId: number, watchId: number): void {
  db.prepare("DELETE FROM watches WHERE id = ? AND user_id = ?").run(watchId, userId);
}

export function setWatchActive(db: DatabaseSync, userId: number, watchId: number, active: boolean): void {
  db.prepare("UPDATE watches SET active = ? WHERE id = ? AND user_id = ?").run(active ? 1 : 0, watchId, userId);
}
