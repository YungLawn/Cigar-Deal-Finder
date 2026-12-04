import { cookies } from "next/headers";
import { requireAdmin } from "@/auth/session";
import { getDb } from "@/db";
import { listUsers } from "@/auth/service";
import { addUserAction, removeUserAction, resetUserAction } from "../actions";

interface Flash { email: string; password: string; reset: boolean }

export default async function Users({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const me = await requireAdmin();
  const { error } = await searchParams;
  const users = listUsers(getDb());
  let flash: Flash | null = null;
  try {
    const raw = (await cookies()).get("cc_flash")?.value;
    if (raw) flash = JSON.parse(raw) as Flash;
  } catch {
    flash = null;
  }

  return (
    <>
      {flash && (
        <section className="panel notice">
          <strong>{flash.reset ? "New password for" : "Account created for"} {flash.email}</strong>
          <p>Temporary password: <code>{flash.password}</code></p>
          <p className="muted">Send it to them privately. It is shown only now; they can change it on their Account page.</p>
        </section>
      )}
      <section className="panel">
        <h2>Add a person</h2>
        {error && <p className="error">{error}</p>}
        <form action={addUserAction} className="row">
          <label>Name<input name="name" required maxLength={60} /></label>
          <label>Email<input name="email" type="email" required /></label>
          <label>Username (optional)<input name="username" autoCapitalize="none" spellCheck={false} maxLength={30} placeholder="from the email" /></label>
          <label className="check"><input type="checkbox" name="admin" value="1" /> Admin</label>
          <button className="primary">Add</button>
        </form>
      </section>
      <section>
        <h2>People ({users.length})</h2>
        {users.map((u) => (
          <div key={u.id} className="deal slim">
            <div>
              <strong>{u.name}</strong>{u.is_admin && <span className="pill">admin</span>}{u.id === me.id && <span className="muted"> (you)</span>}
              <p className="muted">@{u.username} · {u.email} · joined {u.created_at.slice(0, 10)} · {u.watches} watch{u.watches === 1 ? "" : "es"} · email: {u.email_mode} · {u.sessions} signed-in device{u.sessions === 1 ? "" : "s"}</p>
            </div>
            <div className="actions">
              <form action={resetUserAction}>
                <input type="hidden" name="id" value={u.id} />
                <button className="secondary">Reset password</button>
              </form>
              {u.id !== me.id && (
                <form action={removeUserAction}>
                  <input type="hidden" name="id" value={u.id} />
                  <button className="secondary danger">Remove</button>
                </form>
              )}
            </div>
          </div>
        ))}
      </section>
    </>
  );
}
