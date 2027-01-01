/** The real mailboxes: from a saved account to the connector that handles it. */
import { createMailProvider, PRESETS, type FetchLike, type GoogleSignIn, type MicrosoftSignIn } from "./mail";
import type { MailProviderInfo } from "@growmos/shared";
import { UserError } from "../../knowledge";
import type { MailProviderFactory } from "./accounts";

const PASSWORD_TYPES = { gmail: "gmail_app_password", yahoo: "yahoo", zoho: "zoho", imap: "custom" } as const;

const TYPES = { ...PASSWORD_TYPES, outlook: "outlook" } as const;

/** What the connect screen shows. */
export const mailProviderInfos = (): MailProviderInfo[] =>
  (["gmail", "outlook", "yahoo", "zoho", "imap"] as const).map((id) => {
    const { label, summary, help, helpUrl, imapHost, imapPort, smtpHost, smtpPort, smtpSecurity } = PRESETS[TYPES[id]];
    return { id, label: id === "gmail" ? "Gmail" : label, summary, help, helpUrl, password: id !== "outlook", imapHost, imapPort, smtpHost, smtpPort, smtpSecurity };
  });

export function realMailFactory(deps: { fetch: FetchLike; google: GoogleSignIn; microsoft: MicrosoftSignIn }): MailProviderFactory {
  return (account) => {
    const { email, auth, tokens } = account;
    const save = account.saveTokens ?? (() => {});
    if (auth === "google" && tokens) {
      return createMailProvider({ type: "gmail_oauth", email, fetch: deps.fetch, tokens: deps.google.tokenSource(tokens, save) });
    }
    if (auth === "microsoft" && tokens) {
      return createMailProvider({ type: "outlook", email, fetch: deps.fetch, tokens: deps.microsoft.tokenSource(tokens, save) });
    }
    if (account.provider === "outlook") throw new UserError("Use Sign in with Microsoft for this mailbox.");
    const type = PASSWORD_TYPES[account.provider];
    const preset = PRESETS[type];
    return createMailProvider({
      type,
      email,
      username: account.username ?? "",
      password: account.password ?? "",
      imapHost: account.imapHost || preset.imapHost,
      imapPort: account.imapPort ?? preset.imapPort,
      smtpHost: account.smtpHost || preset.smtpHost,
      smtpPort: account.smtpPort ?? preset.smtpPort,
      smtpSecurity: account.smtpSecurity === "starttls" || account.smtpSecurity === "ssl" ? account.smtpSecurity : preset.smtpSecurity,
      saveToSent: preset.saveToSent,
    });
  };
}
