import { test } from "node:test";
import assert from "node:assert/strict";
import { accountProblem, classifyFailure, PermanentExtractionError } from "./errors";

const http = (status: number, message = "x") => Object.assign(new Error(message), { status });
class APIConnectionError extends Error {}
class APIConnectionTimeoutError extends APIConnectionError {}

test("failures are sorted by whether a retry could help", () => {
  assert.equal(classifyFailure(new PermanentExtractionError("cut off")), "permanent");
  for (const s of [429, 500, 502, 503, 529, 408, 409]) assert.equal(classifyFailure(http(s)), "transient", String(s));
  assert.equal(classifyFailure(new APIConnectionError("ECONNRESET")), "transient");
  assert.equal(classifyFailure(new APIConnectionTimeoutError("timed out")), "transient");
  for (const s of [401, 402, 403, 404]) assert.equal(classifyFailure(http(s)), "account", String(s));
  assert.equal(classifyFailure(http(400, "Your credit balance is too low to access the Anthropic API")), "account");
  assert.equal(classifyFailure(http(400, "messages.0: invalid content")), "permanent");
  assert.equal(classifyFailure(http(413)), "permanent");
  assert.equal(classifyFailure(new Error("The model did not return a deals list.")), "unclear");
  assert.equal(classifyFailure("weird"), "unclear");
  assert.equal(classifyFailure(null), "unclear");
});

test("account problems are explained in plain words", () => {
  assert.match(accountProblem(http(401, "invalid x-api-key")), /ANTHROPIC_API_KEY/);
  assert.match(accountProblem(http(404, "model: nope")), /EXTRACT_MODEL/);
  assert.match(accountProblem(http(400, "credit balance is too low")), /credit or billing/);
});
