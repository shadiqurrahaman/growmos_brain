import { Badge, makeStyles, Text, tokens } from "@fluentui/react-components";
import { Bot20Regular, CheckmarkCircle24Regular, ChevronRight16Regular } from "@fluentui/react-icons";
import type { Agent, Plan, Suggestion, Task } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { AgentAvatar } from "../components/AgentAvatar";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { errorText, useNotify } from "../components/notify";
import { PlanCard } from "../components/PlanCard";
import { SuggestionCard } from "../components/SuggestionCard";
import { TaskDrawer } from "../components/TaskDrawer";
import { DueChip } from "../components/taskUi";
import { timeAgo } from "../time";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "20px", maxWidth: "900px" },
  group: { display: "flex", flexDirection: "column", gap: "8px" },
  head: { display: "flex", alignItems: "center", gap: "8px" },
  who: { display: "flex", alignItems: "center", gap: "8px" },
  list: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    overflow: "hidden",
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    width: "100%",
    padding: "10px 14px",
    border: "none",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
    background: "transparent",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    cursor: "pointer",
    ":first-child": { borderTop: "none" },
    ":hover": { background: "#f5faff" },
  },
  title: { flex: "1 1 200px", minWidth: 0, fontWeight: 600, overflowWrap: "anywhere" },
  agent: { display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "13px", color: tokens.colorNeutralForeground2 },
  time: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  empty: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "48px 24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "10px",
    color: "#107c10",
  },
});

type Data = { plans: Plan[]; reviews: Task[]; fixes: { agent: Agent; items: Suggestion[] }[] };

export function ApprovalsPage({ toasterId }: { toasterId: string }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [data, setData] = useState<Data | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, plans, reviews] = await Promise.all([
        window.growmos.agents.list(),
        window.growmos.plans.list({ status: "pending" }),
        window.growmos.tasks.list({ status: "review" }),
      ]);
      setAgents(list);
      const all = await Promise.all(
        list.map(async (agent) => ({
          agent,
          items: await window.growmos.suggestions.list({ agentId: agent.id, status: "pending" }),
        })),
      );
      setData({ plans, reviews, fixes: all.filter((r) => r.items.length > 0) });
    } catch (err) {
      notify(errorText(err), "error");
      setData((prev) => prev ?? { plans: [], reviews: [], fixes: [] });
    }
  }, [notify]);
  useEffect(() => {
    void load();
    return window.growmos.tasks.onEvent(() => void load());
  }, [load]);

  if (!data) return null;
  const empty = data.plans.length === 0 && data.reviews.length === 0 && data.fixes.length === 0;
  const refreshAgents = () => window.growmos.agents.list().then(setAgents, () => {});

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Approvals
      </Text>
      {empty ? (
        <div className={s.empty}>
          <CheckmarkCircle24Regular />
          <Text>All clear</Text>
        </div>
      ) : (
        <>
          {data.plans.length > 0 && (
            <section className={s.group} aria-label="Plans">
              <div className={s.head}>
                <Text weight="semibold">Plans</Text>
                <Badge appearance="tint" color="brand" shape="rounded">
                  {data.plans.length}
                </Badge>
              </div>
              {data.plans.map((p) => (
                <PlanCard key={p.id} planId={p.id} agents={agents} toasterId={toasterId} openTask={setOpen} onAgentsChanged={() => void refreshAgents()} />
              ))}
            </section>
          )}

          {data.reviews.length > 0 && (
            <section className={s.group} aria-label="Results to review">
              <div className={s.head}>
                <Text weight="semibold">Results to review</Text>
                <Badge appearance="tint" color="brand" shape="rounded">
                  {data.reviews.length}
                </Badge>
              </div>
              <div className={s.list}>
                {data.reviews.map((t) => (
                  <button key={t.id} className={s.item} onClick={() => setOpen(t.id)} aria-label={`Review ${t.title}`}>
                    <span className={s.title}>{t.title}</span>
                    {t.agentName && (
                      <span className={s.agent}>
                        <Bot20Regular /> {t.agentName}
                      </span>
                    )}
                    <DueChip task={t} />
                    <span className={s.time}>{timeAgo(t.updatedAt)}</span>
                    <ChevronRight16Regular />
                  </button>
                ))}
              </div>
            </section>
          )}

          {data.fixes.length > 0 && (
            <section className={s.group} aria-label="Agent fixes">
              <Text weight="semibold">Agent fixes</Text>
              {data.fixes.map(({ agent, items }) => (
                <div key={agent.id} className={s.group} role="group" aria-label={agent.name}>
                  <div className={s.who}>
                    <AgentAvatar name={agent.name} size={24} />
                    <Text weight="semibold">{agent.name}</Text>
                  </div>
                  {items.map((sg) => (
                    <SuggestionCard
                      key={sg.id}
                      suggestion={sg}
                      agent={agent}
                      toasterId={toasterId}
                      defaultExpanded
                      onResolved={() => void load()}
                    />
                  ))}
                </div>
              ))}
            </section>
          )}
        </>
      )}
      <ErrorBoundary fallback={null}>
        <TaskDrawer taskId={open} toasterId={toasterId} onClose={() => setOpen(null)} onAgentsChanged={() => void refreshAgents()} />
      </ErrorBoundary>
    </div>
  );
}
