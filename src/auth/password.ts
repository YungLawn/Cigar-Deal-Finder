import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";

export const MIN_PASSWORD_LENGTH = 10;
const KEYLEN = 64;
// scrypt cost parameters (N=2^15 is ~100ms and 32MB); stored in the hash so they can change later.
const N = 1 << 15;
const R = 8;
const P = 1;

const derive = (password: string, salt: Buffer, n: number, r: number, p: number) =>
  scryptSync(password.normalize("NFKC"), salt, KEYLEN, { N: n, r, p, maxmem: 128 * n * r * 2 });

/** Format: scrypt$N$r$p$saltB64$hashB64 */
export function hashPassword(password: string): string {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  const salt = randomBytes(16);
  return ["scrypt", N, R, P, salt.toString("base64"), derive(password, salt, N, R, P).toString("base64")].join("$");
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !hash) return false;
  try {
    const expected = Buffer.from(hash, "base64");
    const actual = derive(password, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** Verified against when the email is unknown, so a miss takes as long as a hit. */
export const DUMMY_HASH = hashPassword("not-a-real-password");

const deriveAsync = (password: string, salt: Buffer, n: number, r: number, p: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEYLEN, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) => (err ? reject(err) : resolve(key))),
  );

/** Same check as verifyPassword, but the hashing runs off the main thread so a login can't stall the whole site. */
export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !hash) return false;
  try {
    const expected = Buffer.from(hash, "base64");
    const actual = await deriveAsync(password, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
