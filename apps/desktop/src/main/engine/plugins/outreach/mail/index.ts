/** The mailbox connectors. The outreach engine only needs `MailProvider` from types.ts. */
import type { ApiOptions } from "./api";
import { GmailProvider } from "./gmail";
import { ImapSmtpProvider, type ImapSmtpAccount, type ImapSmtpOptions } from "./imapSmtp";
import { OutlookProvider } from "./outlook";
import { PRESETS, type AccountType } from "./presets";
import type { MailProvider } from "./types";

export type MailAccountConfig =
  | ({ type: "gmail_app_password" | "yahoo" | "zoho" | "custom" } & ImapSmtpAccount &
      Pick<ImapSmtpOptions, "onSentCopyFailed">)
  | ({ type: "gmail_oauth"; email: string } & ApiOptions)
  | ({ type: "outlook"; email: string } & ApiOptions);

/** Keep one provider per account: an IMAP one remembers which messages it has looked at. */
export function createMailProvider(config: MailAccountConfig): MailProvider {
  const { maxAttachmentBytes } = PRESETS[config.type];
  if (config.type === "gmail_oauth" || config.type === "outlook") {
    const options = { ...config, maxAttachmentBytes };
    return config.type === "outlook" ? new OutlookProvider(options) : new GmailProvider(options);
  }
  // Google shows app passwords in groups of four; the spaces are not part of them.
  const password = config.type === "gmail_app_password" ? config.password.replace(/\s+/g, "") : config.password;
  return new ImapSmtpProvider({ ...config, password }, { maxAttachmentBytes, onSentCopyFailed: config.onSentCopyFailed });
}

export type { AccountType };
export { PRESETS, type AccountPreset, type SmtpSecurity } from "./presets";
export { Api, type ApiOptions, type FetchLike, type TokenSource } from "./api";
export { GmailProvider } from "./gmail";
export { OutlookProvider } from "./outlook";
export { ImapSmtpProvider, type ImapSmtpAccount, type ImapSmtpOptions } from "./imapSmtp";
export { type TokenSet } from "./oauth";
export { GoogleSignIn, type GoogleClient } from "./oauthGoogle";
export { MicrosoftSignIn, type MicrosoftClient, type DeviceSignIn } from "./oauthMicrosoft";
export { htmlToText, isAddress, stripQuoted } from "./message";
export { LoginError, MESSAGE_GONE } from "./errors";
export * from "./types";
