import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { APP_NAME } from "@/lib/brand";
import { getCurrentUser } from "@/auth/session";
import { getDb } from "@/db";
import { unreadCount } from "@/alerts/engine";
import { logoutAction } from "./actions";

export const metadata: Metadata = {
  title: APP_NAME,
  description: "Cigar deals collected from retailer promotional emails.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  const unread = user ? unreadCount(getDb(), user.id) : 0;
  return (
    // suppressHydrationWarning: browser extensions (e.g. Dark Reader) add attributes to <html> before React loads.
    <html lang="en" suppressHydrationWarning>
      <body>
        <header className="site-header">
          <Link href="/" className="brand">{APP_NAME}</Link>
          {user && (
            <nav>
              <Link href="/">Deals</Link>
              <Link href="/alerts">Alerts{unread > 0 && <span className="badge">{unread}</span>}</Link>
              {user.is_admin && <Link href="/senders">Senders</Link>}
              <form action={logoutAction}><button className="linklike">Log out ({user.name})</button></form>
            </nav>
          )}
        </header>
        <main className="container">{children}</main>
        <footer className="site-footer">
          For adults 21+ only. Deals come from retailer emails and can end without notice; confirm price and terms on the retailer&apos;s site.
        </footer>
      </body>
    </html>
  );
}
