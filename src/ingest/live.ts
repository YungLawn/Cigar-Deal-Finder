import { getDb } from "../db";
import { dailyTokenBudget, mailConfig } from "../lib/config";
import { createImapSource } from "../mail/imap";
import { createClaudeToolInput } from "../extract/claude";
import { recordUsage } from "./usage";
import { createSmtpSender } from "../alerts/email";
import { createClaudeWebLookup } from "../reference/claude-web";
import { runPoll, type PollResult } from "./run";

/** Web lookups of wrappers cost extra, so they run only when REFERENCE_LOOKUP=on. Answers already saved are used either way. */
export function referenceLookup(env: Record<string, string | undefined>) {
  return env.REFERENCE_LOOKUP === "on" ? createClaudeWebLookup() : null;
}

/** Builds the real dependencies from environment variables and runs one poll cycle. */
export async function runLivePoll(env: NodeJS.ProcessEnv = process.env): Promise<PollResult> {
  const cfg = mailConfig(env);
  if (!cfg) throw new Error("Set MAIL_USER and MAIL_APP_PASSWORD (see .env.example).");
  if (!env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY (see .env.example).");
  const db = getDb();
  return runPoll({
    db,
    source: createImapSource(cfg),
    callModel: createClaudeToolInput({ onUsage: (u) => recordUsage(db, u) }),
    send: createSmtpSender(env),
    lookup: referenceLookup(env),
    maxLookups: Number(env.REFERENCE_MAX_PER_POLL) >= 0 && env.REFERENCE_MAX_PER_POLL ? Number(env.REFERENCE_MAX_PER_POLL) : undefined,
    // Opens each new deal link once to verify it; LINK_CHECK=off disables.
    linkCheck: env.LINK_CHECK === "off" ? null : { max: Number(env.LINK_CHECK_MAX_PER_POLL) > 0 ? Number(env.LINK_CHECK_MAX_PER_POLL) : undefined },
    inboxAddress: cfg.user,
    baseUrl: env.APP_BASE_URL,
    dailyTokenBudget: dailyTokenBudget(env),
    maxModelCalls: Number(env.EXTRACT_MAX_PER_POLL) > 0 ? Number(env.EXTRACT_MAX_PER_POLL) : undefined,
  });
}

export function describePoll(r: PollResult): string {
  if (r.busy) return "Another check is already running; skipped.";
  const p = r.process;
  const parts = [`${r.fetched} fetched`, `${r.added} new`, `${p.extracted} with deals`, `${p.skipped} without`, `${r.alerts} alerts`];
  if (p.waitingForApproval) parts.push(`${p.waitingForApproval} waiting for sender approval`);
  if (r.enrich.applied || r.enrich.looked) parts.push(`${r.enrich.found}/${r.enrich.looked} cigars looked up, ${r.enrich.applied} deals got a wrapper`);
  if (r.enrich.error) parts.push(`lookup stopped: ${r.enrich.error}`);
  if (r.links.checked) {
    const bad = (r.links.byStatus.mismatch ?? 0) + (r.links.byStatus.dead ?? 0);
    parts.push(`${r.links.checked} links checked${bad ? `, ${bad} look wrong` : ""}`);
  }
  if (r.merged) parts.push(`${r.merged} duplicate${r.merged === 1 ? "" : "s"} merged (same page)`);
  if (p.saved) parts.push(`${p.saved} skipped without a model call (already read)`);
  if (p.deferred) parts.push(p.budgetReached ? `${p.deferred} left for tomorrow (daily token budget reached)` : `${p.deferred} left for the next check (per-check limit)`);
  if (p.halted) parts.push(`stopped early: ${p.halted}`);
  if (p.quarantined) parts.push(`${p.quarantined} quarantined`);
  if (p.retrying) parts.push(`${p.retrying} will retry`);
  if (p.failed) parts.push(`${p.failed} failed`);
  if (r.emails.sent || r.emails.failed) parts.push(`${r.emails.sent} alert emails sent, ${r.emails.failed} failed`);
  return parts.join(", ");
}
