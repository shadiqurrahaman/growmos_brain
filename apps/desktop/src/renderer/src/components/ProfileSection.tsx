import { Badge, Button, makeStyles, Text, tokens } from "@fluentui/react-components";
import { ArrowClockwise20Regular, Edit20Regular } from "@fluentui/react-icons";
import { openInterview, useInterview } from "./interview";
import { StatusChip } from "./InterviewDialog";

const useStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "12px 16px 8px",
  },
  head: { display: "flex", alignItems: "center", gap: "10px", marginBottom: "4px" },
  grow: { flex: "1" },
  row: {
    display: "grid",
    gridTemplateColumns: "130px minmax(0, 1fr) 110px auto",
    alignItems: "center",
    gap: "12px",
    padding: "8px 0",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  block: { color: tokens.colorNeutralForeground3, fontSize: "12px" },
  main: { minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  preview: { color: tokens.colorNeutralForeground2, fontSize: "13px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

/** Settings > Profile: the 8 interview answers, each editable. */
export function ProfileSection() {
  const s = useStyles();
  const status = useInterview();
  return (
    <section className={s.card} aria-label="Profile">
      <div className={s.head}>
        <Text as="h2" size={400} weight="semibold">
          Profile
        </Text>
        {status && (
          <Badge appearance="tint" color={status.done ? "success" : "informative"}>
            {status.answered}/{status.total}
          </Badge>
        )}
        <span className={s.grow} />
        <Button size="small" icon={<ArrowClockwise20Regular />} onClick={() => openInterview(status?.questions[0]?.id)}>
          Run interview again
        </Button>
      </div>
      {status?.questions.map((q) => (
        <div key={q.id} className={s.row} role="group" aria-label={q.text}>
          <span className={s.block}>{q.blockName}</span>
          <div className={s.main}>
            <Text size={300} weight="semibold">
              {q.text}
            </Text>
            {q.answer && <span className={s.preview}>{q.answer}</span>}
          </div>
          <span>
            <StatusChip status={q.status} />
          </span>
          <Button size="small" appearance="subtle" icon={<Edit20Regular />} aria-label={`Edit: ${q.text}`} onClick={() => openInterview(q.id)}>
            Edit
          </Button>
        </div>
      ))}
    </section>
  );
}
