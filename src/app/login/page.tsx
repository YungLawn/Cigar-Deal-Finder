import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/auth/session";
import { loginAction } from "../actions";

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await getCurrentUser()) redirect("/");
  const { error } = await searchParams;
  return (
    <form action={loginAction} className="panel narrow">
      <h1>Log in</h1>
      {error === "throttled" && <p className="error">Too many failed attempts. Try again in 15 minutes.</p>}
      {error === "invalid" && <p className="error">Wrong email or password.</p>}
      <label>Email<input name="email" type="email" autoComplete="username" required autoFocus /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button className="primary">Log in</button>
      <p className="muted">Accounts are created by the site owner. <Link href="/terms">Terms and privacy</Link></p>
    </form>
  );
}
