export interface RawMail {
  uid: number;
  messageId: string;
  fromAddr: string;
  fromDomain: string;
  subject: string;
  date: Date;
  /** Every Authentication-Results header line, topmost first. */
  authResults: string[];
  html: string | null;
  text: string | null;
}

export interface FetchResult {
  uidValidity: string;
  mails: RawMail[];
}

/** Anything that can hand us new mail. The real one is IMAP; tests use a fake. */
export interface MailSource {
  /** Mail with a UID greater than lastUid. Must not modify the mailbox. */
  fetchSince(lastUid: number): Promise<FetchResult>;
}
