import type { MailAccount } from "@growmos/shared";
import { useEffect, useState } from "react";
import { onOpenConnect } from "./connect";
import { ConnectMailDialog } from "./ConnectMailDialog";

/** Connect mailbox: from Leads, Settings, an email card and the Setup window. */
export function OutreachDialogs({ toasterId }: { toasterId: string }) {
  const [connect, setConnect] = useState<{ account?: MailAccount; calendar?: boolean } | null>(null);
  useEffect(() => onOpenConnect((account, calendar) => setConnect({ account, calendar })), []);
  if (!connect) return null;
  return (
    <ConnectMailDialog key={connect.account?.id ?? "new"} account={connect.account} calendar={connect.calendar} toasterId={toasterId} onClose={() => setConnect(null)} />
  );
}
