import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/auth/session";
import { APP_NAME } from "@/lib/brand";
import { acceptTermsAction } from "../actions";

export default async function Welcome({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.terms_accepted) redirect("/");
  const { error } = await searchParams;
  return (
    <form action={acceptTermsAction} className="panel narrow">
      <h1>Welcome to {APP_NAME}</h1>
      <p>Hi {user.name}. {APP_NAME} lists cigar deals and is for adults only. Before you start:</p>
      {error && <p className="error">Please tick the box to continue.</p>}
      <label className="radio">
        <input type="checkbox" name="adult" value="1" required />
        <span>I am 21 or older, and I agree to the <Link href="/terms" target="_blank">terms and privacy notice</Link>.</span>
      </label>
      <button className="primary">Continue</button>
    </form>
  );
}
