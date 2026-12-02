import { test } from "node:test";
import assert from "node:assert/strict";
import { referenceLookup } from "./live";

test("web lookups of wrappers are off unless explicitly turned on", () => {
  process.env.ANTHROPIC_API_KEY ||= "test-key";
  assert.equal(referenceLookup({}), null);
  assert.equal(referenceLookup({ REFERENCE_LOOKUP: "off" }), null);
  assert.equal(referenceLookup({ REFERENCE_LOOKUP: "" }), null);
  assert.equal(typeof referenceLookup({ REFERENCE_LOOKUP: "on" }), "function");
});
