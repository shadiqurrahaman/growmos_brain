import { Badge, Button, makeStyles, Text, tokens } from "@fluentui/react-components";
import { Add20Regular } from "@fluentui/react-icons";
import type { Agent, AgentTemplate } from "@growmos/shared";
import { useEffect, useState } from "react";
import { AgentAvatar, shortModel } from "../components/AgentAvatar";
import { TemplateTiles } from "../components/TemplateTiles";
import { timeAgo } from "../time";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "1200px" },
  top: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "16px" },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "14px 16px",
    textAlign: "left",
    font: "inherit",
    cursor: "pointer",
    background: "#ffffff",
    color: tokens.colorNeutralForeground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd", background: "#f5faff" },
  },
  cardHead: { display: "flex", alignItems: "center", gap: "10px" },
  chips: { display: "flex", gap: "6px", flexWrap: "wrap" },
  time: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  empty: { display: "flex", flexDirection: "column", gap: "12px" },
});

export function AgentsPage({
  openAgent,
  newAgent,
}: {
  openAgent: (id: string) => void;
  /** Opens the New agent dialog, optionally on a template tile or "describe". */
  newAgent: (initial?: string) => void;
}) {
  const s = useStyles();
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);

  useEffect(() => {
    void window.growmos.agents.list().then(setAgents);
    void window.growmos.agents.templates().then(setTemplates);
  }, []);

  if (!agents) return null;
  const name = (id: string | null) => templates.find((t) => t.id === id)?.name ?? null;

  return (
    <div className={s.page}>
      <div className={s.top}>
        <Text as="h1" size={600} weight="semibold">
          Agents
        </Text>
        <Button appearance="primary" icon={<Add20Regular />} onClick={() => newAgent()}>
          New agent
        </Button>
      </div>

      {agents.length === 0 ? (
        <div className={s.empty}>
          <Text weight="semibold">No agents yet</Text>
          <TemplateTiles templates={templates} onPick={(id) => newAgent(id)} />
        </div>
      ) : (
        <div className={s.grid}>
          {agents.map((a) => (
            <button key={a.id} className={s.card} onClick={() => openAgent(a.id)}>
              <span className={s.cardHead}>
                <AgentAvatar name={a.name} />
                <Text weight="semibold">{a.name}</Text>
              </span>
              <span className={s.chips}>
                {name(a.template) && (
                  <Badge appearance="tint" color="brand">
                    {name(a.template)}
                  </Badge>
                )}
                <Badge appearance="outline" color="informative">
                  {shortModel(a.card.model)}
                </Badge>
              </span>
              <span className={s.time}>{timeAgo(a.updatedAt)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
