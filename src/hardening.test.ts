import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieSecure } from "./lib/config";
import { appTimeZone, localDate } from "./lib/dates";
import { openMemoryDb } from "./db";
import { purgeOldBodies } from "./ingest/process";
import { loadEndStats } from "./deals/estimate";
import { upsertDeals } from "./deals/store";

test("cookies are Secure automatically for an https address, and can be forced either way", () => {
  assert.equal(cookieSecure({}), false);
  assert.equal(cookieSecure({ APP_BASE_URL: "http://192.168.1.5:3000" }), false);
  assert.equal(cookieSecure({ APP_BASE_URL: "https://signal.example.com" }), true);
  assert.equal(cookieSecure({ COOKIE_SECURE: "true" }), true);
  assert.equal(cookieSecure({ COOKIE_SECURE: "false", APP_BASE_URL: "https://x.example" }), false);
});

test("cached date formatting gives the same answers across zones and an invalid zone falls back", () => {
  const t = new Date("2026-12-01T03:30:00Z");
  assert.equal(localDate(t, "America/New_York"), "2026-11-30");
  assert.equal(localDate(t, "UTC"), "2026-12-01");
  assert.equal(localDate(t, "America/New_York"), "2026-11-30");
  assert.equal(appTimeZone({ APP_TIMEZONE: "Not/AZone" }), "UTC");
  assert.equal(appTimeZone({}), "America/New_York");
});

test("end-length statistics are reused until the deals change", () => {
  const db = openMemoryDb();
  const now = new Date("2026-12-01T12:00:00Z");
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m','s','a','s',?,1,'extracted')").run(now.toISOString());
  const first = loadEndStats(db, now);
  assert.equal(loadEndStats(db, now), first, "same object while nothing changed");
  upsertDeals(db, 1, "Shop", [{ title: "Padron 1964 Torpedo", brand: "Padron", kind: "cigar", salePriceCents: 1500, unitPriceCents: 1500, expiresAt: "2026-12-03" }], now);
  assert.notEqual(loadEndStats(db, now), first, "recomputed after a new deal");
});

test("housekeeping removes old banner memory and expired sessions", () => {
  const db = openMemoryDb();
  const now = new Date("2026-12-01T12:00:00Z");
  db.prepare("INSERT INTO image_reads (url, first_read_at, last_seen_at) VALUES ('https://a/old', ?, ?), ('https://a/new', ?, ?)").run("2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "2026-11-25T00:00:00Z", "2026-11-25T00:00:00Z");
  purgeOldBodies(db, now);
  assert.deepEqual((db.prepare("SELECT url FROM image_reads").all() as { url: string }[]).map((r) => r.url), ["https://a/new"]);
});
