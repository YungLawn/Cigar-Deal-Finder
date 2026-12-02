import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "./globals.css";
import { APP_NAME } from "@/lib/brand";
import { getCurrentUser } from "@/auth/session";
import { getDb } from "@/db";
import { unreadCount } from "@/alerts/engine";
import { openFlagCount } from "@/deals/flags";
import { inboxHealth } from "@/ops/health";
import { lastBackup } from "@/ops/backup";
import { logoutAction } from "./actions";

export const metadata: Metadata = {
  title: APP_NAME,
  description: "Cigar deals collected from retailer promotional emails.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  const db = user ? getDb() : null;
  const unread = user?.terms_accepted && db ? unreadCount(db, user.id) : 0;
  const reports = user?.is_admin && db ? openFlagCount(db) : 0;
  // Admins see a banner when the inbox hasn't been read for a day or the last backup failed; the
  // email alert can't help if the same Gmail login is what broke.
  const health = user?.is_admin && db ? inboxHealth(db) : null;
  const backup = user?.is_admin && db ? lastBackup(db) : null;
  return (
    // suppressHydrationWarning: browser extensions (e.g. Dark Reader) add attributes to <html> before React loads.
    <html lang="en" suppressHydrationWarning>
      <body>
        <header className="site-header">
          <Link href="/" className="brand">{APP_NAME}</Link>
          {user?.terms_accepted && (
            <nav>
              <Link href="/">Deals</Link>
              <Link href="/compare">Compare</Link>
              <Link href="/alerts">Alerts{unread > 0 && <span className="badge">{unread}</span>}</Link>
              {user.is_admin && <Link href="/reports">Reports{reports > 0 && <span className="badge">{reports}</span>}</Link>}
              {user.is_admin && <Link href="/users">People</Link>}
              {user.is_admin && <Link href="/senders">Senders</Link>}
              <Link href="/account">Account</Link>
              <form action={logoutAction}><button className="linklike">Log out</button></form>
            </nav>
          )}
        </header>
        {health && !health.ok && (
          <div className="banner" role="alert">
            The inbox hasn&apos;t been read successfully {health.hoursSince !== null ? `for ${health.hoursSince} hours` : "since this app was set up"}. Check the Senders page, the Gmail app password and the Anthropic key.
          </div>
        )}
        {backup?.error && <div className="banner" role="alert">The last database backup failed: {backup.error}</div>}
        <main className="container">{children}</main>
        <footer className="site-footer">
          For adults 21+ only. Deals come from retailer emails and can end without notice; confirm price and terms on the retailer&apos;s site. <Link href="/terms">Terms and privacy</Link>
        </footer>
      </body>
    </html>
  );
}
