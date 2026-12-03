import type { NextConfig } from "next";
import { cookieSecure } from "./src/lib/config";

const nextConfig: NextConfig = {
  // Node-only libraries used by the mail poller; keep them out of the bundle.
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer", "@anthropic-ai/sdk"],
  poweredByHeader: false,
  // `npm run dev` only: lets a phone on the same Wi-Fi load the dev server by this computer's local address.
  // Without it the dev server refuses the page's scripts, so buttons that need JavaScript (the menu) do nothing.
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*.*`), "*.local"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Private app: ask search engines not to list it, even if the address leaks.
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Only when the site is served over HTTPS: tells browsers never to use plain http for it.
          ...(cookieSecure() ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          // The Content-Security-Policy is set per request (with a script nonce) in src/proxy.ts.
        ],
      },
    ];
  },
};

export default nextConfig;
