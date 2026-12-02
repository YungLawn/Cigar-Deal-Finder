/** Optional in-app polling: set POLL_EVERY_MINUTES to check the inbox while the server runs. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const minutes = Number(process.env.POLL_EVERY_MINUTES ?? 0);
  if (!(minutes >= 1)) return;

  const { describePoll, runLivePoll } = await import("./ingest/live");
  const tick = async () => {
    let lastError: string | null = null;
    try {
      console.log(`[poll] ${describePoll(await runLivePoll())}`);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.error("[poll] failed:", lastError);
    }
    try {
      const [{ getDb }, { createSmtpSender }, { runHousekeeping }] = await Promise.all([import("./db"), import("./alerts/email"), import("./ops/maintenance")]);
      const notes = await runHousekeeping(getDb(), createSmtpSender(), { lastError });
      if (notes.length) console.log(`[ops] ${notes.join("; ")}`);
    } catch (err) {
      console.error("[ops] failed:", err instanceof Error ? err.message : err);
    }
  };
  setTimeout(tick, 10_000);
  setInterval(tick, minutes * 60_000).unref();
}
