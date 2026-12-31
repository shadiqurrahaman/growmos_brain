import { Badge, Button, makeStyles, Text, tokens } from "@fluentui/react-components";
import { Add20Regular, ChevronDown20Regular, ChevronRight20Regular } from "@fluentui/react-icons";
import type { Agent, AgentTemplate } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentAvatar, shortModel } from "../components/AgentAvatar";
import { errorText, useNotify } from "../components/notify";
import { ignoreRepeatClick } from "../components/plugins";
import { TemplateTiles } from "../components/TemplateTiles";
import { pingWaiting } from "../components/waiting";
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
  archived: { display: "flex", flexDirection: "column", gap: "8px", alignItems: "flex-start" },
  rows: {
    alignSelf: "stretch",
    maxWidth: "560px",
    margin: 0,
    padding: 0,
    listStyle: "none",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "8px 12px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    ":last-child": { borderBottom: "none" },
  },
  rowName: { flex: "1", minWidth: 0, overflowWrap: "anywhere" },
});

export function AgentsPage({
  openAgent,
  newAgent,
  toasterId,
}: {
  toasterId: string;
  openAgent: (id: string) => void;
  /** Opens the New agent dialog, optionally on a template tile or "describe". */
  newAgent: (initial?: string) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  // Active and archived together.
  const [all, setAll] = useState<Agent[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [restoring, setRestoring] = useState(false);
  // What to focus once the restored row is gone.
  const focusNext = useRef<string | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const load = useCallback(() => window.growmos.agents.list({ includeArchived: true }).then(setAll), []);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);

  useEffect(() => {
    void load();
    void window.growmos.agents.templates().then(setTemplates);
  }, [load]);
  useEffect(() => {
    if (!focusNext.current) return;
    page.current?.querySelector<HTMLElement>(`[data-focus="${focusNext.current}"]`)?.focus();
    focusNext.current = null;
  }, [all]);

  if (!all) return null;
  const agents = all.filter((a) => a.status === "active");
  const archived = all.filter((a) => a.status !== "active");
  const name = (id: string | null) => templates.find((t) => t.id === id)?.name ?? null;

  async function restore(agent: Agent) {
    if (restoring) return;
    setRestoring(true);
    try {
      await window.growmos.agents.setStatus(agent.id, "active");
      // The next archived row, else the one before, else the restored agent's card.
      const i = archived.findIndex((a) => a.id === agent.id);
      const neighbour = archived[i + 1] ?? archived[i - 1];
      focusNext.current = neighbour ? `restore-${neighbour.id}` : `agent-${agent.id}`;
      pingWaiting();
      notify(`${agent.name} restored`);
      await load();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setRestoring(false);
    }
  }

  return (
    <div className={s.page} ref={page} onClickCapture={ignoreRepeatClick}>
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
            <button key={a.id} className={s.card} data-focus={`agent-${a.id}`} onClick={() => openAgent(a.id)}>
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

      {archived.length > 0 && (
        <div className={s.archived}>
          <Button
            appearance="subtle"
            icon={showArchived ? <ChevronDown20Regular /> : <ChevronRight20Regular />}
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            {`Archived (${archived.length})`}
          </Button>
          {showArchived && (
            <ul className={s.rows} aria-label="Archived agents">
              {archived.map((a) => (
                <li key={a.id} className={s.row}>
                  <AgentAvatar name={a.name} size={32} />
                  <Text className={s.rowName}>{a.name}</Text>
                  <Button data-focus={`restore-${a.id}`} aria-label={`Restore ${a.name}`} disabledFocusable={restoring} onClick={() => void restore(a)}>
                    Restore
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
