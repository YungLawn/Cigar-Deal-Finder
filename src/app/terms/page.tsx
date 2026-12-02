import Link from "next/link";
import { APP_NAME } from "@/lib/brand";

export const metadata = { title: `Terms and privacy · ${APP_NAME}` };

/** Public on purpose: people should be able to read this before they sign in. */
export default function Terms() {
  return (
    <article className="panel prose">
      <h1>Terms and privacy</h1>
      <p className="muted">{APP_NAME} is a private preview shared by invitation.</p>

      <h2>Who it&apos;s for</h2>
      <p>You must be 21 or older to use {APP_NAME}. It lists cigar promotions and is meant for adults only.</p>

      <h2>What it is, and isn&apos;t</h2>
      <ul>
        <li>{APP_NAME} does not sell anything. Deals link to retailers&apos; own websites, and any purchase is between you and the retailer.</li>
        <li>Deals are read automatically from retailers&apos; promotional emails. Prices, sizes and end dates can be wrong or out of date. Always confirm on the retailer&apos;s site, and use &quot;Looks wrong?&quot; to tell us about a mistake.</li>
        <li>It is a preview: it may change, be unavailable, or be shut down at any time.</li>
        <li>Cigars and other tobacco products carry health risks and legal restrictions that vary by place. You are responsible for following the laws where you live.</li>
      </ul>

      <h2>What we keep</h2>
      <ul>
        <li>Your name and email, your password (stored only as a one-way hash), your watches and alerts, any reports you send, and the time you accepted these terms.</li>
        <li>A login cookie that keeps you signed in. There are no advertising or analytics trackers.</li>
        <li>Alert emails are sent from the site&apos;s own mailbox. You can switch them to a daily digest or turn them off on your Account page.</li>
        <li>Nothing about you is sold or shared. Links to retailers may carry the retailer&apos;s own tracking, which the retailer can see when you click.</li>
        <li>Database backups are kept by the owner and contain the same information.</li>
      </ul>

      <h2>Your choices</h2>
      <p>Ask the person who invited you to remove your account and everything attached to it at any time.</p>

      <p><Link href="/">Back</Link></p>
    </article>
  );
}
