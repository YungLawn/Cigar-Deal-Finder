/**
 * Anyone can put any "From:" on an email. Gmail checks SPF/DKIM/DMARC when mail arrives
 * and records the verdict in an Authentication-Results header. We trust ONLY that verdict,
 * and only when the header names Gmail's own receiving servers, because a sender can also
 * write a fake Authentication-Results header into the message body they send us.
 */
const TRUSTED_AUTHSERV_ID = "mx.google.com";

const aligned = (signer: string, fromDomain: string) =>
  signer === fromDomain || fromDomain.endsWith(`.${signer}`) || signer.endsWith(`.${fromDomain}`);

/**
 * True when the receiving server verified the message really came from (a domain
 * aligned with) the From address: DMARC pass, or a passing DKIM signature by that domain.
 * SPF alone is not enough. `authResults` is topmost-header-first; only the first header
 * from the trusted server counts (the topmost one is the one Gmail added itself).
 */
export function senderAuthenticated(authResults: string[], fromDomain: string): boolean {
  for (const raw of authResults) {
    const value = raw.replace(/^authentication-results:\s*/i, "").replace(/\r?\n\s+/g, " ");
    const [head, ...results] = value.split(";").map((s) => s.trim());
    if (head?.split(/\s+/)[0]?.toLowerCase() !== TRUSTED_AUTHSERV_ID) continue;

    for (const r of results) {
      if (/^dmarc=pass\b/i.test(r)) return true;
      if (/^dkim=pass\b/i.test(r)) {
        const signer = (r.match(/header\.d=([^\s;]+)/i)?.[1] ?? r.match(/header\.i=@?([^\s;]+)/i)?.[1] ?? "").toLowerCase();
        if (signer && aligned(signer, fromDomain)) return true;
      }
    }
    return false;
  }
  return false;
}
