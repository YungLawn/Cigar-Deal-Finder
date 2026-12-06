import { requireAdmin } from "@/auth/session";
import { getDb, getState } from "@/db";
import { guessRetailerName, registrableGuess } from "@/mail/senders";
import { estimateAccuracy, loadEndStats } from "@/deals/estimate";
import { referenceStats } from "@/reference/store";
import { recentUsage, tokensToday } from "@/ingest/usage";
import { dailyTokenBudget } from "@/lib/config";
import { warningRecipients } from "@/ops/health";
import { formatStamp } from "@/lib/dates";
import {
  approveSenderAction, blockSenderAction, checkNowAction, recheckLinksAction, rereadSkippedAction, retryMessageAction, sendTestAlertAction, setAlertToAction, unblockSenderAction,
} from "../actions";

interface SenderRow { domain: string; retailer: string | null; status: string }

export default async function Senders({ searchParams }: { searchParams: Promise<{ msg?: string; warn?: string }> }) {
  await requireAdmin();
  const { msg, warn } = await searchParams;
  const db = getDb();

  const senders = db.prepare("SELECT domain, retailer, status FROM senders ORDER BY domain").all() as unknown as SenderRow[];
  const waiting = db
    .prepare(
      `SELECT sender_domain, COUNT(*) AS n, MAX(subject) AS subject, MAX(from_addr) AS from_addr, MIN(auth_ok) AS auth_ok
       FROM messages WHERE status = 'new' GROUP BY sender_domain`,
    )
    .all() as unknown as { sender_domain: string; n: number; subject: string; from_addr: string; auth_ok: number }[];
  const counts = db.prepare("SELECT status, COUNT(*) AS n FROM messages GROUP BY status").all() as unknown as { status: string; n: number }[];
  const failed = db
    .prepare("SELECT id, from_addr, subject, detail FROM messages WHERE status = 'failed' ORDER BY id DESC LIMIT 20")
    .all() as unknown as { id: number; from_addr: string; subject: string; detail: string | null }[];
  const lastPoll = getState(db, "last_poll_at");
  const warnTo = warningRecipients(db);
  const savedWarnTo = getState(db, "alert_to") ?? "";
  const learned = loadEndStats(db);
  const accuracy = estimateAccuracy(db);
  const ref = referenceStats(db);
  const enrichError = getState(db, "enrich_error");
  const usage = recentUsage(db, 7);
  const linkCounts = db.prepare("SELECT COALESCE(link_status, 'waiting') AS s, COUNT(*) AS n FROM deals WHERE url IS NOT NULL GROUP BY s").all() as unknown as { s: string; n: number }[];
  const linkCount = (k: string) => linkCounts.find((c) => c.s === k)?.n ?? 0;
  const flagged = db
    .prepare("SELECT id, retailer, title, url, link_status, link_note FROM deals WHERE link_status IN ('mismatch', 'dead') ORDER BY last_seen_at DESC LIMIT 30")
    .all() as unknown as { id: number; retailer: string; title: string; url: string; link_status: string; link_note: string }[];
  const linkError = getState(db, "link_check_error");
  const halt = getState(db, "model_halt");
  const [haltAt, ...haltRest] = (halt ?? "").split("|");
  const budget = dailyTokenBudget();
  const usedToday = tokensToday(db);

  const pendingDomains = new Set(senders.filter((s) => s.status === "pending").map((s) => s.domain));
  const decided = senders.filter((s) => s.status !== "pending");

  return (
    <>
      <section className="panel">
        <div className="between">
          <div>
            <h2>Inbox</h2>
            <p className="muted">
              Last check: {lastPoll ? formatStamp(lastPoll) : "never"} ·{" "}
              {counts.length ? counts.map((c) => `${c.n} ${c.status}`).join(", ") : "no messages yet"}
            </p>
          </div>
          <form action={checkNowAction}><button className="primary">Check inbox now</button></form>
        </div>
        <form action={rereadSkippedAction} style={{ marginTop: 10 }}>
          <button className="secondary">Re-read emails that were skipped</button>
          <span className="muted"> (use after an update that improves reading, e.g. images)</span>
        </form>
        {msg && <p className="notice">{msg}</p>}
      </section>

      <section>
        <h2>Waiting for your decision</h2>
        {[...pendingDomains].length === 0 && <p className="muted">No unknown senders.</p>}
        {[...pendingDomains].map((domain) => {
          const w = waiting.find((x) => x.sender_domain === domain);
          const suggested = registrableGuess(domain);
          return (
            <div key={domain} className="panel">
              <p>
                <strong>{domain}</strong> <span className="muted">{w ? `${w.n} message${w.n === 1 ? "" : "s"} waiting` : ""}</span>
                {w && w.auth_ok === 0 && <span className="pill warn">failed sender check</span>}
              </p>
              {w && <p className="muted">e.g. “{w.subject}” from {w.from_addr}</p>}
              <form action={approveSenderAction} className="row">
                <label>Domain to approve<input name="domain" defaultValue={suggested} required /></label>
                <label>Retailer name<input name="retailer" defaultValue={guessRetailerName(suggested)} required /></label>
                <button className="primary">Approve</button>
              </form>
              <form action={blockSenderAction}>
                <input type="hidden" name="domain" value={suggested} />
                <button className="secondary danger">Block {suggested}</button>
              </form>
            </div>
          );
        })}
        <p className="muted">Approving a domain also covers its subdomains (e.g. approving <code>shop.com</code> covers <code>e.shop.com</code>). Nothing from a sender is read until you approve it.</p>
      </section>

      <section>
        <h2>Decided</h2>
        {decided.length === 0 && <p className="muted">None yet.</p>}
        {decided.map((s) => (
          <div key={s.domain} className="deal slim">
            <div>
              <strong>{s.domain}</strong>{" "}
              <span className="muted">{s.status === "approved" ? `approved as ${s.retailer}` : "blocked"}</span>
            </div>
            <form action={unblockSenderAction}>
              <input type="hidden" name="domain" value={s.domain} />
              <button className="secondary">Remove</button>
            </form>
          </div>
        ))}
      </section>

      <section>
        <h2>What the app has learned</h2>
        <div className="panel">
          <p><strong>How long deals run.</strong> Used to estimate an end date when an email gives none. It needs {3} deals with stated end dates per retailer (or {5} observed runs) before it estimates.</p>
          {learned.rows.length === 0 ? (
            <p className="muted">Nothing yet. This fills in as emails with end dates arrive.</p>
          ) : (
            <table className="mini">
              <thead><tr><th>Retailer</th><th>Stated end dates</th><th title="Deals with no stated end that dropped out of the shop's emails, or weren't advertised for 14 days">Runs that stopped</th><th>Typical run</th></tr></thead>
              <tbody>
                {learned.rows.map((r) => (
                  <tr key={r.retailer}><td>{r.retailer}</td><td>{r.stated}</td><td>{r.stopped}</td><td>{r.days === null ? "not enough data" : `~${r.days} day${r.days === 1 ? "" : "s"}`}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <p style={{ marginTop: 12 }}><strong>How accurate the estimates have been.</strong> Scored on the end dates set from a shop&apos;s page (&ldquo;Set end date&rdquo;): those deals had no end date in their email, which is when an estimate is shown. Each is estimated from the shop&apos;s other known deals, as if its own date were missing, and compared with when it really ended. Shops that state end dates in their emails don&apos;t need estimates, so they aren&apos;t scored.</p>
          {accuracy.length === 0 ? (
            <p className="muted">Nothing to score yet: set a few end dates from a shop&apos;s page (for a shop with at least 3 other known end dates).</p>
          ) : (
            <table className="mini">
              <thead><tr><th>Retailer</th><th>Deals checked</th><th>Ended inside the window</th><th>Typical miss</th><th>Too early / too late</th></tr></thead>
              <tbody>
                {accuracy.map((a) => (
                  <tr key={a.retailer}>
                    <td>{a.retailer}</td>
                    <td>{a.checked}</td>
                    <td>{a.inWindow} of {a.checked} ({Math.round((a.inWindow / a.checked) * 100)}%)</td>
                    <td>{a.typicalMiss === 0 ? "same day" : `${a.typicalMiss} day${a.typicalMiss === 1 ? "" : "s"}`}</td>
                    <td>{a.early} / {a.late}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small">“Too early” means the typical-run guess said the deal was over while it was still running. Setting real end dates from the shop&apos;s page improves these numbers.</p>
          <p style={{ marginTop: 12 }}><strong>Cigar reference.</strong> {ref.found} {ref.found === 1 ? "cigar" : "cigars"} with a known wrapper ({ref.web} looked up on the web, {ref.imported} imported); {ref.notFound} looked up with no confident answer.</p>
          {enrichError && <p className="error">Last lookup error: {enrichError}</p>}
        </div>
      </section>

      <section>
        <h2>Deal links</h2>
        <div className="panel">
          <p>
            {linkCount("ok")} verified · {linkCount("mismatch")} may point at another product · {linkCount("dead")} broken · {linkCount("blocked") + linkCount("unclear") + linkCount("unreachable")} couldn't be confirmed · {linkCount("waiting")} waiting
          </p>
          {linkError && <p className="error">Last link-check error: {linkError}</p>}
          {flagged.length > 0 && (
            <table className="mini">
              <thead><tr><th>Deal</th><th>Retailer</th><th>Problem</th></tr></thead>
              <tbody>
                {flagged.map((f) => (
                  <tr key={f.id}><td><a href={f.url} target="_blank" rel="noopener noreferrer nofollow">{f.title}</a></td><td>{f.retailer}</td><td>{f.link_note}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <form action={recheckLinksAction} style={{ marginTop: 8 }}><button className="secondary">Re-check links now</button></form>
          <p className="muted" style={{ marginTop: 8 }}>
            Each new link is opened once, by the app, and the page's title and product data are compared with the deal. Stores that block automated visits show as “couldn't be confirmed”, not as wrong. Turn this off with LINK_CHECK=off.
          </p>
        </div>
      </section>

      <section id="warnings">
        <h2>Warning emails</h2>
        <div className="panel">
          <p>Sent when the inbox can&apos;t be read for a day, or its deals can&apos;t be read for 6 hours (for example, the Anthropic credit ran out).</p>
          <p className="muted">
            Going to: <strong>{warnTo.to.length ? warnTo.to.join(", ") : "nobody"}</strong>{" "}
            ({warnTo.source === "app" ? "saved here" : warnTo.source === "settings file" ? "from the server's ALERT_TO setting" : "the admin accounts' emails"})
          </p>
          <form action={setAlertToAction} className="stack narrow-form">
            <label>Send warnings to (separate several addresses with commas)
              <input name="alert_to" defaultValue={savedWarnTo} placeholder={warnTo.source === "app" ? "" : warnTo.to.join(", ")} autoCapitalize="none" spellCheck={false} maxLength={2000} />
            </label>
            <p className="muted small">Leave empty to fall back to the server&apos;s ALERT_TO setting, or the admin accounts&apos; emails. Use an inbox you read, not the one the app reads.</p>
            <div className="row">
              <button className="primary">Save</button>
            </div>
          </form>
          <form action={sendTestAlertAction} style={{ marginTop: 8 }}>
            <button className="secondary">Send a test email</button>
            <span className="muted"> (to the addresses above)</span>
          </form>
          {warn && <p className="notice">{warn}</p>}
        </div>
      </section>

      <section>
        <h2>Model usage</h2>
        <div className="panel">
          {halt && <p className="error">Reading was stopped at the check on {formatStamp(haltAt)}: {haltRest.join("|")} Fix this, then press “Check now”; no emails were lost.</p>}
          {budget !== null && (
            <p>
              Today: {usedToday.toLocaleString()} of {budget.toLocaleString()} tokens
              {usedToday >= budget ? " — the daily budget is used up; new emails wait until tomorrow." : "."}
            </p>
          )}
          {usage.length === 0 ? (
            <p className="muted">No emails have been read by the model yet.</p>
          ) : (
            <table className="mini">
              <thead><tr><th>Day</th><th>Model calls</th><th>Avoided</th><th>Input tokens</th><th>Output tokens</th><th>Images</th></tr></thead>
              <tbody>
                {usage.map((u) => (
                  <tr key={u.day}><td>{u.day}</td><td>{u.calls}</td><td>{u.saved_calls}</td><td>{u.input_tokens.toLocaleString()}</td><td>{u.output_tokens.toLocaleString()}</td><td>{u.images}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted" style={{ marginTop: 8 }}>
            “Avoided” counts emails that cost nothing: an identical resend, or one whose banner images were already read. Web lookups for wrappers are billed separately by the search tool and are not in these token counts. Check your Anthropic console for the dollar amount.
          </p>
        </div>
      </section>

      {failed.length > 0 && (
        <section>
          <h2>Failed to read</h2>
          {failed.map((m) => (
            <div key={m.id} className="deal slim">
              <div>
                <strong>{m.subject}</strong>
                <p className="muted">{m.from_addr} · {m.detail}</p>
              </div>
              <form action={retryMessageAction}>
                <input type="hidden" name="id" value={m.id} />
                <button className="secondary">Retry</button>
              </form>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
