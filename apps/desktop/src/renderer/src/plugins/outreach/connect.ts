import type { MailAccount } from "@growmos/shared";

const OPEN = "growmos:connect-mail";

/** Opens the Connect mailbox dialog (App hosts it); with an account, to connect that one again (`calendar`: to add it). */
export const openConnect = (account?: MailAccount, calendar?: boolean) =>
  window.dispatchEvent(new CustomEvent(OPEN, { detail: { account, calendar } }));

export function onOpenConnect(fn: (account: MailAccount | undefined, calendar: boolean) => void): () => void {
  const h = (e: Event) => {
    const d = (e as CustomEvent<{ account?: MailAccount; calendar?: boolean }>).detail;
    fn(d.account, !!d.calendar);
  };
  window.addEventListener(OPEN, h);
  return () => window.removeEventListener(OPEN, h);
}
