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

/** DAILY_TOKEN_BUDGET: the most model tokens (input + output) to spend per day, or null for no limit. */
export function dailyTokenBudget(env: Record<string, string | undefined> = process.env): number | null {
  const n = Number(env.DAILY_TOKEN_BUDGET);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}
