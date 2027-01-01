import { Button, makeStyles, Popover, PopoverSurface, PopoverTrigger, Text, tokens } from "@fluentui/react-components";
import {
  CheckmarkCircle20Filled,
  CheckmarkCircle24Regular,
  ChevronRight20Regular,
  Circle20Regular,
  ClipboardTaskListLtr24Regular,
  Flash24Regular,
  PersonInfo24Regular,
  PuzzlePiece24Regular,
  Rocket20Regular,
} from "@fluentui/react-icons";
import type { Agent, AiStatus, MasterInfo } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import type { PageId } from "../App";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { MasterChat } from "../components/MasterChat";
import { openInterview, reminderVisible, useInterview } from "../components/interview";
import { errorText, useNotify } from "../components/notify";
import { usePlugins } from "../components/plugins";
import { Tile } from "../components/Tile";
import { allPluginScreens } from "../plugins";
import { TaskDrawer } from "../components/TaskDrawer";
import { WAITING_CHANGED } from "../components/waiting";

const useStyles = makeStyles({
  page: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    maxWidth: "1200px",
    // The main area has 20 px above and 32 px below, and the top bar is 48 px.
    height: "calc(100vh - 100px)",
    minHeight: "560px",
  },
  top: { display: "flex", alignItems: "center", gap: "12px" },
  grow: { flex: "1" },
  tiles: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "12px", flex: "none" },
  steps: { display: "flex", flexDirection: "column", minWidth: "260px", margin: "-8px" },
  step: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    width: "100%",
    padding: "10px 12px",
    border: "none",
    background: "transparent",
    font: "inherit",
    fontSize: "14px",
    textAlign: "left",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  stepGrow: { flex: "1" },
  welcome: {
    flex: "none",
    display: "flex",
    alignItems: "center",
    gap: "14px",
    padding: "12px 16px",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderLeft: "3px solid #0f6cbd",
    borderRadius: tokens.borderRadiusXLarge,
  },
  welcomeIcon: {
    width: "40px",
    height: "40px",
    flex: "none",
    borderRadius: "10px",
    background: "#ebf3fc",
    color: "#0f548c",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
});

export function HomePage({
  go,
  goTasks,
  toasterId,
}: {
  go: (p: PageId, table?: string) => void;
  goTasks: (filter: string) => void;
  toasterId: string;
}) {
  const notify = useNotify(toasterId);
  const s = useStyles();
  const [master, setMaster] = useState<MasterInfo | null>(null);
  const interview = useInterview();
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [counts, setCounts] = useState({ working: 0, review: 0, waiting: 0 });
  const [loaded, setLoaded] = useState(false);
  const enabled = new Set(usePlugins()?.filter((p) => p.state === "enabled").map((p) => p.id));
  const [openTask, setOpenTask] = useState<string | null>(null);

  const loadAgents = useCallback(() => {
    window.growmos.agents
      .list()
      .then(setAgents)
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [notify]);

  const loadCounts = useCallback(() => {
    void Promise.all([window.growmos.tasks.list({ status: ["queued", "working"] }), window.growmos.tasks.waitingCount()])
      .then(([active, w]) => setCounts({ working: active.length, review: w.reviews, waiting: w.total }))
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [notify]);

  // One failing call must not blank Home: show whatever loaded.
  useEffect(() => {
    void Promise.allSettled([
      window.growmos.ai.status(),
      window.growmos.agents.list(),
      window.growmos.master.info(),
    ]).then(([a, ag, m]) => {
      if (a.status === "fulfilled") setAi(a.value);
      if (ag.status === "fulfilled") setAgents(ag.value);
      if (m.status === "fulfilled") setMaster(m.value);
      const failed = [a, ag, m].find((r) => r.status === "rejected");
      if (failed) notify(errorText((failed as PromiseRejectedResult).reason), "error");
      setLoaded(true);
    });
    loadCounts();
  }, [notify, loadCounts]);

  // Turning a plugin on or off adds or removes agents.
  useEffect(() => window.growmos.plugins.onChanged(() => loadAgents()), [loadAgents]);

  useEffect(() => {
    const off = window.growmos.tasks.onEvent(() => loadCounts());
    const offWaiting = window.growmos.tasks.onWaiting(() => loadCounts());
    window.addEventListener(WAITING_CHANGED, loadCounts);
    return () => {
      off();
      offWaiting();
      window.removeEventListener(WAITING_CHANGED, loadCounts);
    };
  }, [loadCounts]);

  const profileDone = interview?.done ?? false;
  const steps = [
    {
      label: `Profile ${interview?.answered ?? 0}/${interview?.total ?? 8}`,
      done: profileDone,
      page: "home" as PageId,
      table: undefined,
      interview: true,
    },
    { label: "Add AI key", done: ai?.hasKey ?? false, page: "settings" as PageId, table: undefined },
    { label: "Add your first plugin", done: agents.length > 0, page: "plugins" as PageId, table: undefined },
  ];
  const doneCount = steps.filter((x) => x.done).length;

  if (!loaded) return null;

  return (
    <div className={s.page}>
      <div className={s.top}>
        <Text as="h1" size={600} weight="semibold">
          Home
        </Text>
        <span className={s.grow} />
        {doneCount < steps.length && (
          <Popover positioning="below-end">
            <PopoverTrigger disableButtonEnhancement>
              <Button size="small" shape="circular" icon={<Rocket20Regular />}>{`Setup ${doneCount}/${steps.length}`}</Button>
            </PopoverTrigger>
            <PopoverSurface>
              <div className={s.steps}>
                {steps.map((st) => (
                  <button key={st.label} className={s.step} onClick={() => (st.interview ? openInterview() : go(st.page, st.table))}>
                    {st.done ? <CheckmarkCircle20Filled color="#107c10" /> : <Circle20Regular />}
                    <span className={s.stepGrow}>{st.label}</span>
                    {st.interview && !st.done ? <span style={{ color: "#0f548c", fontWeight: 600 }}>Continue</span> : <ChevronRight20Regular />}
                  </button>
                ))}
              </div>
            </PopoverSurface>
          </Popover>
        )}
      </div>

      {interview && interview.answered === 0 && interview.skipped === 0 && reminderVisible(interview) && (
        <section className={s.welcome} aria-label="Set up your profile">
          <span className={s.welcomeIcon}>
            <PersonInfo24Regular />
          </span>
          <div className={s.stepGrow}>
            <Text weight="semibold" size={400}>
              Set up your profile
            </Text>
            <span style={{ marginLeft: "10px", color: tokens.colorNeutralForeground3, fontSize: "13px" }}>2 min</span>
          </div>
          <Button
            appearance="subtle"
            onClick={() => void window.growmos.interview.hideReminder().catch((err: unknown) => notify(errorText(err), "error"))}
          >
            Later
          </Button>
          <Button appearance="primary" onClick={() => openInterview()}>
            Start
          </Button>
        </section>
      )}

      <div className={s.tiles}>
        <Tile icon={<PuzzlePiece24Regular />} label="Plugins" value={enabled.size} onClick={() => go("plugins")} />
        <Tile icon={<Flash24Regular />} label="Working" value={counts.working} onClick={() => goTasks("working")} />
        <Tile icon={<ClipboardTaskListLtr24Regular />} label="Ready for review" value={counts.review} onClick={() => goTasks("review")} />
        <Tile icon={<CheckmarkCircle24Regular />} label="Waiting for you" value={counts.waiting} warn={counts.waiting > 0} onClick={() => go("approvals")} />
        {allPluginScreens.map(
          ([id, p]) =>
            p.HomeTile &&
            enabled.has(id) && (
              <ErrorBoundary key={id} fallback={null}>
                <p.HomeTile />
              </ErrorBoundary>
            ),
        )}
      </div>

      <ErrorBoundary>
        {master && (
          <MasterChat
            chatId={master.chatId}
            agents={agents}
            toasterId={toasterId}
            openTask={setOpenTask}
            onAgentsChanged={loadAgents}
          />
        )}
      </ErrorBoundary>
      <ErrorBoundary fallback={null}>
        <TaskDrawer taskId={openTask} toasterId={toasterId} onClose={() => setOpenTask(null)} onAgentsChanged={loadAgents} />
      </ErrorBoundary>
    </div>
  );
}
