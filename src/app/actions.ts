"use server";

import { redirect } from "next/navigation";
import { checkLinks, resetLinkChecks } from "@/links/check";
import { revalidatePath } from "next/cache";
import { getDb, getState } from "@/db";
import { login } from "@/auth/service";
import { clearSession, requireAdmin, requireUser, setSessionCookie } from "@/auth/session";
import { addWatch, deleteWatch, markAllRead, setWatchActive } from "@/alerts/engine";
import { approveSender, blockSender, removeSender } from "@/mail/senders";
import { rereadSkipped, retryMessage } from "@/ingest/process";
import { describePoll, runLivePoll } from "@/ingest/live";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** "12.50" or "$12.50" -> 1250 cents; blank/invalid -> null. */
function parseDollars(s: string): number | null {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() !== "" && Number.isFinite(n) && n > 0 && n < 100_000 ? Math.round(n * 100) : null;
}
function parsePct(s: string): number | null {
  const n = Number(s);
  return s !== "" && Number.isInteger(n) && n >= 1 && n <= 95 ? n : null;
}

export async function loginAction(form: FormData) {
  const r = await login(getDb(), text(form, "email"), String(form.get("password") ?? ""), new Date());
  if (!r.ok) redirect(`/login?error=${r.reason}`);
  await setSessionCookie(r.token, r.expires);
  redirect("/");
}

export async function logoutAction() {
  await clearSession();
  redirect("/login");
}

export async function addWatchAction(form: FormData) {
  const user = await requireUser();
  try {
    addWatch(getDb(), user.id, {
      query: text(form, "query"),
      label: text(form, "label"),
      maxUnitPriceCents: parseDollars(text(form, "max")),
      minDiscountPct: parsePct(text(form, "discount")),
    }, new Date());
  } catch (e) {
    redirect(`/alerts?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not save")}`);
  }
  revalidatePath("/alerts");
  redirect("/alerts");
}

export async function deleteWatchAction(form: FormData) {
  const user = await requireUser();
  deleteWatch(getDb(), user.id, Number(form.get("id")));
  revalidatePath("/alerts");
}

export async function toggleWatchAction(form: FormData) {
  const user = await requireUser();
  setWatchActive(getDb(), user.id, Number(form.get("id")), form.get("active") === "1");
  revalidatePath("/alerts");
}

export async function markReadAction() {
  const user = await requireUser();
  markAllRead(getDb(), user.id, new Date());
  revalidatePath("/", "layout");
}

export async function approveSenderAction(form: FormData) {
  await requireAdmin();
  const domain = text(form, "domain").toLowerCase();
  const retailer = text(form, "retailer");
  if (domain.includes(".") && retailer) approveSender(getDb(), domain, retailer.slice(0, 60), new Date());
  revalidatePath("/senders");
}

export async function blockSenderAction(form: FormData) {
  await requireAdmin();
  const domain = text(form, "domain").toLowerCase();
  if (domain.includes(".")) blockSender(getDb(), domain, new Date());
  revalidatePath("/senders");
}

export async function unblockSenderAction(form: FormData) {
  await requireAdmin();
  removeSender(getDb(), text(form, "domain").toLowerCase());
  revalidatePath("/senders");
}

export async function retryMessageAction(form: FormData) {
  await requireAdmin();
  retryMessage(getDb(), Number(form.get("id")));
  revalidatePath("/senders");
}

export async function rereadSkippedAction() {
  await requireAdmin();
  const n = rereadSkipped(getDb());
  redirect(`/senders?msg=${encodeURIComponent(`${n} skipped email${n === 1 ? "" : "s"} queued. Press "Check inbox now" to read them again.`)}`);
}

export async function checkNowAction() {
  await requireAdmin();
  let msg: string;
  try {
    msg = describePoll(await runLivePoll());
  } catch (e) {
    msg = `Check failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  revalidatePath("/", "layout");
  redirect(`/senders?msg=${encodeURIComponent(msg)}`);
}

export async function recheckLinksAction() {
  await requireAdmin();
  const db = getDb();
  const lock = getState(db, "link_lock");
  if (!lock || Date.now() - Number(lock) > 5 * 60_000) resetLinkChecks(db);
  const r = await checkLinks(db, { max: 30 });
  revalidatePath("/", "layout");
  if (r.busy) redirect(`/senders?msg=${encodeURIComponent("Links are already being checked; try again in a minute.")}`);
  redirect(`/senders?msg=${encodeURIComponent(`${r.checked} link${r.checked === 1 ? "" : "s"} re-checked. More are checked on each inbox check.`)}`);
}
