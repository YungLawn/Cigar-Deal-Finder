import type { DatabaseSync } from "node:sqlite";
import type { DealRow } from "./store";
import { localDate } from "../lib/dates";

export const FLAG_REASONS = {
  price: "Wrong price",
  cigar: "Wrong cigar (brand, line or size)",
  pack: "Wrong pack size",
  expired: "Deal is over or link is broken",
  other: "Something else",
} as const;
export type FlagReason = keyof typeof FLAG_REASONS;

/** A person can have this many reports waiting; stops one account from burying the admin list. */
export const MAX_OPEN_FLAGS_PER_USER = 25;

export function flagDeal(db: DatabaseSync, userId: number, dealId: number, reason: string, note: string, now: Date): "created" | "duplicate" {
  if (!(reason in FLAG_REASONS)) throw new Error("Choose what looks wrong.");
  const deal = db.prepare("SELECT id FROM deals WHERE id = ?").get(dealId);
  if (!deal) throw new Error("That deal no longer exists.");
  const dup = db.prepare("SELECT 1 FROM deal_flags WHERE deal_id = ? AND user_id = ? AND resolved_at IS NULL").get(dealId, userId);
  if (dup) return "duplicate";
  const open = (db.prepare("SELECT COUNT(*) AS n FROM deal_flags WHERE user_id = ? AND resolved_at IS NULL").get(userId) as { n: number }).n;
  if (open >= MAX_OPEN_FLAGS_PER_USER) throw new Error("You have a lot of open reports already; they'll be reviewed soon.");
  db.prepare("INSERT INTO deal_flags (deal_id, user_id, reason, note, created_at) VALUES (?,?,?,?,?)").run(dealId, userId, reason, note.trim().slice(0, 300) || null, now.toISOString());
  return "created";
}

export interface FlagView {
  id: number;
  reason: FlagReason;
  note: string | null;
  created_at: string;
  reporter: string | null;
  reports: number;
  deal: DealRow;
}

/** Open reports, grouped one row per deal (the oldest report leads), newest deals first. */
export function listOpenFlags(db: DatabaseSync, limit = 100): FlagView[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.reason, f.note, f.created_at, u.name AS reporter,
         (SELECT COUNT(*) FROM deal_flags x WHERE x.deal_id = f.deal_id AND x.resolved_at IS NULL) AS reports,
         d.*
       FROM deal_flags f JOIN deals d ON d.id = f.deal_id LEFT JOIN users u ON u.id = f.user_id
       WHERE f.resolved_at IS NULL AND f.id = (SELECT MIN(id) FROM deal_flags y WHERE y.deal_id = f.deal_id AND y.resolved_at IS NULL)
       ORDER BY f.created_at DESC LIMIT ?`,
    )
    .all(limit) as unknown as (DealRow & { reason: FlagReason; note: string | null; reporter: string | null; reports: number; created_at: string })[];
  return rows.map((r) => ({ id: r.id, reason: r.reason, note: r.note, created_at: r.created_at, reporter: r.reporter, reports: r.reports, deal: r as unknown as DealRow }));
}

export type Resolution = "fixed" | "dismissed" | "ended" | "hidden";

/**
 * Closes every open report on the deal. "hidden" also takes the deal off the site. "ended" marks the
 * deal over as of today: it leaves the current deals (it still shows with "Show ended" and keeps its
 * price history), and no end date is recorded, because the real last day is unknown and a guess would
 * teach the end-date estimates a run length that never happened.
 */
export function resolveFlagsForDeal(db: DatabaseSync, dealId: number, resolution: Resolution, now: Date): void {
  if (!["fixed", "dismissed", "ended", "hidden"].includes(resolution)) throw new Error("Unknown resolution.");
  db.prepare("UPDATE deal_flags SET resolved_at = ?, resolution = ? WHERE deal_id = ? AND resolved_at IS NULL").run(now.toISOString(), resolution, dealId);
  if (resolution === "hidden") db.prepare("UPDATE deals SET hidden = 1 WHERE id = ?").run(dealId);
  if (resolution === "ended") db.prepare("UPDATE deals SET ended_on = COALESCE(ended_on, ?) WHERE id = ?").run(localDate(now), dealId);
}

export function openFlagCount(db: DatabaseSync): number {
  return (db.prepare("SELECT COUNT(DISTINCT deal_id) AS n FROM deal_flags WHERE resolved_at IS NULL").get() as { n: number }).n;
}

/** Deals the user has already reported (still open), for showing "Reported" on the card. */
export function userOpenFlags(db: DatabaseSync, userId: number): Set<number> {
  const rows = db.prepare("SELECT deal_id FROM deal_flags WHERE user_id = ? AND resolved_at IS NULL").all(userId) as unknown as { deal_id: number }[];
  return new Set(rows.map((r) => r.deal_id));
}
