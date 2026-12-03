"use server";

import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import { clientIp, cookieSecure } from "@/lib/config";
import { checkLinks, resetLinkChecks } from "@/links/check";
import { revalidatePath } from "next/cache";
import { getDb, getState } from "@/db";
import { acceptTerms, changePassword, createUser, login, removeUser, resetPasswordById, setEmailMode, setUsername, temporaryPassword } from "@/auth/service";
import { watchQueryFor } from "@/deals/product";
import { flagDeal, resolveFlagsForDeal, type Resolution } from "@/deals/flags";
import { setDealEnd } from "@/deals/store";
import { clearSession, getCurrentUser, requireAdmin, requireUser, setSessionCookie } from "@/auth/session";
import { addWatch, deleteWatch, markAllRead, setWatchActive } from "@/alerts/engine";
import { approveSender, blockSender, removeSender } from "@/mail/senders";
import { rereadSkipped, retryMessage } from "@/ingest/process";
import { describePoll, runLivePoll } from "@/ingest/live";
import { createSmtpSender } from "@/alerts/email";
import { emailAdmins, inboxHealth, setWarningRecipients, testAlertText } from "@/ops/health";
import { APP_NAME } from "@/lib/brand";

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
  const h = await headers();
  const r = await login(getDb(), text(form, "email"), String(form.get("password") ?? ""), new Date(), clientIp((n) => h.get(n)));
  if (!r.ok) redirect(`/login?error=${r.reason}`);
  await setSessionCookie(r.token, r.expires);
  redirect("/");
}

export async function logoutAction() {
  await clearSession();
  redirect("/");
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

export async function setAlertToAction(form: FormData) {
  await requireAdmin();
  let msg: string;
  try {
    const list = setWarningRecipients(getDb(), String(form.get("alert_to") ?? "").slice(0, 2000));
    msg = list.length ? `Warning emails will go to ${list.join(", ")}.` : "Cleared: warning emails go to the server's ALERT_TO setting, or the admin accounts.";
  } catch (e) {
    msg = e instanceof Error ? e.message : "Could not save";
  }
  revalidatePath("/senders");
  redirect(`/senders?warn=${encodeURIComponent(msg)}#warnings`);
}

export async function sendTestAlertAction() {
  await requireAdmin();
  const send = createSmtpSender();
  let msg: string;
  if (!send) msg = "Emails are off on this server (the mail login isn't set, or ALERT_EMAILS=off).";
  else {
    const r = await emailAdmins(getDb(), send, `[Test] ${APP_NAME}: inbox not checked for a day`, testAlertText(inboxHealth(getDb())));
    msg = [r.to.length ? `Test email sent to ${r.to.join(", ")}. Check that inbox and its spam folder.` : "", r.errors.length ? `Failed: ${r.errors.join("; ")}` : "", !r.to.length && !r.errors.length ? "Nobody to email." : ""].filter(Boolean).join(" ");
  }
  redirect(`/senders?warn=${encodeURIComponent(msg)}#warnings`);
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

/** One click on a deal card: watch for this brand, line and size. */
export async function watchDealAction(form: FormData) {
  const user = await requireUser();
  const db = getDb();
  const deal = db.prepare("SELECT title, brand, line, vitola, vitola_group FROM deals WHERE id = ?").get(Number(form.get("id"))) as
    | { title: string; brand: string | null; line: string | null; vitola: string | null; vitola_group: string | null }
    | undefined;
  if (!deal) return;
  const query = watchQueryFor(deal);
  const exists = db.prepare("SELECT 1 FROM watches WHERE user_id = ? AND query = ?").get(user.id, query);
  if (!exists) {
    try {
      addWatch(db, user.id, { query, label: [deal.brand, deal.line, deal.vitola_group ?? deal.vitola].filter(Boolean).join(" ") || deal.title }, new Date());
    } catch (e) {
      redirect(`/alerts?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not save")}`);
    }
  }
  revalidatePath("/", "layout");
}

export async function flagDealAction(form: FormData) {
  const user = await requireUser();
  const dealId = Number(form.get("id"));
  try {
    flagDeal(getDb(), user.id, dealId, text(form, "reason"), text(form, "note"), new Date());
  } catch (e) {
    redirect(`/?flagerror=${encodeURIComponent(e instanceof Error ? e.message : "Could not save")}`);
  }
  revalidatePath("/", "layout");
}

/** Admin: the deal's real last day, read from the shop's page; "clear" removes the end date. */
export async function setEndDateAction(form: FormData) {
  await requireAdmin();
  try {
    setDealEnd(getDb(), Number(form.get("id")), form.get("clear") ? null : text(form, "date"), new Date());
  } catch (e) {
    redirect(`/?flagerror=${encodeURIComponent(e instanceof Error ? e.message : "Could not save")}`);
  }
  revalidatePath("/", "layout");
}

export async function resolveFlagAction(form: FormData) {
  await requireAdmin();
  resolveFlagsForDeal(getDb(), Number(form.get("deal")), text(form, "resolution") as Resolution, new Date());
  revalidatePath("/", "layout");
}

export async function setEmailModeAction(form: FormData) {
  const user = await requireUser();
  try {
    setEmailMode(getDb(), user.id, text(form, "mode"));
  } catch (e) {
    redirect(`/account?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not save")}`);
  }
  redirect("/account?saved=1");
}

/** The one-time password travels in a short-lived cookie rather than the address bar, so it stays out of history and logs. */
async function flashPassword(email: string, password: string, reset: boolean) {
  (await cookies()).set("cc_flash", JSON.stringify({ email, password, reset }), { httpOnly: true, sameSite: "strict", secure: cookieSecure(), path: "/users", maxAge: 120 });
}

export async function addUserAction(form: FormData) {
  await requireAdmin();
  const password = temporaryPassword();
  try {
    createUser(getDb(), { email: text(form, "email"), name: text(form, "name"), username: text(form, "username"), password, isAdmin: form.get("admin") === "1" }, new Date());
  } catch (e) {
    redirect(`/users?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not add")}`);
  }
  await flashPassword(text(form, "email").toLowerCase(), password, false);
  revalidatePath("/users");
  redirect("/users");
}

export async function resetUserAction(form: FormData) {
  await requireAdmin();
  let r: { email: string; password: string };
  try {
    r = resetPasswordById(getDb(), Number(form.get("id")));
  } catch (e) {
    redirect(`/users?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not reset")}`);
  }
  await flashPassword(r.email, r.password, true);
  redirect("/users");
}

export async function removeUserAction(form: FormData) {
  const admin = await requireAdmin();
  try {
    removeUser(getDb(), admin.id, Number(form.get("id")));
  } catch (e) {
    redirect(`/users?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not remove")}`);
  }
  revalidatePath("/users");
  redirect("/users");
}

export async function setUsernameAction(form: FormData) {
  const user = await requireUser();
  try {
    setUsername(getDb(), user.id, text(form, "username"));
  } catch (e) {
    redirect(`/account?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not save")}`);
  }
  revalidatePath("/", "layout");
  redirect("/account?saved=1");
}

export async function changePasswordAction(form: FormData) {
  const user = await requireUser();
  const next = String(form.get("next") ?? "");
  if (next !== String(form.get("confirm") ?? "")) redirect(`/account?error=${encodeURIComponent("The new passwords don't match.")}`);
  let session: { token: string; expires: Date };
  try {
    session = await changePassword(getDb(), user.id, String(form.get("current") ?? ""), next, new Date());
  } catch (e) {
    redirect(`/account?error=${encodeURIComponent(e instanceof Error ? e.message : "Could not change the password")}`);
  }
  await setSessionCookie(session.token, session.expires);
  redirect("/account?saved=1");
}

export async function acceptTermsAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (form.get("adult") !== "1") redirect("/welcome?error=1");
  acceptTerms(getDb(), user.id, new Date());
  revalidatePath("/", "layout");
  redirect("/");
}
