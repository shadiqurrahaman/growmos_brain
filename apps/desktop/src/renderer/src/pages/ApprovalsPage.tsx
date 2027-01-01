import { Badge, makeStyles, mergeClasses, Text, tokens } from "@fluentui/react-components";
import { Bot20Regular, CheckmarkCircle24Regular, ChevronRight16Regular } from "@fluentui/react-icons";
import type { ActionCard, Agent, Plan, Suggestion, Task } from "@growmos/shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ComponentType } from "react";
import { AgentAvatar } from "../components/AgentAvatar";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { errorText, useNotify } from "../components/notify";
import { ActionCardView } from "../components/ActionCardView";
import { PlanCard } from "../components/PlanCard";
import { ignoreRepeatClick, usePluginList } from "../components/plugins";
import { hashOf, useLatest } from "../components/shared";
import { SuggestionCard } from "../components/SuggestionCard";
import { TaskDrawer } from "../components/TaskDrawer";
import { DueChip } from "../components/taskUi";
import { allPluginScreens } from "../plugins";
import type { ApprovalsProps } from "../plugins/types";
import { timeAgo } from "../time";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "20px", maxWidth: "900px" },
  /** Until everything has been read, so nothing jumps and "All clear" does not flash. */
  waiting: { visibility: "hidden" },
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

type Data = {
  plans: Plan[];
  reviews: Task[];
  fixes: { agent: Agent; items: Suggestion[] }[];
  cards: ActionCard[];
};

/** The plugins' own sections, in registry order. */
const PARTS = allPluginScreens.flatMap(([id, p]) => (p.Approvals ? [{ id, Part: p.Approvals }] : []));

type PartState = { empty: boolean; above: string };

/** A plugin's sections that can't be drawn must not keep the rest from showing. */
function Broken({ report }: { report: (state: PartState) => void }) {
  useLayoutEffect(() => report({ empty: false, above: "broken" }), [report]);
  return <Text role="alert">Something went wrong</Text>;
}

/** One plugin's sections; its report is kept under its id. */
function PluginPart({
  id,
  Part,
  toasterId,
  above,
  onState,
}: {
  id: string;
  Part: ComponentType<ApprovalsProps>;
  toasterId: string;
  above: string;
  onState: (id: string, state: PartState) => void;
}) {
  const report = useCallback((state: PartState) => onState(id, state), [id, onState]);
  return (
    <ErrorBoundary fallback={<Broken report={report} />}>
      <Part toasterId={toasterId} above={above} onState={report} />
    </ErrorBoundary>
  );
}

export function ApprovalsPage({ toasterId }: { toasterId: string }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [data, setData] = useState<Data | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [open, setOpen] = useState<string | null>(null);

  const latest = useLatest();
  // A plugin that is off has nothing to approve: its data stays and shows again once it is on.
  const { plugins, failed } = usePluginList();
  const shown = useMemo(() => PARTS.filter(({ id }) => failed || plugins?.find((p) => p.id === id)?.state === "enabled"), [plugins, failed]);
  const [parts, setParts] = useState<Record<string, PartState>>({});
  const onState = useCallback(
    (id: string, state: PartState) =>
      setParts((all) => (all[id]?.empty === state.empty && all[id]?.above === state.above ? all : { ...all, [id]: state })),
    [],
  );
  // Proposals dealt with on this visit stay, with what happened, until dismissed.
  const [kept, setKept] = useState<ActionCard[]>([]);
  const keep = useCallback((card: ActionCard) => setKept((all) => [...all.filter((c) => c.id !== card.id), card]), []);

  const load = useCallback(async () => {
    const current = latest();
    try {
      const [list, plans, reviews, cards] = await Promise.all([
        window.growmos.agents.list(),
        window.growmos.plans.list({ status: "pending" }),
        window.growmos.tasks.list({ status: "review" }),
        window.growmos.actions.list({ status: "proposed" }),
      ]);
      setAgents(list);
      const all = await Promise.all(
        list.map(async (agent) => ({
          agent,
          items: await window.growmos.suggestions.list({ agentId: agent.id, status: "pending" }),
        })),
      );
      // An older read must not put an older card back on screen.
      if (current()) setData({ plans, reviews, fixes: all.filter((r) => r.items.length > 0), cards: cards.filter((c) => list.some((a) => a.id === c.agentId)) });
    } catch (err) {
      notify(errorText(err), "error");
      setData((prev) => prev ?? { plans: [], reviews: [], fixes: [], cards: [] });
    }
  }, [notify]);
  useEffect(() => {
    void load();
    const off = window.growmos.tasks.onEvent(() => void load());
    const offCards = window.growmos.actions.onChanged(() => void load());
    return () => {
      off();
      offCards();
    };
  }, [load]);

  // What is above each plugin's sections, and above the cards after all of them.
  const chain = useMemo(() => {
    let above = hashOf("approvals");
    const starts = shown.map(({ id }) => {
      const start = above;
      above = parts[id]?.above ?? above;
      return start;
    });
    return { starts, end: above };
  }, [parts, shown]);
  const ready = data !== null && (plugins !== null || failed) && shown.every(({ id }) => parts[id]);
  const plans = data?.plans ?? [];
  const reviews = data?.reviews ?? [];
  const fixes = data?.fixes ?? [];
  const proposals = data?.cards ?? [];
  // Nothing at all is listed, emails in the queue included.
  const empty = plans.length === 0 && reviews.length === 0 && fixes.length === 0 && proposals.length === 0 && shown.every(({ id }) => parts[id]?.empty);
  const cards = [...proposals.filter((c) => !kept.some((k) => k.id === c.id)), ...kept].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  let above = chain.end;
  const slots = cards.map((c) => {
    const slot = above;
    above = hashOf(`${above}|${c.id}|${c.status}|${c.updatedAt}`);
    return slot;
  });
  const refreshAgents = () => window.growmos.agents.list().then(setAgents, () => {});

  return (
    // A double click must not land on whatever moved up after the first one.
    <div className={mergeClasses(s.page, !ready && s.waiting)} data-focus-scope onClickCapture={ignoreRepeatClick}>
      <Text as="h1" size={600} weight="semibold" tabIndex={-1} data-focus-home>
        Approvals
      </Text>
      {ready && empty && !kept.length && (
        <div className={s.empty}>
          <CheckmarkCircle24Regular />
          <Text>All clear</Text>
        </div>
      )}
      {shown.map(({ id, Part }, i) => (
        <PluginPart key={id} id={id} Part={Part} toasterId={toasterId} above={chain.starts[i]} onState={onState} />
      ))}
      {cards.length > 0 && (
        <section className={s.group} aria-label="Proposals">
          <div className={s.head}>
            <Text weight="semibold">Proposals</Text>
            {proposals.length > 0 && (
              <Badge appearance="tint" color="brand" shape="rounded">
                {proposals.length}
              </Badge>
            )}
          </div>
          {cards.map((card, i) => (
            <ActionCardView
              key={card.id}
              card={card}
              toasterId={toasterId}
              agentName={agents.find((a) => a.id === card.agentId)?.name}
              slot={slots[i]}
              onHandled={keep}
              onDismiss={card.status === "proposed" ? undefined : () => setKept((all) => all.filter((c) => c.id !== card.id))}
            />
          ))}
        </section>
      )}
      <>
          {plans.length > 0 && (
            <section className={s.group} aria-label="Plans">
              <div className={s.head}>
                <Text weight="semibold">Plans</Text>
                <Badge appearance="tint" color="brand" shape="rounded">
                  {plans.length}
                </Badge>
              </div>
              {plans.map((p) => (
                <PlanCard key={p.id} planId={p.id} agents={agents} toasterId={toasterId} openTask={setOpen} onAgentsChanged={() => void refreshAgents()} />
              ))}
            </section>
          )}

          {reviews.length > 0 && (
            <section className={s.group} aria-label="Results to review">
              <div className={s.head}>
                <Text weight="semibold">Results to review</Text>
                <Badge appearance="tint" color="brand" shape="rounded">
                  {reviews.length}
                </Badge>
              </div>
              <div className={s.list}>
                {reviews.map((t) => (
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

          {fixes.length > 0 && (
            <section className={s.group} aria-label="Agent fixes">
              <Text weight="semibold">Agent fixes</Text>
              {fixes.map(({ agent, items }) => (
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
      <ErrorBoundary fallback={null}>
        <TaskDrawer taskId={open} toasterId={toasterId} onClose={() => setOpen(null)} onAgentsChanged={() => void refreshAgents()} />
      </ErrorBoundary>
    </div>
  );
}
