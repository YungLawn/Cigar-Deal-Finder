import { test } from "node:test";
import assert from "node:assert/strict";
import { describeEnd } from "./ends";
import { addDays, dayDiff, localDate } from "./dates";

const TZ = "America/New_York";
const base = { ends_text: null, first_seen_at: "2026-11-28T15:00:00Z", last_seen_at: "2026-11-30T15:00:00Z", mail_count: 1 };

test("local date uses the app timezone, not UTC", () => {
  // 9pm on Nov 30 in New York is already Dec 1 in UTC
  const t = new Date("2026-12-01T02:00:00Z");
  assert.equal(localDate(t, TZ), "2026-11-30");
  assert.equal(localDate(t, "UTC"), "2026-12-01");
  assert.equal(localDate(t, "Not/AZone".replace("Not/AZone", TZ)), "2026-11-30");
  assert.equal(dayDiff("2026-11-30", "2026-12-03"), 3);
  assert.equal(addDays("2026-11-30", 2), "2026-12-02");
});

test("stated end dates: today, tomorrow, soon, later, ended", () => {
  const now = new Date("2026-12-01T02:00:00Z"); // Nov 30, 9pm in New York
  const d = (expires_at: string) => describeEnd({ ...base, expires_at }, now, TZ);
  assert.equal(d("2026-11-30").label, "Ends today");
  assert.equal(d("2026-11-30").tone, "urgent");
  assert.equal(d("2026-12-01").label, "Ends tomorrow");
  assert.deepEqual([d("2026-12-03").label, d("2026-12-03").tone], ["Ends in 3 days", "soon"]);
  assert.deepEqual([d("2026-12-10").label, d("2026-12-10").tone], ["Ends in 10 days", "ok"]);
  assert.deepEqual([d("2026-11-29").label, d("2026-11-29").tone], ["Ended 1 day ago", "ended"]);
  assert.equal(d("2026-12-01").detail, "Tue, Dec 1");
});

test("the email's own wording is shown next to the date", () => {
  const e = describeEnd({ ...base, expires_at: "2026-12-01", ends_text: "closes tomorrow morning" }, new Date("2026-11-30T15:00:00Z"), TZ);
  assert.equal(e.detail, "Tue, Dec 1 “closes tomorrow morning”");
});

test("no stated end: we say so, and only report when it was last advertised", () => {
  const now = new Date("2026-11-30T20:00:00Z");
  const e = describeEnd({ ...base, expires_at: null, mail_count: 3 }, now, TZ);
  assert.equal(e.label, "End date not stated");
  assert.equal(e.tone, "unknown");
  assert.match(e.detail, /in 3 emails, most recently today/);
  const old = describeEnd({ ...base, expires_at: null, last_seen_at: "2026-11-01T12:00:00Z" }, now, TZ);
  assert.equal(old.label, "Probably over");
  assert.match(old.detail, /last advertised Sun, Nov 1/);
});

test("a deal marked over by an admin reads Ended, unless a stated end date had already passed", () => {
  const now = new Date("2026-12-04T15:00:00Z");
  const e = describeEnd({ ...base, expires_at: null, ended_on: "2026-12-03" }, now, TZ);
  assert.deepEqual([e.label, e.tone], ["Ended", "ended"]);
  assert.match(e.detail, /Marked over Thu, Dec 3; the exact end date is unknown/);
  assert.equal(describeEnd({ ...base, expires_at: "2026-12-10", ended_on: "2026-12-03" }, now, TZ).label, "Ended", "gone before its stated date");
  assert.equal(describeEnd({ ...base, expires_at: "2026-12-01", ended_on: "2026-12-03" }, now, TZ).label, "Ended 3 days ago", "the stated date is the better record");
});
