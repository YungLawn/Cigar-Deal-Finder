import { cache } from "react";
import { cookies } from "next/headers";
import { cookieSecure } from "../lib/config";
import { redirect } from "next/navigation";
import { getDb } from "../db";
import { endSession, SESSION_DAYS, userForToken, type User } from "./service";

export const COOKIE = "cc_session";

/** Looked up once per request, however many components ask. */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  return userForToken(getDb(), token, new Date());
});

export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // Everyone confirms 21+ and the terms once before using the app.
  if (!user.terms_accepted) redirect("/welcome");
  return user;
}

export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (!user.is_admin) redirect("/");
  return user;
}

export async function setSessionCookie(token: string, expires: Date): Promise<void> {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // On automatically when APP_BASE_URL is https; see cookieSecure().
    secure: cookieSecure(),
    path: "/",
    expires,
    maxAge: SESSION_DAYS * 86_400,
  });
}

export async function clearSession(): Promise<void> {
  const jar = await cookies();
  endSession(getDb(), jar.get(COOKIE)?.value);
  jar.delete(COOKIE);
}
