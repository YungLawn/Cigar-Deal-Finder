import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";

export interface PageResult {
  status: number;
  /** Where the link ended up after redirects. */
  finalUrl: string;
  hops: number;
  contentType: string;
  html: string;
  /** Set when no page could be fetched at all (DNS failure, timeout, blocked address, too many redirects). */
  error?: string;
}

export interface FetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxHops?: number;
  userAgent?: string;
  /** For tests only: allow loopback/private addresses and any port. */
  allowPrivate?: boolean;
}

/** True for loopback, private, link-local, carrier-grade NAT, multicast and other non-public addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^(?:0{0,4}:){0,5}(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/) ?? s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return s === "::" || s === "::1" || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith("ff") || s.startsWith("64:ff9b:");
  }
  return true; // not an IP at all
}

const DEFAULT_UA = "SmokeSignalLinkCheck/1.0 (personal deal tracker; checks one link per deal)";

/**
 * Fetches one page the way a person following the link would see it, with the safety rules a
 * server needs when the URL came from an email: web ports only, no credentials in the URL, every
 * address checked when the connection is made (so redirects and DNS tricks can't reach internal
 * services), a small body, a short timeout, and no more than a few redirects. Cookies are kept
 * only for the duration of the check, because many shops set one and then redirect.
 */
export async function fetchPage(rawUrl: string, opts: FetchOptions = {}): Promise<PageResult> {
  const { timeoutMs = 10_000, maxBytes = 400_000, maxHops = 6, userAgent = DEFAULT_UA, allowPrivate = false } = opts;
  const jar = new Map<string, Map<string, string>>();
  const deadline = Date.now() + timeoutMs;
  let url = rawUrl;
  let hops = 0;

  for (;;) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return fail(url, hops, "not a valid URL");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return fail(url, hops, "not a web link");
    if (u.username || u.password) return fail(url, hops, "link contains a login");
    if (!allowPrivate && u.port && u.port !== "80" && u.port !== "443") return fail(url, hops, "unusual port");
    if (!allowPrivate && net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(u.hostname.replace(/^\[|\]$/g, ""))) return fail(url, hops, "private address");

    const remaining = deadline - Date.now();
    if (remaining <= 0) return fail(url, hops, "timed out");
    let res: RawResponse;
    try {
      res = await request(u, { userAgent, maxBytes, timeoutMs: remaining, allowPrivate, cookie: cookieHeader(jar, u.hostname) });
    } catch (e) {
      return fail(url, hops, e instanceof Error ? e.message : String(e));
    }
    storeCookies(jar, u.hostname, res.setCookie);

    if ([301, 302, 303, 307, 308].includes(res.status) && res.location) {
      if (++hops > maxHops) return fail(url, hops, "too many redirects");
      url = new URL(res.location, u).toString();
      continue;
    }
    return { status: res.status, finalUrl: u.toString(), hops, contentType: res.contentType, html: res.body };
  }
}

const fail = (url: string, hops: number, error: string): PageResult => ({ status: 0, finalUrl: url, hops, contentType: "", html: "", error });

function cookieHeader(jar: Map<string, Map<string, string>>, host: string): string | undefined {
  const c = jar.get(host);
  return c && c.size ? [...c].map(([k, v]) => `${k}=${v}`).join("; ") : undefined;
}
function storeCookies(jar: Map<string, Map<string, string>>, host: string, set: string[]) {
  for (const line of set) {
    const [pair] = line.split(";");
    const i = pair.indexOf("=");
    if (i > 0) (jar.get(host) ?? jar.set(host, new Map()).get(host)!).set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}

interface RawResponse {
  status: number;
  location?: string;
  contentType: string;
  setCookie: string[];
  body: string;
}

function request(u: URL, o: { userAgent: string; maxBytes: number; timeoutMs: number; allowPrivate: boolean; cookie?: string }): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === "https:" ? https : http;
    // Checked when the socket connects, so what is validated is exactly what is used.
    const lookup = (host: string, options: dns.LookupOptions, cb: (...args: unknown[]) => void) =>
      dns.lookup(host, { ...options, all: true }, (err, addrs) => {
        if (err) return cb(err);
        const list = addrs as dns.LookupAddress[];
        if (!o.allowPrivate && list.some((a) => isPrivateAddress(a.address))) return cb(new Error("address not allowed"));
        return options.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
      });
    const req = mod.request(
      u,
      {
        method: "GET",
        lookup: lookup as never,
        headers: { "user-agent": o.userAgent, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", "accept-encoding": "gzip, deflate", "accept-language": "en-US,en;q=0.8", ...(o.cookie && { cookie: o.cookie }) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const enc = String(res.headers["content-encoding"] ?? "");
        // The size limit counts what the page expands to, not what was sent, so a tiny compressed
        // file can't balloon in memory.
        const body: NodeJS.ReadableStream =
          enc.includes("gzip") ? res.pipe(zlib.createGunzip({ finishFlush: zlib.constants.Z_SYNC_FLUSH }))
          : enc.includes("deflate") ? res.pipe(zlib.createInflate({ finishFlush: zlib.constants.Z_SYNC_FLUSH }))
          : res;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(overall);
          req.destroy();
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location,
            contentType: String(res.headers["content-type"] ?? ""),
            setCookie: res.headers["set-cookie"] ?? [],
            body: Buffer.concat(chunks).toString("utf8"),
          });
        };
        body.on("data", (c: Buffer) => {
          chunks.push(c);
          size += c.length;
          if (size >= o.maxBytes) finish();
        });
        body.on("end", finish);
        body.on("error", finish); // a truncated or odd body: use what arrived
        res.on("error", finish);
      },
    );
    // One deadline for the whole request, not just for silence, so a server that trickles bytes can't hold a check open.
    const overall = setTimeout(() => req.destroy(new Error("timed out")), o.timeoutMs);
    req.on("close", () => clearTimeout(overall));
    req.on("error", reject);
    req.end();
  });
}
