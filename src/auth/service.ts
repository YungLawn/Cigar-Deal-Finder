import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { DUMMY_HASH, hashPassword, verifyPasswordAsync } from "./password";

export interface User {
  id: number;
  email: string;
  name: string;
  is_admin: boolean;
}

export const SESSION_DAYS = 30;
const DAY = 86_400_000;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();

export function createUser(db: DatabaseSync, input: { email: string; name: string; password: string; isAdmin?: boolean }, now: Date): number {
  const email = normEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("That doesn't look like an email address.");
  if (!input.name.trim()) throw new Error("A name is required.");
  const hash = hashPassword(input.password);
  try {
    const r = db
      .prepare("INSERT INTO users (email, name, password_hash, is_admin, created_at) VALUES (?,?,?,?,?)")
      .run(email, input.name.trim().slice(0, 60), hash, input.isAdmin ? 1 : 0, now.toISOString());
    return Number(r.lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/.test(String(e))) throw new Error("A user with that email already exists.");
    throw e;
  }
}

/** Sets a new password, signs the user out everywhere, and clears any login lockout. For the owner, from the command line. */
export function resetPassword(db: DatabaseSync, emailIn: string, password: string): void {
  const email = normEmail(emailIn);
  const hash = hashPassword(password);
  const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: number } | undefined;
  if (!user) throw new Error(`No user with the email ${email}.`);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, user.id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  db.prepare("DELETE FROM login_failures WHERE email = ?").run(email);
}

/** Failed attempts live in their own table and are pruned as they age out, so junk emails can't pile up. */
function recentFailures(db: DatabaseSync, email: string, now: Date): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE email = ? AND at > ?").get(email, now.getTime() - WINDOW_MS) as { n: number };
  return row.n;
}

export type LoginResult = { ok: true; token: string; expires: Date } | { ok: false; reason: "invalid" | "throttled" };

/** Password checks in progress; beyond this a flood of attempts is turned away instead of queueing up memory-hungry hashing. */
const MAX_CONCURRENT_LOGINS = 4;
let inFlight = 0;

/**
 * Same answer for "no such user" and "wrong password", and the same amount of
 * hashing work, so the form can't be used to discover who has an account.
 * Each attempt is recorded before the password is checked (and cleared on success), so
 * a burst of simultaneous guesses can't slip past the limit while earlier ones are still hashing.
 */
export async function login(db: DatabaseSync, emailIn: string, password: string, now: Date): Promise<LoginResult> {
  const email = normEmail(emailIn).slice(0, 254);
  if (recentFailures(db, email, now) >= MAX_FAILURES || inFlight >= MAX_CONCURRENT_LOGINS) return { ok: false, reason: "throttled" };

  db.prepare("DELETE FROM login_failures WHERE at < ?").run(now.getTime() - WINDOW_MS);
  db.prepare("INSERT INTO login_failures (email, at) VALUES (?, ?)").run(email, now.getTime());

  const row = db.prepare("SELECT id, password_hash FROM users WHERE email = ?").get(email) as { id: number; password_hash: string } | undefined;
  inFlight++;
  let good: boolean;
  try {
    good = (await verifyPasswordAsync(password.slice(0, 1024), row?.password_hash ?? DUMMY_HASH)) && !!row;
  } finally {
    inFlight--;
  }
  if (!good || !row) return { ok: false, reason: "invalid" };
  db.prepare("DELETE FROM login_failures WHERE email = ?").run(email);
  return { ok: true, ...startSession(db, row.id, now) };
}

export function startSession(db: DatabaseSync, userId: number, now: Date): { token: string; expires: Date } {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(now.getTime() + SESSION_DAYS * DAY);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now.toISOString());
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)").run(sha256(token), userId, expires.toISOString());
  return { token, expires };
}

export function userForToken(db: DatabaseSync, token: string | undefined, now: Date): User | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(sha256(token), now.toISOString()) as { id: number; email: string; name: string; is_admin: number } | undefined;
  return row ? { id: row.id, email: row.email, name: row.name, is_admin: !!row.is_admin } : null;
}

export function endSession(db: DatabaseSync, token: string | undefined): void {
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}
