import { test } from "node:test";
import assert from "node:assert/strict";
import { senderAuthenticated } from "./auth";

// Header text is SYNTHETIC, written to the Authentication-Results format (RFC 8601) that
// Gmail uses. Real headers from the real inbox have not been seen yet.
const good =
  "Authentication-Results: mx.google.com;\r\n       dkim=pass header.i=@e.retailer.com header.s=s1 header.b=abc;\r\n       spf=pass smtp.mailfrom=bounce@e.retailer.com;\r\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=retailer.com";

test("accepts a DMARC pass from Gmail's servers", () => {
  assert.ok(senderAuthenticated([good], "retailer.com"));
});

test("accepts an aligned DKIM pass without DMARC", () => {
  const h = "Authentication-Results: mx.google.com; dkim=pass header.i=@retailer.com header.s=x; spf=neutral smtp.mailfrom=a@b.c";
  assert.ok(senderAuthenticated([h], "e.retailer.com"));
});

test("rejects a DKIM pass signed by an unrelated domain", () => {
  const h = "Authentication-Results: mx.google.com; dkim=pass header.i=@spammer.example header.s=x; spf=pass smtp.mailfrom=a@spammer.example";
  assert.ok(!senderAuthenticated([h], "retailer.com"));
});

test("rejects SPF-only and failed results", () => {
  assert.ok(!senderAuthenticated(["Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=a@retailer.com"], "retailer.com"));
  assert.ok(!senderAuthenticated(["Authentication-Results: mx.google.com; dkim=fail header.i=@retailer.com; dmarc=fail header.from=retailer.com"], "retailer.com"));
});

test("ignores a forged header from a different authserv-id", () => {
  const forged = "Authentication-Results: evil.example; dmarc=pass header.from=retailer.com";
  assert.ok(!senderAuthenticated([forged], "retailer.com"));
});

test("only the topmost trusted header counts, so a forged copy below it can't override Gmail's verdict", () => {
  const real = "Authentication-Results: mx.google.com; dkim=fail header.i=@retailer.com; dmarc=fail header.from=retailer.com";
  const forgedBelow = "Authentication-Results: mx.google.com; dmarc=pass header.from=retailer.com";
  assert.ok(!senderAuthenticated([real, forgedBelow], "retailer.com"));
});

test("no header means not authenticated", () => {
  assert.ok(!senderAuthenticated([], "retailer.com"));
});
