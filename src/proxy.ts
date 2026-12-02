import { NextRequest, NextResponse } from "next/server";
import { clientIp, cookieSecure } from "./lib/config";
import { allowRequest, rateLimitPerMinute } from "./lib/ratelimit";

/**
 * Gives every page view a fresh nonce and a Content-Security-Policy that lets only the app's own
 * scripts run, so injected script tags would be blocked even if one ever got into a page.
 * Every page here is rendered per request (they read the login cookie), which nonces require.
 */
export function proxy(request: NextRequest) {
  // Slow down one address sending far more requests than a person would. Needs CLIENT_IP_HEADER,
  // otherwise there is no trustworthy address to count.
  const ip = clientIp((n) => request.headers.get(n));
  if (ip && !allowRequest(ip, rateLimitPerMinute())) {
    return new NextResponse("Too many requests. Please slow down.", { status: 429, headers: { "Retry-After": "60", "Content-Type": "text/plain" } });
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes are used for small layout tweaks; scripts are what matter for injection.
    "style-src 'self' 'unsafe-inline'",
    // Deal images are never shown; nothing outside the app is loaded into a page.
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(cookieSecure() ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|favicon.ico).*)", missing: [{ type: "header", key: "next-router-prefetch" }, { type: "header", key: "purpose", value: "prefetch" }] }],
};
