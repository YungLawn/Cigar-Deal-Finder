export interface MailConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
}

/** IMAP settings for the promo inbox, or null when not configured. */
export function mailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig | null {
  const user = env.MAIL_USER?.trim();
  // Google displays app passwords in groups ("abcd efgh ijkl mnop"); the spaces are not part of it.
  const pass = env.MAIL_APP_PASSWORD?.replace(/\s+/g, "");
  if (!user || !pass) return null;
  return { host: env.MAIL_IMAP_HOST?.trim() || "imap.gmail.com", port: Number(env.MAIL_IMAP_PORT ?? 993), user, pass };
}

/**
 * Whether cookies are marked Secure (sent only over HTTPS). On when COOKIE_SECURE=true, or when
 * APP_BASE_URL is an https address; COOKIE_SECURE=false forces it off (plain-http testing on a LAN).
 */
export function cookieSecure(env: Record<string, string | undefined> = process.env): boolean {
  if (env.COOKIE_SECURE === "true") return true;
  if (env.COOKIE_SECURE === "false") return false;
  return /^https:\/\//i.test(env.APP_BASE_URL ?? "");
}

/**
 * ALERT_TO: where the app's warning emails go (inbox not read for a day, deals not being read), as one
 * address or several separated by commas. Unset means every admin account's email. Addresses that
 * don't look like email addresses are ignored.
 */
export function alertRecipients(env: Record<string, string | undefined> = process.env): string[] | null {
  const { valid } = parseEmailList(env.ALERT_TO ?? "");
  return valid.length ? valid : null;
}

/** Splits "a@x.com, b@y.org" (commas, semicolons, spaces or new lines) into lower-cased addresses, without repeats. */
export function parseEmailList(text: string): { valid: string[]; invalid: string[] } {
  const parts = text.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const valid = [...new Set(parts.filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 200))];
  return { valid, invalid: parts.filter((s) => !valid.includes(s)) };
}

/** DAILY_TOKEN_BUDGET: the most model tokens (input + output) to spend per day, or null for no limit. */
export function dailyTokenBudget(env: Record<string, string | undefined> = process.env): number | null {
  const n = Number(env.DAILY_TOKEN_BUDGET);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/**
 * The visitor's address, read from the header named by CLIENT_IP_HEADER (for example x-forwarded-for
 * behind one reverse proxy). Unset means the app is not behind a proxy
 * it trusts, so no address is used: a client-supplied header would be trivial to fake.
 */
export function clientIp(get: (name: string) => string | null, env: Record<string, string | undefined> = process.env): string | null {
  const name = env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!name) return null;
  const raw = get(name);
  if (!raw) return null;
  // x-forwarded-for lists every hop; the last entry is the one our own proxy appended.
  const ip = raw.split(",").pop()!.trim().slice(0, 64);
  return /^[0-9a-f:.]+$/i.test(ip) ? ip : null;
}
