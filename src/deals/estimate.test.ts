import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { estimateEnd, loadEndStats } from "./estimate";
import { describeEnd } from "../lib/ends";

const TZ = "America/New_York";
const NOW = new Date("2026-11-30T17:00:00Z");

function dealsDb(rows: { retailer: string; first: string; last: string; ends: string | null }[]) {
  const db = openMemoryDb();
  db.prepare("INSERT INTO messages (message_id, sender_domain, from_addr, subject, received_at, auth_ok, status) VALUES ('m1','r.com','a@r.com','s','t',1,'extracted')").run();
  const ins = db.prepare(
    `INSERT INTO deals (retailer, message_id, title, kind, sale_price_cents, search_text, dedupe_key, first_seen_at, last_seen_at, expires_at)
     VALUES (?, 1, ?, 'cigar', 1000, ' x ', ?, ?, ?, ?)`,
  );
  rows.forEach((r, i) => ins.run(r.retailer, `deal ${i}`, `k${i}`, `${r.first}T15:00:00Z`, `${r.last}T15:00:00Z`, r.ends));
  return db;
}

const statedA = [
  { retailer: "A", first: "2026-10-01", last: "2026-10-03", ends: "2026-10-04" }, // 3 days
  { retailer: "A", first: "2026-10-10", last: "2026-10-12", ends: "2026-10-14" }, // 4
  { retailer: "A", first: "2026-10-20", last: "2026-10-22", ends: "2026-10-27" }, // 7
];

test("learns a retailer's typical run from stated end dates; thin retailers fall back to everyone", () => {
  const db = dealsDb([...statedA, { retailer: "B", first: "2026-10-01", last: "2026-10-01", ends: "2026-10-02" }]);
  const s = loadEndStats(db, NOW, TZ);
  assert.deepEqual(s.byRetailer.get("A"), { days: 4, n: 3, basis: "stated", scope: "retailer" });
  assert.equal(s.byRetailer.has("B"), false, "one sample isn't enough for B");
  assert.deepEqual(s.overall, { days: 4, n: 4, basis: "stated", scope: "all" });
  assert.deepEqual(s.rows.map((r) => [r.retailer, r.stated, r.days]), [["A", 3, 4], ["B", 1, null]]);
});

test("with few stated dates, deals that simply stopped appearing count as history", () => {
  const stopped = (first: string, last: string) => ({ retailer: "C", first, last, ends: null });
  const db = dealsDb([
    stopped("2026-10-01", "2026-10-03"), // ran at least 2 days
    stopped("2026-10-05", "2026-10-09"), // 4
    stopped("2026-10-10", "2026-10-11"), // 1
    stopped("2026-10-12", "2026-10-18"), // 6
    stopped("2026-10-20", "2026-10-22"), // 2
    stopped("2026-11-25", "2026-11-29"), // still recent: says nothing about how long it ran
  ]);
  const s = loadEndStats(db, NOW, TZ);
  assert.deepEqual(s.byRetailer.get("C"), { days: 2, n: 5, basis: "history", scope: "retailer" });
});

test("estimate: first day + typical run, never earlier than the last day it was advertised", () => {
  const stats = loadEndStats(dealsDb(statedA), NOW, TZ);
  const d = (first: string, last: string, expires_at: string | null = null) => ({ retailer: "A", first_seen_at: `${first}T15:00:00Z`, last_seen_at: `${last}T15:00:00Z`, expires_at });
  assert.equal(estimateEnd(d("2026-11-30", "2026-11-30"), stats, TZ)?.date, "2026-12-04");
  assert.equal(estimateEnd(d("2026-11-20", "2026-11-29"), stats, TZ)?.date, "2026-11-29", "still advertised after the typical run");
  assert.equal(estimateEnd(d("2026-11-30", "2026-11-30", "2026-12-02"), stats, TZ), null, "a stated end date always wins");
  assert.equal(estimateEnd({ ...d("2026-11-30", "2026-11-30"), retailer: "Z" }, stats, TZ)?.stats.scope, "all", "unknown retailer uses the overall figure");
  assert.equal(estimateEnd(d("2026-11-30", "2026-11-30"), loadEndStats(openMemoryDb(), NOW, TZ), TZ), null, "no history, no estimate");
});

test("estimates are labelled as estimates, with what they're based on", () => {
  const stats = loadEndStats(dealsDb(statedA), NOW, TZ);
  const base = { expires_at: null, ends_text: null, mail_count: 1 };
  const show = (first: string, last: string, now = NOW) => {
    const d = { ...base, retailer: "A", first_seen_at: `${first}T15:00:00Z`, last_seen_at: `${last}T15:00:00Z` };
    return describeEnd(d, now, TZ, 14, estimateEnd(d, stats, TZ));
  };
  const e = show("2026-11-30", "2026-11-30");
  assert.equal(e.label, "Likely ends ~Fri, Dec 4");
  assert.equal(e.tone, "estimate");
  assert.match(e.detail, /Estimate from 3 past A deals \(typically ~4 days\); the email gave no end date/);
  assert.equal(show("2026-11-26", "2026-11-29").label, "Likely ends today");
  assert.equal(show("2026-11-27", "2026-11-29").label, "Likely ends tomorrow");
  const over = show("2026-11-20", "2026-11-23");
  assert.equal(over.label, "Probably over");
  assert.equal(over.tone, "ended");
  assert.match(over.detail, /Last advertised Mon, Nov 23/);
});
