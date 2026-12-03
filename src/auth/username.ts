/** Usernames: 3-30 characters, letters, digits, dot, underscore or hyphen, starting with a letter or digit. No "@", so a username can never be mistaken for an email at sign-in. */
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/i;

export function validateUsername(raw: string): string {
  const u = raw.trim();
  if (!USERNAME_RE.test(u)) throw new Error("Usernames are 3-30 characters: letters, numbers, dots, underscores or hyphens, starting with a letter or number.");
  return u;
}

/** A starting username taken from the part of an email before the "@", made unique with a number if needed. */
export function usernameFromEmail(email: string, taken: (candidate: string) => boolean): string {
  let base = email.split("@")[0].toLowerCase().replace(/[^a-z0-9._-]/g, "").replace(/^[^a-z0-9]+/, "").slice(0, 24);
  if (base.length < 3) base = `${base}user`.slice(0, 24);
  let candidate = base;
  for (let n = 2; taken(candidate); n++) candidate = `${base}${n}`;
  return candidate;
}
