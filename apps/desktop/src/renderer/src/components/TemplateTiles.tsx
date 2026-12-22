import { makeStyles, Text, tokens } from "@fluentui/react-components";
import { Sparkle24Regular } from "@fluentui/react-icons";
import type { AgentTemplate } from "@growmos/shared";
import { AgentAvatar } from "./AgentAvatar";

const useStyles = makeStyles({
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "12px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "8px",
    padding: "14px",
    textAlign: "left",
    font: "inherit",
    cursor: "pointer",
    background: "#ffffff",
    color: tokens.colorNeutralForeground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd", background: "#f5faff" },
  },
  describe: {
    width: "40px",
    height: "40px",
    borderRadius: "8px",
    background: "#ebf3fc",
    color: "#0f548c",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  summary: { fontSize: "13px", color: tokens.colorNeutralForeground3 },
});

export const DESCRIBE = "describe";

/** Template tiles + the "Describe the job" tile. */
export function TemplateTiles({ templates, onPick }: { templates: AgentTemplate[]; onPick: (id: string) => void }) {
  const s = useStyles();
  return (
    <div className={s.grid}>
      {templates.map((t) => (
        <button key={t.id} className={s.tile} onClick={() => onPick(t.id)}>
          <AgentAvatar name={t.name} />
          <Text weight="semibold">{t.name}</Text>
          <span className={s.summary}>{t.summary}</span>
        </button>
      ))}
      <button className={s.tile} onClick={() => onPick(DESCRIBE)}>
        <span className={s.describe}>
          <Sparkle24Regular />
        </span>
        <Text weight="semibold">Describe the job</Text>
      </button>
    </div>
  );
}
