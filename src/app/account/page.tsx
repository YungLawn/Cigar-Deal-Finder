import { requireUser } from "@/auth/session";
import { getDb } from "@/db";
import { getEmailMode } from "@/auth/service";
import { MIN_PASSWORD_LENGTH } from "@/auth/password";
import { changePasswordAction, setEmailModeAction, setUsernameAction } from "../actions";

const OPTIONS = [
  { value: "instant", label: "Instant", help: "An email as soon as a watched deal turns up." },
  { value: "daily", label: "Daily digest", help: "One email each morning with everything new since the last one." },
  { value: "off", label: "No email", help: "Alerts appear on the Alerts page only." },
] as const;

export default async function Account({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const user = await requireUser();
  const { saved, error } = await searchParams;
  const mode = getEmailMode(getDb(), user.id);
  return (
    <section className="panel">
      <h2>Your account</h2>
      <p className="muted">{user.name} · {user.email}</p>
      {error && <p className="error">{error}</p>}
      {saved && <p className="notice">Saved.</p>}
      <h3>Username</h3>
      <form action={setUsernameAction} className="stack narrow-form">
        <label>Shown at the top of every page. You can also sign in with it.<input name="username" defaultValue={user.username} autoCapitalize="none" spellCheck={false} minLength={3} maxLength={30} required /></label>
        <div><button className="primary">Save username</button></div>
      </form>
      <h3>Alert emails</h3>
      <form action={setEmailModeAction} className="stack">
        {OPTIONS.map((o) => (
          <label key={o.value} className="radio">
            <input type="radio" name="mode" value={o.value} defaultChecked={mode === o.value} />
            <span><strong>{o.label}</strong><span className="muted"> · {o.help}</span></span>
          </label>
        ))}
        <div><button className="primary">Save</button></div>
      </form>
      <h3>Change password</h3>
      <form action={changePasswordAction} className="stack narrow-form">
        <label>Current password<input name="current" type="password" autoComplete="current-password" required /></label>
        <label>New password ({MIN_PASSWORD_LENGTH}+ characters)<input name="next" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required /></label>
        <label>Repeat new password<input name="confirm" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} required /></label>
        <div><button className="primary">Change password</button></div>
      </form>
    </section>
  );
}
