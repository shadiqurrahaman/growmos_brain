/** The mailbox types the owner can connect, with their servers and limits. */

export type AccountType = "gmail_app_password" | "gmail_oauth" | "outlook" | "yahoo" | "zoho" | "custom";

export type SmtpSecurity = "ssl" | "starttls";

export type AccountPreset = {
  type: AccountType;
  label: string;
  /** Which connector handles it. */
  kind: "imap" | "gmail" | "outlook";
  summary: string;
  help: string;
  helpUrl: string | null;
  /** Default servers; empty for sign-in accounts and for the owner's own server. */
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: SmtpSecurity;
  /** Whether we copy sent mail to the Sent folder ourselves (Gmail already does it). */
  saveToSent: boolean;
  dailyLimit: number;
  /** All attachments of one email together. */
  maxAttachmentBytes: number;
  /** Which calendar this sign-in can also book in. */
  calendar: "google" | "outlook" | null;
};

const MB = 1024 * 1024;

const SIGN_IN = { imapHost: "", imapPort: 993, smtpHost: "", smtpPort: 465, smtpSecurity: "ssl", saveToSent: false } as const;

export const PRESETS: Record<AccountType, AccountPreset> = {
  gmail_app_password: {
    type: "gmail_app_password",
    label: "Gmail (app password)",
    kind: "imap",
    summary: "Needs 2-step verification and an app password.",
    help: "Google Account > Security > 2-Step Verification > App passwords > create one named GrowMos.",
    helpUrl: "https://myaccount.google.com/apppasswords",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpSecurity: "ssl",
    saveToSent: false,
    dailyLimit: 400,
    maxAttachmentBytes: 18 * MB,
    calendar: null,
  },
  gmail_oauth: {
    ...SIGN_IN,
    type: "gmail_oauth",
    label: "Gmail (Sign in with Google)",
    kind: "gmail",
    summary: "Sign in with Google. Can also book meetings.",
    help: "Allow every permission on the Google screen.",
    helpUrl: null,
    dailyLimit: 400,
    maxAttachmentBytes: 18 * MB,
    calendar: "google",
  },
  outlook: {
    ...SIGN_IN,
    type: "outlook",
    label: "Outlook / Microsoft 365",
    kind: "outlook",
    summary: "Outlook.com, Hotmail, Live and Microsoft 365. Can also book meetings.",
    help: "Open the Microsoft page, type the code and allow access.",
    helpUrl: "https://microsoft.com/devicelogin",
    dailyLimit: 250,
    maxAttachmentBytes: 18 * MB,
    calendar: "outlook",
  },
  yahoo: {
    type: "yahoo",
    label: "Yahoo Mail",
    kind: "imap",
    summary: "Needs an app password.",
    help: "Yahoo Account > Account security > Generate app password.",
    helpUrl: "https://login.yahoo.com/account/security",
    imapHost: "imap.mail.yahoo.com",
    imapPort: 993,
    smtpHost: "smtp.mail.yahoo.com",
    smtpPort: 465,
    smtpSecurity: "ssl",
    saveToSent: true,
    dailyLimit: 400,
    maxAttachmentBytes: 18 * MB,
    calendar: null,
  },
  zoho: {
    type: "zoho",
    label: "Zoho Mail",
    kind: "imap",
    summary: "IMAP must be on. With 2-step verification, use an app password.",
    help:
      "Zoho Mail > Settings > Mail Accounts > IMAP Access: enable, then create an app password. " +
      "EU and India accounts use zoho.eu or zoho.in servers.",
    helpUrl: "https://accounts.zoho.com/home#security/app_password",
    imapHost: "imap.zoho.com",
    imapPort: 993,
    smtpHost: "smtp.zoho.com",
    smtpPort: 465,
    smtpSecurity: "ssl",
    saveToSent: true,
    dailyLimit: 250,
    maxAttachmentBytes: 14 * MB,
    calendar: null,
  },
  custom: {
    type: "custom",
    label: "Other / my own mail server",
    kind: "imap",
    summary: "Any mailbox with IMAP and SMTP.",
    help:
      "Your host's mail settings page lists these. IMAP uses port 993 (SSL); SMTP uses 465 (SSL) or 587 (STARTTLS). " +
      "Set up SPF, DKIM and DMARC for your domain so mail isn't marked as spam.",
    helpUrl: null,
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    smtpSecurity: "ssl",
    saveToSent: true,
    dailyLimit: 200,
    maxAttachmentBytes: 14 * MB,
    calendar: null,
  },
};
