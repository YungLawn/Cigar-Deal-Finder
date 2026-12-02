import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { hashPassword, verifyPassword } from "./password";
import { createUser, endSession, login, resetPassword, userForToken } from "./service";

const NOW = new Date("2026-11-30T12:00:00Z");
const PW = "correct horse battery";

test("password hashing: verifies, salts, rejects wrong/short/garbage", () => {
  const h = hashPassword(PW);
  assert.match(h, /^scrypt\$32768\$8\$1\$/);
  assert.equal(verifyPassword(PW, h), true);
  assert.equal(verifyPassword(PW + "x", h), false);
  assert.notEqual(hashPassword(PW), h, "salted");
  assert.throws(() => hashPassword("short"), /at least 10/);
  assert.equal(verifyPassword(PW, "garbage"), false);
  assert.equal(verifyPassword(PW, "scrypt$1$1$1$a$b"), false);
});

test("create user, log in, session lookup and logout", async () => {
  const db = openMemoryDb();
  const id = createUser(db, { email: " Me@Example.com ", name: "Me", password: PW, isAdmin: true }, NOW);
  assert.throws(() => createUser(db, { email: "me@example.com", name: "Dup", password: PW }, NOW), /already exists/);
  assert.throws(() => createUser(db, { email: "nope", name: "X", password: PW }, NOW), /email address/);

  const r = await login(db, "ME@example.com", PW, NOW);
  assert.ok(r.ok);
  const u = userForToken(db, r.token, NOW);
  assert.deepEqual(u, { id, email: "me@example.com", name: "Me", is_admin: true, terms_accepted: false });

  const stored = db.prepare("SELECT token_hash FROM sessions").get() as { token_hash: string };
  assert.notEqual(stored.token_hash, r.token, "only a hash is stored");

  assert.equal(userForToken(db, r.token, new Date(NOW.getTime() + 31 * 86_400_000)), null, "expires");
  assert.equal(userForToken(db, undefined, NOW), null);
  assert.equal(userForToken(db, "forged", NOW), null);

  endSession(db, r.token);
  assert.equal(userForToken(db, r.token, NOW), null);
});

test("wrong password and unknown user look the same; 5 failures lock for 15 minutes", async () => {
  const db = openMemoryDb();
  createUser(db, { email: "a@x.com", name: "A", password: PW }, NOW);
  assert.deepEqual(await login(db, "a@x.com", "wrong-password!", NOW), { ok: false, reason: "invalid" });
  assert.deepEqual(await login(db, "ghost@x.com", "wrong-password!", NOW), { ok: false, reason: "invalid" });

  for (let i = 0; i < 4; i++) await login(db, "a@x.com", "wrong-password!", NOW);
  assert.deepEqual(await login(db, "a@x.com", PW, NOW), { ok: false, reason: "throttled" }, "even the right password is refused while locked");

  const later = new Date(NOW.getTime() + 16 * 60_000);
  assert.ok((await login(db, "a@x.com", PW, later)).ok);
  // success clears the counter
  for (let i = 0; i < 4; i++) await login(db, "a@x.com", "wrong-password!", later);
  assert.ok((await login(db, "a@x.com", PW, later)).ok);
});

test("failed-login records age out and are cleared on success; they don't pile up", async () => {
  const db = openMemoryDb();
  createUser(db, { email: "a@x.com", name: "A", password: PW }, NOW);
  for (let i = 0; i < 30; i++) await login(db, `ghost${i}@x.com`, "wrong-password!", NOW);
  const count = () => (db.prepare("SELECT COUNT(*) n FROM login_failures").get() as { n: number }).n;
  assert.equal(count(), 30);
  const later = new Date(NOW.getTime() + 16 * 60_000);
  await login(db, "ghost@x.com", "wrong-password!", later); // any failure prunes expired rows
  assert.equal(count(), 1);
  await login(db, "a@x.com", "wrong-password!", later);
  assert.ok((await login(db, "a@x.com", PW, later)).ok);
  assert.equal(count(), 1, "success clears that user's failures");
});

test("simultaneous guesses can't get past the limit, and a flood is turned away", async () => {
  const db = openMemoryDb();
  createUser(db, { email: "a@x.com", name: "A", password: PW }, NOW);
  const results = await Promise.all(Array.from({ length: 20 }, () => login(db, "a@x.com", "wrong-password!", NOW)));
  assert.equal(results.filter((r) => !r.ok && r.reason === "invalid").length, 4, "only 4 are actually checked at once");
  assert.equal(results.filter((r) => !r.ok && r.reason === "throttled").length, 16, "the rest are turned away without hashing");
  assert.ok((await login(db, "a@x.com", PW, NOW)).ok, "turned-away attempts don't count against the account");
});

test("resetting a password signs out old sessions, clears lockout, and rejects unknown users", async () => {
  const db = openMemoryDb();
  createUser(db, { email: "a@x.com", name: "A", password: PW }, NOW);
  const r = await login(db, "a@x.com", PW, NOW);
  assert.ok(r.ok);
  for (let i = 0; i < 5; i++) await login(db, "a@x.com", "wrong-password!", NOW);
  assert.deepEqual(await login(db, "a@x.com", PW, NOW), { ok: false, reason: "throttled" });
  resetPassword(db, " A@X.com ", "a-brand-new-password");
  assert.equal(userForToken(db, r.ok ? r.token : undefined, NOW), null, "old session ended");
  assert.equal((await login(db, "a@x.com", PW, NOW)).ok, false, "old password no longer works");
  assert.ok((await login(db, "a@x.com", "a-brand-new-password", NOW)).ok);
  assert.throws(() => resetPassword(db, "ghost@x.com", "a-brand-new-password"), /No user/);
  assert.throws(() => resetPassword(db, "a@x.com", "short"), /at least/);
});

test("per-address login limit: one address guessing many emails is stopped, others are not", async () => {
  const db = openMemoryDb();
  createUser(db, { email: "a@x.com", name: "A", password: PW }, NOW);
  for (let i = 0; i < 20; i++) await login(db, `ghost${i}@x.com`, "wrong-password!", NOW, "203.0.113.9");
  assert.deepEqual(await login(db, "a@x.com", PW, NOW, "203.0.113.9"), { ok: false, reason: "throttled" });
  assert.ok((await login(db, "a@x.com", PW, NOW, "198.51.100.4")).ok, "a different address is unaffected");
  assert.ok((await login(db, "a@x.com", PW, NOW)).ok, "no address known: only the per-email limit applies");
});

test("clientIp only trusts the configured header", async () => {
  const { clientIp } = await import("../lib/config");
  const h: Record<string, string> = { "x-forwarded-for": "1.2.3.4, 5.6.7.8", "cf-connecting-ip": "9.9.9.9" };
  const get = (n: string) => h[n] ?? null;
  assert.equal(clientIp(get, {}), null, "unset: ignore client-supplied headers");
  assert.equal(clientIp(get, { CLIENT_IP_HEADER: "cf-connecting-ip" }), "9.9.9.9");
  assert.equal(clientIp(get, { CLIENT_IP_HEADER: "X-Forwarded-For" }), "5.6.7.8", "last hop, added by our own proxy");
  assert.equal(clientIp(() => "<script>", { CLIENT_IP_HEADER: "x" }), null);
});
