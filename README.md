<p align="center"><img src="docs/smoke-signal-icon.svg" width="96" alt="Smoke Signal icon: a small cigar with smoke curling into an S"></p>

# Smoke Signal

Collects cigar deals from retailer promotional emails, lets you search and filter them, and alerts you when something you're watching goes on sale.

It does **not** scrape any website. You subscribe a dedicated Gmail inbox to retailers' newsletters; the app reads that inbox, uses the Claude API to pull the products and prices out of each email, and stores them.

## Architecture
Smoke Signal is one Next.js (App Router) application written in TypeScript. It runs as a single Node process and keeps everything in one SQLite file (Node's built-in `node:sqlite`), so there is no separate database server or job queue. The only outside services are Gmail (reading the inbox, sending alert emails) and the Claude API.

```
Retailer newsletters ─▶ Gmail inbox ─IMAP─▶ trust checks ─▶ cleanup ─▶ Claude API ─▶ validation ─▶ SQLite
                                                                                                      │
                  server-rendered web app ◀── search · compare · price history · watches · alerts ◀──┘
```

- **Intake (`src/mail`, `src/ingest`):** a poller reads a dedicated Gmail inbox. A sender allowlist and Gmail's own authentication result decide whether a message is trusted; unknown senders wait for approval before anything is read.
- **Extraction (`src/extract`):** the email is cleaned up (hidden text, footers and tracking images dropped, links numbered so the model never sees or invents a URL). The Claude API returns structured deals, and every field is validated; implausible rows are discarded rather than stored.
- **Storage (`src/db`, `src/deals`):** one row per deal, de-duplicated across emails and resends. A normalised product key (brand, line, size) lets the same cigar be matched across retailers, and price history is built from the stored rows.
- **Features (`src/app`, `src/alerts`, `src/links`):** search and filters, a compare page, price history with "lowest we've seen" and "price dropped" badges, watches with in-app and email alerts, an automatic link checker, and "looks wrong?" reports for admins.
- **Accounts and safety (`src/auth`, `src/proxy.ts`):** scrypt passwords, hashed session tokens, sign in by username or email, per-account and per-address login limits, a request limit, a per-request Content-Security-Policy nonce, and a 21+ agreement with a terms page.
- **Operations (`src/ops`):** a daily database backup, an email and banner when inbox checking has failed for a day, and cost guards (a cap on model calls per check and a daily token budget).
- **Fonts (`src/app/fonts`):** Pacifico for the app name and Lora for headings and deal titles, stored as files inside the app (the app loads nothing from another site). Both are under the SIL Open Font License; see `NOTICE.txt` there.
- **Tests:** 167 automated tests (`npm test`) cover the extraction rules, matching, accounts and limits using fake mail and a fake model.

## Setup

Requires Node 22.13 or newer.

```
npm install
cp .env.example .env.local      # Windows: copy .env.example .env.local
```

### 1. The inbox (Gmail)
1. Turn on 2-Step Verification for the Gmail account (Google Account → Security).
2. Create an App Password (Google Account → Security → App passwords). Copy the 16 characters into `MAIL_APP_PASSWORD`.
3. Gmail → Settings → Forwarding and POP/IMAP: make sure IMAP is enabled.
4. Subscribe that address to the retailers' email lists.

Check the connection: `npm run mail:check` lists the latest messages and whether each passed the sender check.

### 2. The Claude API key
Create a key at console.anthropic.com and put it in `ANTHROPIC_API_KEY`. Reading an email costs a fraction of a cent with the default model.

### 3. Create your account
```
npm run user:add -- --email you@example.com --username you --name "You" --admin
```
Run it again without `--admin` for each friend. There is no public sign-up.

### 4. Run
```
npm run build
npm run start      # or: npm run dev
```
Open http://localhost:3000 (Deals and Compare are open to visitors), sign in with your username or email, then go to **Senders** and press **Check inbox now**.

## How mail is trusted
- A sender is **never read until you approve it** on the Senders page. New senders show up there as "waiting".
- Approving `shop.com` also covers `e.shop.com`.
- Even for approved senders, mail is only used if Gmail's own check (`Authentication-Results`: DMARC pass, or a DKIM signature from the sender's domain) says it really came from them. Anyone can forge a From address; this stops forged mail from putting deals in your app.
- The email text goes to the model as untrusted data. The model can only choose a numbered link that was in the email; it can't supply URLs, and every field it returns is range-checked before saving.

## Commands
| | |
|---|---|
| `npm run poll` | Check the inbox once (fetch, extract, alert). Good for Task Scheduler / cron. |
| `npm run mail:check` | Verify the Gmail connection and see recent messages. |
| `npm run user:add` | Create a user from the command line (admins can also use the People page). |
| `npm run backup` | Write today's database backup now. |
| `npm run backup:snapshot` | Write an extra timestamped backup now (run it before updating). |
| `npm test` / `npm run typecheck` | Tests / types. |

Set `POLL_EVERY_MINUTES` to have the running server check automatically.

## Reading images, end dates, vitola and wrapper
- Many retailers print their deals inside banner images. The app sends up to 8 of an email's content images to Claude along with the text. Logos, icons and tracking pixels are skipped. If Claude can't load an image, the email is read from its text alone (a warning starting `[extract]` appears in the server terminal).
- **When a deal ends** comes only from the email (printed in text or in an image), shown as "Ends tomorrow · Tue, Dec 1 “closes tomorrow morning”". With no stated end, the card says "End date not stated" and when it was last advertised; after 14 days of silence it shows as "Probably over". Dates are calendar days in `APP_TIMEZONE`. You can sort by "Ending soonest" and filter "Ending within 2 days".
- **Vitola and wrapper** filters appear when Type is "cigar". They list only the sizes and wrappers present in current deals. A name is used only if the deal prints it; nothing is guessed from the brand, so some deals have neither.
- After updating, existing deals are upgraded automatically on the next start (duplicates of the same deal are merged). Use **Senders → Re-read emails that were skipped** to run older emails through the newer reading.

## Brand filter, wrapper lookup and end-date estimates
- **Brand:** a dropdown of the brands in current deals (any type), with counts.
- **Cigar reference:** for an individual cigar (a deal naming a brand plus a product line and/or size) whose wrapper the email didn't state, the app looks it up once on the web using Anthropic's web search, and remembers the answer. An answer is accepted only when Claude is highly confident and cites a page that was in the search results; otherwise it's recorded as "not found" and retried after 30 days. Deals that got a wrapper this way show "(looked up)". Brand-wide deals (like a whole-brand sale) and samplers are never looked up. Lookups cost extra, so they are **off by default**: set `REFERENCE_LOOKUP=on` to enable them, with at most `REFERENCE_MAX_PER_POLL` (default 5) per check. Answers already in the table (from earlier lookups or a CSV import) are always used.
- **Link checking:** after each inbox check the app opens each new deal link once (at most `LINK_CHECK_MAX_PER_POLL`, default 12, and one request per store every ~1.5 s), follows redirects, and compares the page's title, heading, product data and address with the deal. No model is involved, so it costs nothing. Results: verified, *link may be wrong* (the page is clearly another product), *link broken* (404 or a "not found" page), or *couldn't be confirmed* (bot check, server error, or a campaign link whose page can't be matched). Only the first two show a badge on the deal; "Hide flagged links" removes them from the list. The Senders page has a "Deal links" panel with counts, the flagged list and a "Re-check links now" button. The fetcher only talks to public web addresses (it rejects private/internal addresses even after redirects), keeps no cookies between links, and reads at most 400 KB. Because these are your personal tracking links, some stores may count a visit as an open or click; `LINK_CHECK=off` disables the feature.
- **Load your own data:** `npm run reference:import -- cigars.csv` with a header row containing `brand`, `wrapper`, and `line` and/or `vitola` (e.g. `Padron,1964 Anniversary,,Maduro`). Use only data you're licensed to use.
- **End-date estimates:** when an email gives no end date, the app estimates one from how long that retailer's earlier deals ran: deals whose emails stated an end date, plus deals that stopped appearing. It needs 3 stated deals per retailer (or 5 observed runs) before it estimates; a shop without that history gets no estimate, not other shops' average. Runs are counted from the day the email was sent, not the day the app read it. When past runs vary, the label gives the likely window from the middle half of them ("Likely ends Dec 4–7", or "Could end any day, likely by Dec 7" once inside it); when they agree it gives one day ("Likely ends ~Fri, Dec 4"). The detail says what it's based on ("most ran 3–4 days, typically ~4"). A stated end date always wins. When the email states how long the sale lasts ("24 hour sale", "48-hour special", "today only", "flash sale"), that wording sets the date instead and the label quotes the phrase. Holiday names such as "Cyber Monday" are not treated as end dates. Subscriptions (cigar clubs, monthly plans, memberships, auto-ship) are not recorded as deals, nor are sign-up and standing offers (welcome and first-order codes, one-time personal codes such as "M2SM-VSB4-IM5W", subscriber and birthday offers, military and first-responder discounts). A price per cigar is shown only when the pack size really says how many cigars the price buys: not for coupons, shipping offers, boxes or bundles of unknown size, or an unbranded "starting at" price, which reads "from $X". A deal that was in at least 3 of a shop's emails and is missing from its last 4 emails with deals reads "Probably over", and its run counts toward the shop's typical run. Wording such as "last call", "about a day left" or "last day" sets the estimate from the email that said it. The Senders page shows how accurate the estimates have been, scored on end dates set from a shop's page (the deals whose emails gave none): each is re-estimated from the shop's other known deals.
- **One deal per page:** deals from the same retailer whose links open the same shop page and whose titles mostly match are merged into the newest one (not home pages, and not a page that returns after its earlier run ended). So are deals with the same coupon code for the same discount or price, and, for shops whose pages the link checker can't open, deals with the same stated end date and matching titles (the copy with a price, or the more specific title, is kept). Monthly offers ("Sampler of the Month", "monthly special", "this month only") run to the end of their month. Admins can set a deal's real end date from the shop's page ("Set end date" on the deal); it counts as a stated date and teaches the estimates. This is the app's own record-keeping; nothing is sent to Claude to "train" it. The Senders page shows what's been learned.

## Discount-only deals and duplicates
- An offer that states only a percentage ("Rocky Patel 49% off", "variety packs up to 75% off") is recorded with no price and shows as "49% off · no price listed". Store-wide coupons ("25% off orders of $99+ with code X") are Type "store-wide promo". Deals without a price never match a "max $ each" filter or watch limit, but do match "Min % off".
- Duplicates: the same offer is recognised when it has the same retailer, price (or percentage), compatible pack size, and one title's distinctive words are all contained in the other's ("Jas Sum Kral cigars" and "Jas Sum Kral Nica Uber-Bouty Darlings"). A discount-only headline ("Working Man's Five Packs, up to 82% off") and the same product with its price ("... Five Packs (mix-n-match) $18.99") are also one deal, and it ends up with the price. A bare brand name never absorbs product deals. Existing duplicates are merged on the next start.
- When the app is updated in a way that changes how emails are read, it re-reads the stored emails from the mailbox once (the first check after updating) and merges the results with what it already has.

- Links: if Claude doesn't name a link for a deal, the app picks one of the email's own links by finding the line that mentions the product (or the button right under it) or, for a deal read from an image, the link beside that image. It never makes up a URL. Existing deals without a link get one from the stored email on the next start.

## Cost and safety limits
- At most `EXTRACT_MAX_PER_POLL` (default 25) emails per check go to Claude; the rest wait for the next check.
- Things that cost nothing: an identical resend of an email; an email whose banner images were all read from an earlier email in the last 14 days and that has no prices or percentages in its text (their deals are just refreshed); mail with no `$` or `%` at all; order/password-type mail. Only new banner images are ever sent to the model. Footer legal text, bare navigation links and repeated lines are removed before sending. The Senders page shows model calls, avoided calls and tokens per day.
- `DAILY_TOKEN_BUDGET` (optional) is a hard daily limit on model tokens, counted per calendar day in `APP_TIMEZONE`. Once it is reached, new emails wait for tomorrow (nothing is lost). It is checked before each email, so the last email can run slightly over. Web lookups are not counted in it.
- Failed model calls are handled by cause: network trouble, a busy service and rate limits are retried (up to 6 times, and a check pauses after two in a row); a cut-off answer is not retried; an odd answer gets one more try. A bad key, wrong model name or empty account stops the check and leaves every email untouched; the Senders page says why, and pressing "Check now" after fixing it reads them.
- The default model is the smallest one. Setting `EXTRACT_MODEL` to a larger model increases cost per email.
- Login is limited to 5 failures per account per 15 minutes (username and email count together) (counted before the password is checked, so simultaneous guesses can't slip past) and at most 4 password checks run at once; up to 50 watches per user.

## Security notes
- **Sessions and cookies:** random 256-bit tokens, stored only as hashes; cookies are HttpOnly, SameSite=Lax, and Secure automatically when `APP_BASE_URL` is an https address (HSTS is sent then too). Passwords use scrypt, run off the main thread.
- **Pages:** every response carries a Content-Security-Policy with a fresh script nonce (`src/proxy.ts`), so only the app's own scripts run; also anti-framing, no-sniff and referrer headers. Nothing from an email is rendered as HTML, and only `http(s)` links are ever kept. Links shown on the pages are the checked destination with tracking parameters removed, never the email's own tracking link (see `src/lib/publicLink.ts`); visitors who aren't signed in see a link only once it has been checked.
- **Email as untrusted input:** sender allowlist plus Gmail's authentication result; the model never sees URLs and its output is strictly validated.
- **Link checker:** public web addresses only (internal addresses are refused, including after redirects and at connection time), web ports only, no credentials in URLs, limited redirects, a 10 s overall deadline, and a size cap measured after decompression.
- **Data:** the database file is made owner-only where the OS supports it; `.env.local` and `data/` are git-ignored. Every admin action checks the admin role on the server.
- `npm audit` reports no known vulnerabilities in the installed dependencies.

## Performance notes
- Page queries take a few milliseconds at 20,000 deals (measured). The end-length statistics, which were the one slow part, are cached until the deals change.
- SQLite runs in WAL mode with `synchronous=NORMAL`; `PRAGMA optimize` runs after each check. Old banner memory, sessions and email bodies are cleaned up automatically.
- Link checks run for up to four different websites side by side, one request at a time per website.

## Compare, price history and reports
- **Compare** matches deals by brand, line and size. It is deliberately strict: a deal with no line or no size is never compared, so a "best price" is never a guess. Different wrappers of the same line are separate cigars.
- The price line and "Lowest we've seen" badge on a deal use every price recorded for that cigar. The badge needs at least three earlier prices spanning a week or more.
- The "↓ n% since last time" marker compares a deal with the same shop's previous price for the same cigar and wrapper, and appears for drops of 5% or more.
- Friends can use "Looks wrong?" on any deal. Open reports show on the admin's **Reports** page (with a count in the menu); a reported deal drops out of Compare until you close the report. A report is closed with "Mark fixed", "Dismiss", "Mark ended" (the deal moves to the ended deals without a guessed end date, so end-date estimates are not skewed) or "Hide deal".

## Backups and health
- A backup of the database is written once a day to `data/backups` next to the database (set `BACKUP_DIR` to put it elsewhere, such as a synced folder) and the newest 7 are kept. `npm run backup:snapshot` adds a timestamped `pre-deploy-*` copy each time it is run (the newest 10 are kept), for taking a fresh copy just before an update. They are ordinary SQLite files: to restore, stop the app and copy one over `app.db`.
- If no inbox check has worked for 24 hours, admins are emailed (once a day, with the last error) and see a red banner in the app. The email uses the same Gmail login, so the banner is the backstop if that login is what broke.
- If the inbox can be read but the deals in it can't (an Anthropic key that was revoked, credit that ran out, the service being down) for 6 hours, admins are emailed "deals not being read" with the reason, once a day while it lasts. Inbox checks still succeed in that case, so the 24-hour alert would never fire.
- Warnings go to the addresses an admin saves under **Warning emails** on the Senders page (which also has a "Send a test email" button); if none are saved, to `ALERT_TO` (comma-separated) in `.env.local`; otherwise to every admin account's email. Use an inbox someone reads, not the inbox the app reads.
- `npm run alert:test` sends a test copy of the inbox alert to the same addresses through the same mail login, and prints the current inbox and deal-reading status. It changes nothing.
- These run after every inbox check, whether it worked or not, so keep `POLL_EVERY_MINUTES` set or schedule `npm run poll`.

## Alerts
On the Alerts page, add a watch (words to match, optionally a max price per cigar and/or a minimum discount). A watch fires only for **newly seen** deals, once per deal. You get an in-app alert and, unless `ALERT_EMAILS=off`, an email digest sent from the same Gmail account. (If your own account is the inbox address, you'll only get in-app alerts, to avoid a mail loop.) Each person can pick instant emails, a daily digest or no email on the Account page.

## What has and hasn't been verified
Verified with automated tests and a browser walkthrough using fake mail and a fake model: sender approval, authentication logic, extraction validation, dedupe, search/filters, alerts, accounts, and the UI.

**Not yet verified against the real services** (needs your accounts): the live Gmail IMAP connection, the exact `Authentication-Results` headers Gmail attaches to real retailer mail, a live Claude API call, and how real retailer email layouts extract. Expect some tuning once real promos arrive; `npm run mail:check` and the "Failed to read" list on the Senders page are the starting points.

## Before making it public (open sign-up)
Done already: a 21+ agreement, terms and privacy page, per-address login and request limits, https support. Still needed: a legal review of republishing retailers' promotions to the public, open sign-up with email verification and password reset by email, CAPTCHA or similar abuse protection, and a real host with off-machine backups. Per-email lockout also lets someone lock a friend out for 15 minutes by guessing.
