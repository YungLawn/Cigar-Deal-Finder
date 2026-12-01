import { test } from "node:test";
import assert from "node:assert/strict";
import { openMemoryDb } from "../db";
import { approveSender, blockSender, domainOf, guessRetailerName, registrableGuess, resolveSender } from "./senders";

test("domainOf and name guessing", () => {
  assert.equal(domainOf("News@E.Retailer.com"), "e.retailer.com");
  assert.equal(domainOf("Retailer <news@e.retailer.com>"), "e.retailer.com");
  assert.equal(registrableGuess("e.retailer.com"), "retailer.com");
  assert.equal(guessRetailerName("e.cigarpage.com"), "Cigarpage");
});

test("unknown senders become pending; approval covers subdomains", () => {
  const db = openMemoryDb();
  assert.deepEqual(resolveSender(db, "e.retailer.com"), { status: "pending", retailer: null });

  approveSender(db, "retailer.com", "Retailer Co");
  assert.deepEqual(resolveSender(db, "e.retailer.com"), { status: "approved", retailer: "Retailer Co" });
  assert.deepEqual(resolveSender(db, "retailer.com"), { status: "approved", retailer: "Retailer Co" });
  assert.equal(resolveSender(db, "notretailer.com").status, "pending", "a different domain must not match by suffix text alone");
  assert.equal(resolveSender(db, "retailer.com.evil.example").status, "pending");
});

test("approving the parent domain clears pending subdomain entries (they must not shadow the approval)", () => {
  const db = openMemoryDb();
  resolveSender(db, "e.retailer.com"); // recorded as pending
  approveSender(db, "retailer.com", "Retailer Co");
  assert.equal(resolveSender(db, "e.retailer.com").status, "approved");
  const pending = db.prepare("SELECT COUNT(*) AS n FROM senders WHERE status = 'pending'").get() as { n: number };
  assert.equal(pending.n, 0);
});

test("the most specific entry wins, so one subdomain can be blocked", () => {
  const db = openMemoryDb();
  approveSender(db, "retailer.com", "Retailer Co");
  blockSender(db, "promo.retailer.com");
  assert.equal(resolveSender(db, "promo.retailer.com").status, "blocked");
  assert.equal(resolveSender(db, "e.retailer.com").status, "approved");
});
