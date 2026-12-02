/**
 * What a failed model call means for the email it was reading, so retries are only spent where
 * they can help (a failed attempt that reached the model can still be billed for its input).
 *  - account:   the key, billing or model setting is wrong. Nothing about the email is at fault, so
 *               the whole check stops and the email is left untouched for later.
 *  - transient: network trouble, a busy or failing service, a rate limit. Worth trying again.
 *  - permanent: the same email will fail the same way (the answer was cut off). Don't retry.
 *  - unclear:   anything else (an odd answer from the model). One more try, then give up.
 */
export type FailureKind = "account" | "transient" | "permanent" | "unclear";

/** Thrown when retrying the very same email cannot help. */
export class PermanentExtractionError extends Error {
  readonly permanent = true;
}

/** How many tries an email gets, by kind of failure. */
export const MAX_ATTEMPTS_BY_KIND = { transient: 6, unclear: 2, permanent: 1 } as const;

const BILLING = /credit balance|billing|purchase credits|usage limit|spend limit/i;

export function classifyFailure(err: unknown): FailureKind {
  if (err instanceof PermanentExtractionError) return "permanent";
  const e = err as { status?: unknown; message?: unknown; constructor?: { name?: string } } | null;
  const status = typeof e?.status === "number" ? e.status : undefined;
  const message = typeof e?.message === "string" ? e.message : "";
  const name = e?.constructor?.name ?? "";

  if (status === undefined) {
    // The SDK's connection and timeout errors carry no HTTP status.
    return /APIConnection/.test(name) ? "transient" : "unclear";
  }
  if (status === 401 || status === 402 || status === 403 || status === 404) return "account";
  if (status === 400 && BILLING.test(message)) return "account";
  if (status === 408 || status === 409 || status === 429 || status >= 500) return "transient";
  return "permanent"; // other 4xx: this request itself is the problem
}

/** A plain-language reason shown on the Senders page when a check stops early. */
export function accountProblem(err: unknown): string {
  const e = err as { status?: unknown; message?: unknown };
  const status = typeof e?.status === "number" ? e.status : 0;
  const detail = (typeof e?.message === "string" ? e.message : "").slice(0, 160);
  if (status === 404) return `Anthropic doesn't recognise the model; check EXTRACT_MODEL. (${detail})`;
  if (status === 401 || status === 403) return `Anthropic rejected the API key; check ANTHROPIC_API_KEY. (${detail})`;
  return `The Anthropic account needs attention (credit or billing). (${detail})`;
}
