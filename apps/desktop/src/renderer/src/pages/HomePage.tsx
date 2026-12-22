import { makeStyles, Text, tokens } from "@fluentui/react-components";
import { CheckmarkCircle20Filled, ChevronRight20Regular, Circle20Regular } from "@fluentui/react-icons";
import type { AiStatus, KbTable } from "@growmos/shared";
import { useEffect, useState } from "react";
import type { PageId } from "../App";
import { errorText, useNotify } from "../components/notify";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "1200px" },
  tiles: { display: "flex", flexWrap: "wrap", gap: "16px" },
  tile: {
    flex: "1 1 180px",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "14px 16px",
  },
  label: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
  value: { fontSize: "28px", fontWeight: 600, marginTop: "2px" },
  muted: { color: tokens.colorNeutralForeground4 },
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
  },
  cardHead: { padding: "12px 16px", borderBottom: `1px solid ${tokens.colorNeutralStroke3}` },
  step: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    width: "100%",
    padding: "12px 16px",
    border: "none",
    background: "transparent",
    font: "inherit",
    fontSize: "14px",
    textAlign: "left",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    ":hover": { background: tokens.colorNeutralBackground1Hover },
    ":disabled": { cursor: "default", color: tokens.colorNeutralForeground4, background: "transparent" },
  },
  grow: { flex: "1" },
});

export function HomePage({
  go,
  newAgent,
  toasterId,
}: {
  go: (p: PageId, table?: string) => void;
  newAgent: () => void;
  toasterId: string;
}) {
  const notify = useNotify(toasterId);
  const s = useStyles();
  const [tables, setTables] = useState<KbTable[]>([]);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [agents, setAgents] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // One failing call must not blank Home: show whatever loaded.
  useEffect(() => {
    void Promise.allSettled([
      window.growmos.kb.listTables(),
      window.growmos.ai.status(),
      window.growmos.agents.list().then(async (list) => {
        const per = await Promise.all(
          list.map((a) => window.growmos.suggestions.list({ agentId: a.id, status: "pending" })),
        );
        return { count: list.length, waiting: per.reduce((n, p) => n + p.length, 0) };
      }),
    ]).then(([t, a, ag]) => {
      if (t.status === "fulfilled") setTables(t.value);
      if (a.status === "fulfilled") setAi(a.value);
      if (ag.status === "fulfilled") {
        setAgents(ag.value.count);
        setWaiting(ag.value.waiting);
      }
      const failed = [t, a, ag].find((r) => r.status === "rejected");
      if (failed) notify(errorText((failed as PromiseRejectedResult).reason), "error");
      setLoaded(true);
    });
  }, [notify]);

  const entries = tables.reduce((n, t) => n + t.entryCount, 0);
  const filled = (name: string) => (tables.find((t) => t.name === name)?.entryCount ?? 0) > 0;
  const steps = [
    { label: "Add your profile", done: filled("profile"), page: "knowledge" as PageId, table: "profile" },
    { label: "Add your tone of voice", done: filled("tones"), page: "knowledge" as PageId, table: "tones" },
    { label: "Add your offers", done: filled("offers"), page: "knowledge" as PageId, table: "offers" },
    { label: "Add AI key", done: ai?.hasKey ?? false, page: "settings" as PageId, table: undefined },
    { label: "Create your first agent", done: agents > 0, page: "agents" as PageId, table: undefined, create: true },
  ];

  if (!loaded) return null;

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Home
      </Text>

      <div className={s.tiles}>
        <Tile label="Knowledge entries" value={String(entries)} />
        <Tile label="Knowledge tables" value={String(tables.length)} />
        <Tile label="Agents" value={String(agents)} />
        <Tile label="Waiting for you" value={String(waiting)} />
      </div>

      <section className={s.card}>
        <div className={s.cardHead}>
          <Text as="h2" size={400} weight="semibold">
            Get started
          </Text>
        </div>
        {steps.map((st) => (
          <button key={st.label} className={s.step} disabled={!st.page} onClick={() => (st.create ? newAgent() : st.page && go(st.page, st.table))}>
            {st.done ? <CheckmarkCircle20Filled color="#107c10" /> : <Circle20Regular />}
            <span className={s.grow}>{st.label}</span>
            <ChevronRight20Regular />
          </button>
        ))}
      </section>
    </div>
  );

  function Tile({ label, value }: { label: string; value: string }) {
    return (
      <div className={s.tile}>
        <div className={s.label}>{label}</div>
        <div className={s.value}>{value === "—" ? <span className={s.muted}>—</span> : value}</div>
      </div>
    );
  }
}

