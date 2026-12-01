import type { DatabaseSync } from "node:sqlite";

export type SenderStatus = "approved" | "pending" | "blocked";

export interface SenderVerdict {
  status: SenderStatus;
  retailer: string | null;
}

/** "Name <a@b.com>" or "a@b.com" -> "b.com" */
export function domainOf(addr: string): string {
  const at = addr.lastIndexOf("@");
  return (at === -1 ? addr : addr.slice(at + 1)).replace(/[>\s]+$/g, "").trim().toLowerCase();
}

/** "e.cigarpage.com" -> "cigarpage.com" (naive: last two labels; fine for .com retailers). */
export function registrableGuess(domain: string): string {
  return domain.split(".").slice(-2).join(".");
}

/** "cigarpage.com" -> "Cigarpage" (a starting point the admin can edit). */
export function guessRetailerName(domain: string): string {
  const label = registrableGuess(domain).split(".")[0] ?? domain;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Look up the sender's domain. An approved or blocked entry covers its subdomains
 * (approving cigarpage.com also covers e.cigarpage.com). A domain we've never seen is
 * recorded as 'pending' and nothing from it is read until someone approves it.
 */
export function resolveSender(db: DatabaseSync, fromDomain: string, now: Date = new Date()): SenderVerdict {
  const rows = db.prepare("SELECT domain, retailer, status FROM senders WHERE status != 'pending'").all() as {
    domain: string;
    retailer: string | null;
    status: SenderStatus;
  }[];
  // Only decisions (approved/blocked) count here; a pending entry never shadows them.
  const match = rows
    .filter((r) => fromDomain === r.domain || fromDomain.endsWith(`.${r.domain}`))
    .sort((a, b) => b.domain.length - a.domain.length)[0];
  if (match) return { status: match.status, retailer: match.retailer };

  db.prepare("INSERT OR IGNORE INTO senders (domain, status, first_seen_at) VALUES (?, 'pending', ?)").run(
    fromDomain,
    now.toISOString(),
  );
  return { status: "pending", retailer: null };
}

/** A decision on "retailer.com" makes pending entries for its subdomains redundant. */
function clearPendingSubdomains(db: DatabaseSync, domain: string): void {
  const pending = db.prepare("SELECT id, domain FROM senders WHERE status = 'pending'").all() as { id: number; domain: string }[];
  for (const p of pending) {
    if (p.domain.endsWith(`.${domain}`)) db.prepare("DELETE FROM senders WHERE id = ?").run(p.id);
  }
}

/** Forget a decision; the sender goes back to 'pending' the next time they email. */
export function removeSender(db: DatabaseSync, domain: string): void {
  db.prepare("DELETE FROM senders WHERE domain = ?").run(domain.trim().toLowerCase());
}

export function approveSender(db: DatabaseSync, domain: string, retailer: string, now: Date = new Date()): void {
  const d = domain.trim().toLowerCase();
  clearPendingSubdomains(db, d);
  db.prepare(
    `INSERT INTO senders (domain, retailer, status, first_seen_at) VALUES (?, ?, 'approved', ?)
     ON CONFLICT(domain) DO UPDATE SET status = 'approved', retailer = excluded.retailer`,
  ).run(d, retailer.trim(), now.toISOString());
}

export function blockSender(db: DatabaseSync, domain: string, now: Date = new Date()): void {
  const d = domain.trim().toLowerCase();
  clearPendingSubdomains(db, d);
  db.prepare(
    `INSERT INTO senders (domain, status, first_seen_at) VALUES (?, 'blocked', ?)
     ON CONFLICT(domain) DO UPDATE SET status = 'blocked'`,
  ).run(d, now.toISOString());
}
