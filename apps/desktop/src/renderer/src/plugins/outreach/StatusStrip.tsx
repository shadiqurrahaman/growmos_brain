import { Button, makeStyles, tokens } from "@fluentui/react-components";
import type { MailAccount } from "@growmos/shared";
import { useCardStyles } from "../../components/cardStyles";
import { errorText, useNotify } from "../../components/notify";
import { openGeneralSettings } from "../../components/plugins";
import { openConnect } from "./connect";

const useStyles = makeStyles({
  strip: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    flexWrap: "wrap",
    padding: "6px 12px",
    background: "#fdf3e9",
    color: "#6b2f05",
    borderRadius: tokens.borderRadiusLarge,
  },
});

/** Why outreach stands still, with the button that fixes it. Only the most important problem. */
export function StatusStrip({ active, paused, accounts, toasterId }: { active: boolean; paused: string | null; accounts: MailAccount[]; toasterId: string }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const problem = !active
    ? {
        text: "Outreach is off",
        action: "Turn on",
        run: () => void window.growmos.plugins.enable("outreach").catch((err: unknown) => notify(errorText(err), "error")),
      }
    : paused
      ? { text: paused, action: "AI settings", run: openGeneralSettings }
      : accounts.some((a) => a.status === "ok")
        ? null
        : accounts.length
          ? { text: "Mailbox needs reconnecting", action: "Reconnect", run: () => openConnect(accounts[0]) }
          : { text: "No mailbox connected", action: "Connect", run: () => openConnect() };
  if (!problem) return null;
  return (
    <div className={c.strip} role="status">
      <span className={s.grow}>{problem.text}</span>
      <Button size="small" onClick={problem.run}>
        {problem.action}
      </Button>
    </div>
  );
}
