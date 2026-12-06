# Changelog

## 1.13.1 — One-time personal codes are sign-up offers (2026-12-06)
- **An offer with a one-time personal code is hidden like other sign-up offers**, whatever its title says. JR Cigars' welcome email ("15% off your order with code LTWSEPU-A5HW-MHFD-KM7W-3CT2") slipped past the welcome/first-order wording. A personal code has three or more dash-separated groups, at least two of them mixing letters and digits; shared codes such as "SHIP5", "WELCOME10", "CYBER-MON-DAY" or "BF-2026" don't match. Saved ones are removed once on first start.
- 192 tests.

## 1.13.0 — Rules learned from the first week of deals (2026-12-06)
- **Sign-up and standing offers are hidden.** Welcome and first-order codes ("10% off your first order", "20% off your next order" welcome offers), subscriber and birthday offers, and permanent programs such as "Military and First Responders 10% off" are no longer recorded as deals: they come from signing the deals inbox up to each shop, are often single-use for that inbox, and never really end. The reader is told to skip them, anything that still comes back is dropped before it is saved, and saved ones are removed once on first start. A cigar on sale whose fine print mentions new customers is still a deal, and so is a "Veterans Day sale".
- **No misleading price per cigar.** A price is only divided into a price per cigar when the pack size really says how many cigars it buys. Not for coupons, shipping offers ("3-Day Shipping for $5" was "$5.00 each") or accessories; not for a box, bundle, mazo or assortment of unknown size ("Grande-y-Gordo Mazos" was "$23.50 each"); and not for an unbranded "starting at" price for a mix of packs, bundles or boxes. "Starting at $2.79 per stick" keeps its per-stick price. Such deals no longer sort by price per cigar or appear in Compare, and saved ones are corrected once on first start. A "starting at" price now reads **"from $11.99"**.
- **Same sale, same end date: one deal.** For shops whose pages the link checker can't open (Bestcigarprices), deals from the same shop with the same stated end date and matching titles are merged: titles that mostly match, or one title's distinctive words all within the other's when both give the same discount. The copy with a price, or the more specific title, is kept. "130+ Cigar Samplers" (three rows) is now one; the two unpriced "Nub" headers are one, while the priced Nub 15-cigar sampler stays its own deal. Different prices or discounts are never merged.
- **No borrowed estimates.** A shop with no end-date history of its own (Cigarsinternational, Gothamcigars, Atlanticcigar) used to get other shops' average ("Estimate from 47 past retailer deals"), which came mostly from shops that state their end dates. It now shows "End date not stated" until it has its own history (dates set from its page, or deals that drop out of its emails). Its own email's wording ("24 hour sale", "last call") still counts.
- **Accuracy is scored where estimates are shown.** The Senders page's accuracy table now scores only end dates set from a shop's page: those deals had no end date in their email, which is when an estimate is shown. Shops that state end dates in every email aren't scored.
- 191 tests.

## 1.12.1 — Real buttons instead of underlined text (2026-12-04)
- **Every underlined action is now a button, easy to tap on a phone** (at least 44 pixels tall on small screens): "View at …" (highlighted as the main action), "Compare prices", "Watch this", "Sign in to watch", "Alert me when … goes on sale", "Clear end date", "Mark all read", "Pause"/"Resume", "Delete", "Reset password", "Remove", the report buttons ("Mark fixed", "Dismiss", "Mark ended", "Hide deal"), "Open at …", Compare's "View", and on the Senders page "Re-read emails that were skipped", "Block …", "Retry", "Send a test email" and "Re-check links now" (which had no styling at all). Destructive ones keep their red text.
- The "Set end date" and "Looks wrong?" toggles on deals look and tap like buttons too.
- Links inside sentences (terms, "Back to all deals") and the menu items are unchanged.
- 186 tests.

## 1.12.0 — Warning emails set in the app (2026-12-03)
- **Senders page: "Warning emails"** (admins only). Shows where the warnings (inbox not read for a day, deals not being read) are going and why, lets an admin type the addresses (several separated by commas), and has a **"Send a test email"** button. Saved addresses take priority over `ALERT_TO` in `.env.local`; clearing the box falls back to `ALERT_TO`, then to the admin accounts' emails. Anything that isn't an email address is refused with a message, and at most 10 addresses are kept.
- `npm run alert:test` uses the same addresses and says where they came from.
- 186 tests.

## 1.11.1 — Choose where warnings go (2026-12-03)
- **`ALERT_TO` setting.** The app's warning emails (inbox not read for a day, deals not being read) go to the addresses in `ALERT_TO` in `.env.local` (one, or several separated by commas). When it isn't set they go to every admin account's email, as before. This lets the admin account keep using the promo inbox while warnings reach an inbox someone reads. Entries that aren't email addresses are ignored. Watch alerts (new deals) still go to each person's account email.
- `npm run alert:test` uses the same addresses.
- 185 tests.

## 1.11.0 — Testable alerts, and an alert when deals stop being read (2026-12-03)
- **`npm run alert:test`** sends a test copy of the "inbox not checked for a day" alert to every admin, through the same mail login and addresses the real alert uses, so it can be checked without breaking anything. It also prints when the inbox was last checked successfully and whether deals are being read. It changes nothing in the database and reports each address it sent to, or why a send failed.
- **"Deals not being read" email.** When the inbox can be read but its deals can't (an Anthropic key that was revoked, credit that ran out, or the service being down), inbox checks still succeed, so the 24-hour inbox alert never fired; only the Senders page showed it. Admins are now emailed once this has lasted 6 hours, with the reason, and once a day while it lasts. It resets as soon as an email is read again.
- The inbox alert's list of common causes no longer mentions the Anthropic key (that has its own alert now).
- 185 tests.

## 1.10.0 — "Last call" wording, and dropped-out deals teach the estimates (2026-12-03)
- **"Ending soon" wording sets the estimate.** "Last call", "last chance", "final hours", "about a day left", "ends tomorrow" and "closes tomorrow (morning)" mean the day after the email that said it; "last day", "final day" and "ends today" mean that day. These are usually said in a later email about a deal that is already running, so they count from the most recent email, not the first. The email's own end wording (the "ends" text stored with each deal) is now read along with the title and conditions, for these and for the existing "24 hour sale", "today only" and monthly rules.
- **Deals that drop out of a shop's emails now teach the estimates.** A deal that was in at least 3 of a shop's emails and is missing from its last 4 emails with deals already read "Probably over"; its run (first to last email) now also counts as an observed run, right away instead of after 14 days without an ad. This matters most for shops that never state end dates. As before, shops with at least 3 stated end dates learn from those.
- 184 tests.

## 1.9.1 — Same coupon code, same offer (2026-12-03)
- **Two deals from one retailer with the same coupon code for the same discount or price are merged**, however differently the emails title them ("10% off store-wide welcome offer (code M2SM-VSB4-IM5W)" and "10% off your first order (new subscriber code M2SM-VSB4-IM5W)"). Codes are compared ignoring case. The same code for a different discount stays separate, as does a code that comes back after the earlier offer ended. This works without a link check, so it also covers offers whose links open a home page.
- 182 tests.

## 1.9.0 — One deal per page, a "dropped out" signal and an accuracy readout (2026-12-03)
- **The same deal advertised twice is shown once.** When a later email re-headlines a deal or words it differently, it used to be saved as a second deal (two "Romeo Versus The World 5v5 Smash Packs" side by side). After each link check, deals from the same retailer whose links open the same shop page and whose titles mostly match are merged into the newer one, which keeps the current price, title and link. The merged deal counts from its first email, so end-date learning sees the real run length, and watches' alerts follow it. Left alone: home pages, deals with clearly different titles on a shared page, and a page that comes back after its earlier run ended (its stated end passed, it was marked ended, or it went unadvertised for more than 4 days). The check log shows "n duplicates merged (same page)".
- **A deal that drops out of a shop's emails reads "Probably over".** Some retailers keep listing their current deals in every email. A deal that was in at least 3 of a sender's emails and is missing from that sender's last 4 emails with deals now reads "Probably over · Was in 7 emails, but not in this shop's last 4". Emails without deals and other senders don't count, and a deal seen in only one or two emails is unaffected. A stated or admin-set end date still wins.
- **Senders page: "How accurate the estimates have been".** For each retailer with at least 4 known end dates (stated in an email or set from the shop's page), every one is estimated from that retailer's other known deals, as if its own date were missing, and compared with when it really ended: how many ended inside the likely window, the typical miss in days, and how many guesses were too early or too late.
- 181 tests.

## 1.8.1 — Subscriptions are not deals (2026-12-03)
- **Cigar clubs and other subscriptions are left out.** Offers billed or shipped on a schedule ("Matched cigar club: 4 cigars per month", "Cigar of the Month Club", "$29.99/mo", memberships, subscribe-and-save, auto-ship) are no longer recorded as deals. The reader is told to skip them, and anything that still comes back is dropped before it is saved. A one-off product for this month ("Sammy's Sampler of the Month: December Selection") is still a deal, and so is a product with "Club" in its name ("Davidoff Club Cigarillos").
- **Subscription deals already saved are removed once** on first start.
- 177 tests.

## 1.8.0 — Admin end dates and monthly offers (2026-12-03)
- **"Set end date" on each deal (admins only).** When a shop's own page shows when a deal ends (Cigarpage's "Live deal ending in" countdown, for example), open "Set end date" on the deal, pick the last day and save. The deal then shows "Ends in 3 days · from the shop's page", and the date counts as a stated end date, so it **teaches the end-date estimates** for that retailer. A later email never overwrites it; "Clear end date" removes it. Setting a date on a deal marked ended makes it current again. Dates before the deal was first advertised, or more than three months after, are refused.
- **Monthly offers run to the end of their month.** "Sampler of the Month", "Cigar of the Month", "Deal of the Month", "monthly special", "this month only" and "all month" now set the estimate to the month's last day, ahead of the retailer's average: "Likely ends ~Thu, Dec 31 · Estimate from “Sampler of the Month” in the email". A month named with it ("December Selection 2026") is used when it is the month the deal was first seen or the next one.
- Database: a new `end_set_at` column on deals, added automatically on first start.
- 175 tests.

## 1.7.0 — More accurate end-date estimates (2026-12-03)
- **Deals are dated by when the email was sent, not when the app read it.** Emails are sometimes read hours later (an evening email the next morning, for example, when a check is busy or the day's token budget is used up). Deals were dated by the read time, so learned run lengths came out up to a day short and estimates ended too early. First-seen and last-seen now come from the email's own date (never a future one), and an older email read late never moves them the wrong way.
- **Existing deals are re-dated once** on first start: each deal's first-seen time moves back to when its first email was sent, so the estimates learn from corrected history straight away.
- **Estimates show a likely window when a retailer's past runs vary.** Instead of one confident day, the label gives the middle half of that retailer's past run lengths: "Likely ends Dec 4–7", then "Could end any day, likely by Dec 7" once inside the window, and "Probably over" after it. Retailers whose deals all run the same length still get a single day. The detail reads, for example, "Estimate from 14 past Cigarpage deals (most ran 1–4 days, typically ~4)".
- 173 tests.

## 1.6.0 — "Mark ended" for reported deals (2026-12-03)
- **Reports page: "Mark ended".** For a deal reported as over (for example its sale page is gone) when the email gave no end date. The deal leaves the current deals, Compare and the filter lists, and reads **"Ended · Marked over Thu, Dec 3; the exact end date is unknown"**. It still appears with "Show ended" and keeps its place in price history. Unlike "Hide deal", nothing is removed.
- **No end date is guessed.** Marking a deal ended records only the day it was marked, not an end date, so it teaches the end-date estimates nothing: a guessed date would make a retailer's typical run look shorter than it is.
- If a later email advertises the same deal again, the mark is cleared and the deal is current again.
- Database: a new `ended_on` column on deals, added automatically on first start.
- 170 tests.

## 1.5.2 — End-date estimates refresh when an end date is edited (2026-12-03)
- **Fix:** the learned run lengths were reused until a deal was added or re-seen, so end dates recorded directly on existing deals did not change estimates until the next new email or a restart. They now refresh as soon as any end date is added or changed.
- 167 tests.

## 1.5.1 — Estimates that read a sale's stated length, and no stale links (2026-12-03)
- **End-date estimates use a sale's stated length.** When an email gave no end date, the estimate used only the retailer's average run. Now, if the deal's own wording states how long it lasts (**"24, 48 or 72 hour sale"**, "for the next 24 hours", **"today only"**, **"flash sale"**), that sets the date instead, and the label quotes the phrase: "Estimate from “24 hour sale” in the email; it gave no end date". A sale that wording says is over reads "Probably over". Holiday names ("Cyber Monday clearance", "Black Friday weekend") and "weekend" are deliberately **not** used: they name the sale rather than end it, and retailers often extend them. Shipping wording such as "ships within 24 hours" is ignored.
- **A deal's link no longer keeps an old destination.** When a newer email gives an existing deal a different link, the destination found by the link checker for the old link is no longer shown for the new one (it is often a sale that has since ended). Until the new link is checked, visitors see no "View" link on that deal and signed-in people get the new email link with tracking removed.
- 167 tests.

## 1.5.0 — Price-drop marker (2026-12-03)
- **"↓ 10% since last time"** appears on a deal (and on the Compare page) when a retailer's price for the same cigar is lower than that retailer's previous price for it. It only counts drops of 5% or more, compares like with like (same wrapper, same shop), and needs no minimum history, so it shows from the second sighting. Hovering it shows the earlier price and date. It sits beside the existing "Lowest we've seen" badge, which looks at every price ever recorded and still needs three earlier prices over a week.
- 164 tests.

## 1.4.1 — Fonts (2026-12-03)
- **Pacifico** (a flowing script, to echo the smoke in the logo) for the app name in the header.
- **Lora** (a warm serif) for page headings and deal titles. Body text, prices, dates, buttons and form fields stay in the system sans-serif so details are quick to scan.
- Both fonts are files inside the app (`src/app/fonts`, with their SIL Open Font License texts), served from the app itself, so nothing is fetched from another site and the content security policy is unchanged.
- 163 tests.

## 1.4.0 — An icon (2026-12-03)
- **New mark:** a small cigar with smoke curling into an S.
- **Browser tab icon** (SVG, with an `.ico` fallback) and an **iPhone/iPad icon** (`apple-icon.png`) for when someone adds the site to their home screen by hand. No web-app manifest or offline mode was added.
- **Header:** the mark sits beside the app name. Its smoke follows the page's text colour, so it reads in both light and dark mode.
- **Login page:** a larger mark above the form. **Menu:** a small mark at the top of the slide-out menu.
- **Empty states and a "Page not found" page** show the mark.
- **README** has the icon at the top (`docs/smoke-signal-icon.svg`).
- 162 tests.

## 1.3.1 — Link cleaning catches `trk_` tracking (2026-12-03)
- Deal links from a retailer that marks newsletter links with `trk_msg`, `trk_contact`, `trk_sid` and `trk_link` parameters now have them removed. Parameter names are now recognised by the words in them (track, contact, subscriber, recipient, click, sid, uid and similar), and a code of 20 or more letters and digits is treated as a tracking code. Coupons, sizes and other shop options are kept.
- 160 tests.

## 1.3.0 — Cleaner deal links and a snapshot before every update (2026-12-03)
- **Deal links no longer carry email tracking codes.** Newsletter links usually contain a code that identifies the subscriber. The app now shows where a link actually leads (the destination the link checker found, not the email's tracking redirect) with campaign, click and recipient-looking parameters removed (`utm_*`, `fbclid`, `mc_eid`, email addresses, long opaque codes and similar). Coupon and product options are kept. Until a link has been checked, visitors who aren't signed in see no "View" link on that deal, and signed-in people get the email link with tracking removed. The original link is still stored for the link checker, and admins still see it on the Reports and Senders pages.
- **`npm run backup:snapshot`** writes an extra, timestamped copy (`pre-deploy-YYYY-MM-DD-HHMMSS.db`) every time it runs, beside the once-a-day copies, and keeps the newest 10 (`SNAPSHOT_KEEP`). Meant to be run just before updating, so there is always a copy from immediately before a database change. The daily backups are unchanged.
- 159 tests.

## 1.2.0 — Browse before signing in, usernames and a greeting (2026-12-03)
- **Deals and Compare are open to visitors.** Anyone can browse and search deals and compare prices without an account, so the app's value is visible at a glance. Alerts, Account, Log out, Reports, People and Senders appear only after signing in. Visitors see "Sign in to watch" on deals instead of Watch and Report; everything else on those pages still works. Signed-in people who haven't yet accepted the 21+ terms are still sent to `/welcome`; the 21+ notice stays in the footer for everyone.
- **Usernames.** Every account has a unique username (3-30 letters, numbers, dots, underscores or hyphens; not case-sensitive). Existing accounts get one automatically from their email (for example `sam.smith` from `sam.smith@example.com`, with a number added if taken). Change it on the Account page; admins can pick one when adding a person (`--username` for `npm run user:add`), otherwise one is derived.
- **Sign in with a username or an email**, plus the password. The 5-failures-per-15-minutes limit counts both ways in together, per account.
- **Greeting in the header:** "Good morning/afternoon/evening, *username*", by the hour in `APP_TIMEZONE`. Visitors see Deals, Compare and Sign in.
- **Page menu:** a hamburger menu on the left holds the page links (Deals, Compare, Alerts, Account and, for admins, Reports, People and Senders), with a badge on the button when there are unread alerts or open reports. Works on phones.
- **Light/dark toggle** in that menu. It follows the device setting until you choose, then remembers your choice (a small `cc_theme` cookie).
- The Watch button no longer sits inside a paragraph (invalid HTML that caused a hydration warning).
- Times on the Senders page ("Last check", "Reading was stopped at…") now show in `APP_TIMEZONE` instead of the server's own timezone.
- Account page: the alert-email radio buttons now sit next to their labels, and the section headings have breathing room.
- Logging out now returns to the Deals page.
- 154 tests.

## 1.1.1 — Safeguards for a small group of users (2026-12-02)
- **21+ agreement:** everyone confirms they are 21 or older and accepts the terms once, at first sign-in (`/welcome`). The time is recorded. Existing accounts are asked on their next visit.
- **Terms and privacy page** (`/terms`), readable without signing in and linked from the footer and login page.
- **Request limit per address:** a runaway script or scan is slowed with a 429 after 300 requests a minute from one address (`RATE_LIMIT_PER_MINUTE`, 0 = off). Needs `CLIENT_IP_HEADER`, like the login limit.
- **`npm run start:private`:** serves on this computer only (127.0.0.1), for use behind a proxy.
- 149 tests.

## 1.1.0 — Compare prices, price history, accounts and safety nets (2026-12-02)
**For finding deals**
- **Compare page:** the same cigar (brand, line and size; wrapper variants kept apart) matched across retailers and ranked by price per cigar, with the saving over the next-cheapest retailer. Cigars only one retailer has can be shown too. Deals that are reported wrong, hidden or have a broken link are never shown as "best".
- **Price history:** every price seen for a cigar is kept already; each deal now shows a small price line and a "Lowest we've seen" badge. The badge appears only when at least three earlier prices over at least a week back it up.
- **Watch this:** one click on a deal card creates a watch for that brand, line and size.
- **Wrong deal:** friends can report a deal that was read wrongly (wrong price, cigar or pack, over, other). Admins get a Reports page with Mark fixed, Dismiss, and Hide deal.
- **Phone layout:** single-column filters, larger tap targets, nothing wider than the screen.

**For running it**
- **Backups:** one consistent copy of the database a day (`data/backups`, newest 7 kept, `npm run backup` to make one now). `BACKUPS=off`, `BACKUP_DIR` and `BACKUP_KEEP` adjust it.
- **Failure alerts:** if no inbox check succeeds for 24 hours, admins get an email (at most once a day) with the last error; admins also see a red banner on every page, and one for a failed backup.
- **People page (admin):** list, add, reset password and remove. New and reset accounts get a one-time temporary password shown once.
- **Account page:** everyone can choose instant emails, a daily digest (sent after 8 am in the app's timezone) or no email, and change their own password.

**Under the hood**
- Database changes are applied automatically on start (new `product_key`, `hidden`, `email_mode` columns and a `deal_flags` table); existing data is kept and cigars are matched at the first start.
- 147 tests. Measured on a production build with 20,000 deals: deals page about 0.2 s, compare page 0.1 s once cached.

## 1.0.1 — Lower model spend, ready for a few friends (2026-12-02)
- Failures are no longer all retried three times at full price: temporary ones retry (up to 6 times, pausing after two in a row), a cut-off answer is not retried, an odd answer gets one more try.
- A bad API key, wrong model name or empty account now stops the check and leaves emails untouched (they used to be marked failed); the Senders page shows why.
- New `DAILY_TOKEN_BUDGET` hard limit; usage is now counted per local day instead of UTC.
- Web lookups of wrappers are now off unless `REFERENCE_LOOKUP=on` (they were on by default). Saved answers are still used.
- Login attempts are now also limited per visitor address (20 failures / 15 min), on top of the per-email limit. Needs `CLIENT_IP_HEADER` when the app is behind a proxy; unset, behaviour is unchanged.
- Pages ask search engines not to index them (`X-Robots-Tag`, `robots.txt`).
- Checked: watches and alerts are scoped to their owner on every read and write; Senders and all inbox actions are admin-only.
- Measured on a production build with 20,000 deals: pages 0.1 s, 20 simultaneous visitors all served within 2 s.

## 1.0.0 — Smoke Signal (2026-12-01)

First stable version, and the new name (previously "Cheap Cigars").

**What it does**
- Reads a dedicated Gmail inbox of retailer promotional emails over IMAP, trusting only approved senders whose mail passes Gmail's authentication checks.
- Extracts deals with the Claude API: priced deals, percent-only deals and store-wide promos, reading text and banner images; one deal per offer.
- Search and filter by text, retailer, brand, type, vitola, wrapper, price each, discount, ending soon; sort; show ended.
- Wrapper lookup from a growing cigar reference table (web lookup optional) and CSV import.
- Estimated end dates learned from each retailer's own history.
- Watches with in-app alerts and email digests.
- Duplicate detection (exact and fuzzy, including a headline percentage vs. the same product's price).
- Deal links: each email's own link per deal, filled in from the email layout when the model leaves it out; personalised recommendation grids are ignored.
- Automatic link checking: each new link is opened once and compared with the deal; mismatches and broken links are flagged, with a filter and a review panel.
- Cost controls: skip identical resends, remember banner images, trim boilerplate, per-check caps, usage panel.

**Hardening in this release**
- Login: password hashing no longer blocks the server, attempts are counted before checking, concurrent checks are capped.
- Link checker: size limit counts decompressed bytes (compressed-bomb protection); one overall deadline per request; only one run at a time.
- Per-request Content-Security-Policy with script nonces; HSTS and Secure cookies switch on automatically for an https `APP_BASE_URL`.
- Database file made owner-only; sessions and old banner memory pruned.

**Performance in this release**
- Home page: end-length statistics were taking ~2.4 s at 20,000 deals; now ~130 ms when recomputed and ~1 ms when cached.
- Logged-in user looked up once per request; SQLite tuned for WAL; link checks run across websites in parallel.

**Known limits**
- Personalised "recommended for you" products in emails can't be tracked.
- The live web-lookup adapter and the live Gmail/Claude connections are not verified against real services in automated tests.
- Login lockout is per email, not per IP.
- Some stores block automated visits; their links show as "couldn't be confirmed".
