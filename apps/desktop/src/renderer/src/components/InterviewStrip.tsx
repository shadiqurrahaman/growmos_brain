import { Button, makeStyles, tokens, Tooltip } from "@fluentui/react-components";
import { DismissRegular, PersonInfo20Regular } from "@fluentui/react-icons";
import { errorText, useNotify } from "./notify";
import { openInterview, reminderVisible, useInterview } from "./interview";

const useStyles = makeStyles({
  strip: {
    flex: "none",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "4px 8px 4px 16px",
    background: "#ebf3fc",
    color: "#0c3b5e",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    fontSize: "13px",
  },
  grow: { flex: "1" },
});

/** Thin reminder above a chat while the profile interview is unfinished. */
export function InterviewStrip({ toasterId, hideWhenFresh }: { toasterId: string; hideWhenFresh?: boolean }) {
  const s = useStyles();
  const status = useInterview();
  const notify = useNotify(toasterId);
  if (!reminderVisible(status)) return null;
  // Home shows the welcome card instead while nothing has been touched.
  if (hideWhenFresh && status.answered === 0 && status.skipped === 0) return null;

  return (
    <div className={s.strip} role="region" aria-label="Profile reminder">
      <PersonInfo20Regular />
      <span>{status.answered < 4 ? "Agents know little about you" : `Profile ${status.answered}/${status.total}`}</span>
      <Button size="small" appearance="transparent" style={{ color: "#0f548c", fontWeight: 600 }} onClick={() => openInterview()}>
        Continue
      </Button>
      <span className={s.grow} />
      <Tooltip content="Hide for today" relationship="label">
        <Button
          size="small"
          appearance="subtle"
          icon={<DismissRegular />}
          onClick={() => void window.growmos.interview.hideReminder().catch((err: unknown) => notify(errorText(err), "error"))}
        />
      </Tooltip>
    </div>
  );
}
