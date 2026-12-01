import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesAll, tokenize } from "./text";

test("tokenize normalizes sizes, punctuation and filler words", () => {
  assert.deepEqual(tokenize('Oliva Serie V (5" x 54) No. 4'), ["oliva", "serie", "v", "5x54", "no", "4"]);
  assert.deepEqual(tokenize("5.5 x 55"), ["5.5x55"]);
  assert.deepEqual(tokenize("Oliva Cigars"), ["oliva"]);
});

test("matchesAll requires every token; empty query matches everything", () => {
  assert.ok(matchesAll(tokenize("double robusto"), "Oliva Serie V Double Robusto 5x54"));
  assert.ok(!matchesAll(tokenize("tubos"), "Oliva Serie V Double Robusto 5x54"));
  assert.ok(matchesAll([], "anything"));
});
