import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { cueEnd, estimateEnd, loadEndStats } from "./estimate";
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
  assert.deepEqual(s.byRetailer.get("A"), { days: 4, low: 3, high: 7, n: 3, basis: "stated", scope: "retailer" });
  assert.equal(s.byRetailer.has("B"), false, "one sample isn't enough for B");
  assert.deepEqual(s.overall, { days: 4, low: 1, high: 7, n: 4, basis: "stated", scope: "all" });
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
  assert.deepEqual(s.byRetailer.get("C"), { days: 2, low: 2, high: 4, n: 5, basis: "history", scope: "retailer" });
});

test("estimate: first day + typical run, never earlier than the last day it was advertised", () => {
  const stats = loadEndStats(dealsDb(statedA), NOW, TZ);
  const d = (first: string, last: string, expires_at: string | null = null) => ({ retailer: "A", first_seen_at: `${first}T15:00:00Z`, last_seen_at: `${last}T15:00:00Z`, expires_at });
  assert.equal(estimateEnd(d("2026-11-30", "2026-11-30"), stats, TZ)?.date, "2026-12-04");
  assert.equal(estimateEnd(d("2026-11-20", "2026-11-29"), stats, TZ)?.date, "2026-11-29", "still advertised after the typical run");
  assert.equal(estimateEnd(d("2026-11-30", "2026-11-30", "2026-12-02"), stats, TZ), null, "a stated end date always wins");
  assert.equal(estimateEnd({ ...d("2026-11-30", "2026-11-30"), retailer: "Z" }, stats, TZ), null, "a shop with no history of its own gets no estimate, not other shops' average");
  assert.equal(estimateEnd({ ...d("2026-11-30", "2026-11-30"), retailer: "Z", title: "Flash sale" }, stats, TZ)?.cue, "Flash sale", "its own email's wording still counts");
  assert.equal(estimateEnd(d("2026-11-30", "2026-11-30"), loadEndStats(openMemoryDb(), NOW, TZ), TZ), null, "no history, no estimate");
});

test("estimates are labelled as estimates, with what they're based on", () => {
  const stats = loadEndStats(dealsDb(statedA), NOW, TZ);
  const base = { expires_at: null, ends_text: null, mail_count: 1 };
  const show = (first: string, last: string, now = NOW) => {
    const d = { ...base, retailer: "A", first_seen_at: `${first}T15:00:00Z`, last_seen_at: `${last}T15:00:00Z` };
    return describeEnd(d, now, TZ, 14, estimateEnd(d, stats, TZ));
  };
  // Past runs of 3, 4 and 7 days: a window, not one confident day.
  const e = show("2026-11-30", "2026-11-30");
  assert.equal(e.label, "Likely ends Dec 3–7");
  assert.equal(e.tone, "estimate");
  assert.match(e.detail, /Estimate from 3 past A deals \(most ran 3–7 days, typically ~4\); the email gave no end date/);
  assert.equal(show("2026-11-25", "2026-11-25", new Date("2026-11-26T17:00:00Z")).label, "Likely ends Nov 28–Dec 2", "across a month");
  assert.equal(show("2026-11-26", "2026-11-29").label, "Could end any day, likely by Dec 3", "inside the window");
  assert.equal(show("2026-11-23", "2026-11-23").label, "Likely ends today", "last day of the window");
  const over = show("2026-11-20", "2026-11-23");
  assert.equal(over.label, "Probably over");
  assert.equal(over.tone, "ended");
  assert.match(over.detail, /Last advertised Mon, Nov 23/);
});

test("a retailer whose deals all run the same length gets a single day", () => {
  const four = ["2026-10-01", "2026-10-08", "2026-10-15"].map((first) => ({ retailer: "A", first, last: first, ends: new Date(Date.parse(first) + 4 * 86_400_000).toISOString().slice(0, 10) }));
  const stats = loadEndStats(dealsDb(four), NOW, TZ);
  const d = (first: string) => ({ retailer: "A", first_seen_at: `${first}T15:00:00Z`, last_seen_at: `${first}T15:00:00Z`, expires_at: null, ends_text: null, mail_count: 1 });
  const show = (first: string) => describeEnd(d(first), NOW, TZ, 14, estimateEnd(d(first), stats, TZ));
  assert.equal(show("2026-11-30").label, "Likely ends ~Fri, Dec 4");
  assert.match(show("2026-11-30").detail, /\(typically ~4 days\)/);
  assert.equal(show("2026-11-26").label, "Likely ends today");
  assert.equal(show("2026-11-27").label, "Likely ends tomorrow");
});

test("a sale's stated length sets the end date, ahead of the retailer's average", () => {
  const at = (first: string, title: string, conditions: string | null = null) => cueEnd({ first_seen_at: `${first}T15:00:00Z`, title, conditions }, TZ);
  assert.deepEqual(at("2026-12-01", "Nub and Cain Box-Pressed full range", "starting at 63% off: 24 hour sale"), { date: "2026-12-02", phrase: "24 hour sale" });
  assert.equal(at("2026-12-01", "Flash deal", "48-hour special")?.date, "2026-12-03");
  assert.equal(at("2026-12-01", "Sale", "for the next 72 hours")?.date, "2026-12-04");
  assert.equal(at("2026-12-01", "Big deal", "today only")?.date, "2026-12-01");
  assert.equal(at("2026-12-01", "Humidors", "flash sale on humidors")?.date, "2026-12-02");
  assert.equal(at("2026-12-01", "Cigars", "ships within 24 hours"), null, "shipping speed isn't a sale length");
  assert.equal(at("2026-12-01", "Plain sale", "20% off"), null);
  // Holiday names and "weekend" describe the sale, not its end: a real "Cyber Monday clearance" kept running all week.
  assert.equal(at("2026-12-01", "Mazo Clearance - up to 90% off", "Cyber Monday clearance: dozens of brands"), null);
  assert.equal(at("2026-11-28", "Black Friday Sampler Blowouts", "Up to 79% off Black Friday weekend sale"), null);
  assert.equal(at("2026-12-02", "Humidor sale", "this weekend"), null);
});

test("estimates from wording are labelled with the phrase, never end before the deal was last advertised, and work without history", () => {
  const stats = loadEndStats(dealsDb(statedA), NOW, TZ); // typical run 4 days
  const d = (first: string, last: string, conditions: string) => ({ retailer: "A", first_seen_at: `${first}T15:00:00Z`, last_seen_at: `${last}T15:00:00Z`, expires_at: null, ends_text: null, mail_count: 1, title: "Sale", conditions });
  const x = d("2026-11-30", "2026-11-30", "24 hour sale");
  assert.equal(estimateEnd(x, stats, TZ)?.date, "2026-12-01", "not first + 4 days");
  const info = describeEnd(x, NOW, TZ, 14, estimateEnd(x, stats, TZ));
  assert.equal(info.label, "Likely ends tomorrow");
  assert.match(info.detail, /Estimate from “24 hour sale” in the email; it gave no end date/);
  const done = d("2026-11-27", "2026-11-30", "48 hour sale");
  assert.equal(estimateEnd(done, stats, TZ)?.date, "2026-11-30", "ended Nov 29 by its wording, but it was advertised on the 30th");
  const over = describeEnd(done, new Date("2026-12-03T17:00:00Z"), TZ, 14, estimateEnd(done, stats, TZ));
  assert.equal(over.label, "Probably over");
  const mazo = d("2026-12-01", "2026-12-03", "Cyber Monday clearance: dozens of brands");
  assert.equal(estimateEnd(mazo, stats, TZ)?.cue, undefined, "a holiday name doesn't end the sale; the retailer's average applies");
  const empty = loadEndStats(openMemoryDb(), NOW, TZ);
  assert.equal(estimateEnd(x, empty, TZ)?.date, "2026-12-01", "wording alone is enough");
  assert.equal(estimateEnd(x, empty, TZ)?.stats, null);
  assert.equal(estimateEnd({ ...x, expires_at: "2026-12-09" }, stats, TZ), null, "a stated end date still wins");
});

test("a monthly offer runs to the end of its month", () => {
  const at = (first: string, title: string, conditions: string | null = null) => cueEnd({ first_seen_at: `${first}T15:00:00Z`, title, conditions }, TZ);
  assert.deepEqual(at("2026-12-01", "Sammy's Sampler of the Month: December Selection 2026"), { date: "2026-12-31", phrase: "Sampler of the Month" });
  assert.equal(at("2026-11-28", "Sammy's Sampler of the Month: December Selection 2026")?.date, "2026-12-31", "announced late in November for December");
  assert.equal(at("2026-12-29", "Cigar of the Month: January pick")?.date, "2027-01-31", "next month, across the year");
  assert.equal(at("2026-02-10", "Cigar of the Month")?.date, "2026-02-28", "no month named: the month it was first seen");
  assert.equal(at("2026-05-04", "Monthly special: you may like these")?.date, "2026-05-31");
  assert.equal(at("2026-12-05", "Deal of the Month", "as seen in March")?.date, "2026-12-31", "a month far away is ignored");
  assert.equal(at("2026-12-05", "Humidors", "this month only")?.phrase, "this month only");
  assert.equal(at("2026-12-05", "Monthly payment plans available"), null, "monthly on its own isn't an offer length");
  // It beats the retailer's average and reads as a single date.
  const stats = loadEndStats(dealsDb(statedA), NOW, TZ);
  const d = { retailer: "A", first_seen_at: "2026-11-30T15:00:00Z", last_seen_at: "2026-11-30T15:00:00Z", expires_at: null, ends_text: null, mail_count: 1, title: "Sammy's Sampler of the Month: December Selection 2026" };
  const e = describeEnd(d, NOW, TZ, 14, estimateEnd(d, stats, TZ));
  assert.equal(e.label, "Likely ends ~Thu, Dec 31");
  assert.match(e.detail, /Estimate from “Sampler of the Month” in the email/);
});

test("'last call' wording counts from the email that said it", () => {
  const at = (o: { first: string; last?: string; title?: string; conditions?: string; ends_text?: string }) =>
    cueEnd({ first_seen_at: `${o.first}T15:00:00Z`, last_seen_at: `${o.last ?? o.first}T15:00:00Z`, title: o.title ?? "Sale", conditions: o.conditions ?? null, ends_text: o.ends_text ?? null }, TZ);
  assert.deepEqual(at({ first: "2026-12-01", last: "2026-12-02", ends_text: "LAST CALL" }), { date: "2026-12-03", phrase: "LAST CALL" });
  assert.equal(at({ first: "2026-11-30", last: "2026-12-03", ends_text: "Only about a day left" })?.date, "2026-12-04");
  assert.equal(at({ first: "2026-11-30", conditions: "Our Snackables deal closes tomorrow morning" })?.date, "2026-12-01");
  assert.equal(at({ first: "2026-12-01", title: "Last chance: Padron 1926" })?.date, "2026-12-02");
  assert.equal(at({ first: "2026-12-01", last: "2026-12-04", ends_text: "Final day!" })?.date, "2026-12-04");
  assert.equal(at({ first: "2026-12-01", ends_text: "Back for 24 Hours" })?.date, "2026-12-02", "the email's own end wording counts too");
  assert.equal(at({ first: "2026-12-01", title: "Days of savings", conditions: "a day to remember" }), null);
});
