import type { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { DUMMY_HASH, hashPassword, verifyPasswordAsync } from "./password";
import { usernameFromEmail, validateUsername } from "./username";

export interface User {
  id: number;
  email: string;
  /** What they sign in with (or their email) and what the header greets them as. Unique, ignoring case. */
  username: string;
  name: string;
  is_admin: boolean;
  /** Has agreed to the 21+ and terms notice shown at first sign-in. */
  terms_accepted: boolean;
}

export const SESSION_DAYS = 30;
const DAY = 86_400_000;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;
/** Failures allowed from one address per window, across all emails. Only applies when the caller's address is known. */
const MAX_FAILURES_PER_IP = 20;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();

export function createUser(db: DatabaseSync, input: { email: string; name: string; password: string; isAdmin?: boolean; username?: string }, now: Date): number {
  const email = normEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("That doesn't look like an email address.");
  if (!input.name.trim()) throw new Error("A name is required.");
  const username = input.username?.trim() ? validateUsername(input.username) : usernameFromEmail(email, (c) => !!db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE").get(c));
  const hash = hashPassword(input.password);
  try {
    const r = db
      .prepare("INSERT INTO users (email, username, name, password_hash, is_admin, created_at) VALUES (?,?,?,?,?,?)")
      .run(email, username, input.name.trim().slice(0, 60), hash, input.isAdmin ? 1 : 0, now.toISOString());
    return Number(r.lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/.test(String(e))) throw new Error(/users\.email/.test(String(e)) ? "A user with that email already exists." : "That username is taken.");
    throw e;
  }
}

/** Lets a signed-in person pick a different username. Taken names (ignoring case) are refused. */
export function setUsername(db: DatabaseSync, userId: number, raw: string): string {
  const username = validateUsername(raw);
  const clash = db.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?").get(username, userId);
  if (clash) throw new Error("That username is taken.");
  db.prepare("UPDATE users SET username = ? WHERE id = ?").run(username, userId);
  return username;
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
export async function login(db: DatabaseSync, identifier: string, password: string, now: Date, ip: string | null = null): Promise<LoginResult> {
  // Either an email or a username; only emails contain "@".
  const ident = normEmail(identifier).slice(0, 254);
  const row = db
    .prepare(ident.includes("@") ? "SELECT id, email, password_hash FROM users WHERE email = ?" : "SELECT id, email, password_hash FROM users WHERE username = ? COLLATE NOCASE")
    .get(ident) as { id: number; email: string; password_hash: string } | undefined;
  // Failures are counted per account (its email), so the two ways in share one limit; unknown names are counted as typed.
  const key = row?.email ?? ident;
  if (recentFailures(db, key, now) >= MAX_FAILURES || inFlight >= MAX_CONCURRENT_LOGINS) return { ok: false, reason: "throttled" };
  if (ip) {
    const n = (db.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND at > ?").get(ip, now.getTime() - WINDOW_MS) as { n: number }).n;
    if (n >= MAX_FAILURES_PER_IP) return { ok: false, reason: "throttled" };
  }

  db.prepare("DELETE FROM login_failures WHERE at < ?").run(now.getTime() - WINDOW_MS);
  db.prepare("INSERT INTO login_failures (email, at, ip) VALUES (?, ?, ?)").run(key, now.getTime(), ip);

  inFlight++;
  let good: boolean;
  try {
    good = (await verifyPasswordAsync(password.slice(0, 1024), row?.password_hash ?? DUMMY_HASH)) && !!row;
  } finally {
    inFlight--;
  }
  if (!good || !row) return { ok: false, reason: "invalid" };
  db.prepare("DELETE FROM login_failures WHERE email = ?").run(key);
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
      `SELECT u.id, u.email, u.username, u.name, u.is_admin, u.terms_accepted_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(sha256(token), now.toISOString()) as { id: number; email: string; username: string; name: string; is_admin: number; terms_accepted_at: string | null } | undefined;
  return row ? { id: row.id, email: row.email, username: row.username, name: row.name, is_admin: !!row.is_admin, terms_accepted: !!row.terms_accepted_at } : null;
}

export function endSession(db: DatabaseSync, token: string | undefined): void {
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

/** Records that the person confirmed they are 21 or older and accepted the terms. Idempotent. */
export function acceptTerms(db: DatabaseSync, userId: number, now: Date): void {
  db.prepare("UPDATE users SET terms_accepted_at = ? WHERE id = ? AND terms_accepted_at IS NULL").run(now.toISOString(), userId);
}

export type EmailMode = "instant" | "daily" | "off";
export const EMAIL_MODES: readonly EmailMode[] = ["instant", "daily", "off"];

export function getEmailMode(db: DatabaseSync, userId: number): EmailMode {
  const r = db.prepare("SELECT email_mode FROM users WHERE id = ?").get(userId) as { email_mode: EmailMode } | undefined;
  return r?.email_mode ?? "instant";
}

export function setEmailMode(db: DatabaseSync, userId: number, mode: string): void {
  if (!EMAIL_MODES.includes(mode as EmailMode)) throw new Error("Choose instant, daily or off.");
  db.prepare("UPDATE users SET email_mode = ? WHERE id = ?").run(mode, userId);
}

export interface UserListing extends User {
  created_at: string;
  email_mode: EmailMode;
  watches: number;
  sessions: number;
}

export function listUsers(db: DatabaseSync): UserListing[] {
  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.name, u.is_admin, u.created_at, u.email_mode,
         (SELECT COUNT(*) FROM watches w WHERE w.user_id = u.id) AS watches,
         (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS sessions
       FROM users u ORDER BY u.created_at, u.id`,
    )
    .all() as unknown as (Omit<UserListing, "is_admin"> & { is_admin: number })[];
  return rows.map((r) => ({ ...r, is_admin: !!r.is_admin }));
}

/** A readable one-time password: easy to read out or paste, never reused. */
export function temporaryPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(16);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
  return `${chars.slice(0, 5).join("")}-${chars.slice(5, 10).join("")}-${chars.slice(10, 15).join("")}`;
}

/** Removes a user and everything of theirs (watches, alerts, sessions). Refuses to remove yourself or the last admin. */
export function removeUser(db: DatabaseSync, actingUserId: number, userId: number): void {
  if (actingUserId === userId) throw new Error("You can't remove your own account.");
  const u = db.prepare("SELECT id, is_admin FROM users WHERE id = ?").get(userId) as { id: number; is_admin: number } | undefined;
  if (!u) throw new Error("That user no longer exists.");
  if (u.is_admin) {
    const admins = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1").get() as { n: number }).n;
    if (admins <= 1) throw new Error("There must be at least one admin.");
  }
  db.prepare("DELETE FROM users WHERE id = ?").run(userId);
}

/** Admin password reset: returns the new temporary password. Signs the user out everywhere. */
export function resetPasswordById(db: DatabaseSync, userId: number): { email: string; password: string } {
  const u = db.prepare("SELECT email FROM users WHERE id = ?").get(userId) as { email: string } | undefined;
  if (!u) throw new Error("That user no longer exists.");
  const password = temporaryPassword();
  resetPassword(db, u.email, password);
  return { email: u.email, password };
}

/**
 * Lets a signed-in person set their own password. The current password must match, and wrong guesses
 * count toward the same lockout as sign-in. Every session is ended; the caller starts a fresh one.
 */
export async function changePassword(db: DatabaseSync, userId: number, current: string, next: string, now: Date): Promise<{ token: string; expires: Date }> {
  const row = db.prepare("SELECT email, password_hash FROM users WHERE id = ?").get(userId) as { email: string; password_hash: string } | undefined;
  if (!row) throw new Error("That account no longer exists.");
  if (recentFailures(db, row.email, now) >= MAX_FAILURES) throw new Error("Too many wrong attempts. Try again in a few minutes.");
  const newHash = hashPassword(next); // throws if too short
  db.prepare("INSERT INTO login_failures (email, at, ip) VALUES (?, ?, NULL)").run(row.email, now.getTime());
  if (!(await verifyPasswordAsync(current.slice(0, 1024), row.password_hash))) throw new Error("The current password is wrong.");
  db.prepare("DELETE FROM login_failures WHERE email = ?").run(row.email);
  db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(newHash, userId);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  return startSession(db, userId, now);
}
