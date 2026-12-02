/**
 * A small in-memory limiter: at most `limit` requests per key in each one-minute window.
 * It resets when the server restarts, which is fine for slowing down a runaway script or scan.
 */
const WINDOW_MS = 60_000;
const MAX_KEYS = 10_000;
const hits = new Map<string, { windowStart: number; count: number }>();

export function allowRequest(key: string, limit: number, now: number = Date.now()): boolean {
  if (!(limit > 0)) return true; // 0 or unset means off
  const cur = hits.get(key);
  if (!cur || now - cur.windowStart >= WINDOW_MS) {
    if (hits.size >= MAX_KEYS) {
      for (const [k, v] of hits) if (now - v.windowStart >= WINDOW_MS) hits.delete(k);
      if (hits.size >= MAX_KEYS) hits.clear(); // under a flood of addresses, forget rather than grow
    }
    hits.set(key, { windowStart: now, count: 1 });
    return true;
  }
  cur.count++;
  return cur.count <= limit;
}

export function resetRateLimits(): void {
  hits.clear();
}

/** Requests per minute allowed from one address; RATE_LIMIT_PER_MINUTE=0 turns it off. */
export function rateLimitPerMinute(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.RATE_LIMIT_PER_MINUTE);
  return env.RATE_LIMIT_PER_MINUTE !== undefined && env.RATE_LIMIT_PER_MINUTE !== "" && Number.isFinite(n) && n >= 0 ? n : 300;
}
