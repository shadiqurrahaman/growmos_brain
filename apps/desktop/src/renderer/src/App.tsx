import { Button, CounterBadge, makeStyles, mergeClasses, SearchBox, Toaster, Tooltip, tokens, useId } from "@fluentui/react-components";
import {
  Bot24Regular,
  CheckmarkCircle24Regular,
  DataBarVertical24Regular,
  Database24Regular,
  Folder24Regular,
  Home24Regular,
  PuzzlePiece24Regular,
  Settings24Regular,
  TaskListLtr24Regular,
} from "@fluentui/react-icons";
import type { EmbeddingStatus, InterviewQuestionId, UpdateStatus } from "@growmos/shared";
import { useCallback, useEffect, useState, type ReactElement } from "react";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { InterviewDialog } from "./components/InterviewDialog";
import { onOpenInterview } from "./components/interview";
import { useNotify } from "./components/notify";
import { NewAgentDialog } from "./components/NewAgentDialog";
import { onOpenAgentPage, onOpenPluginSetup, type SetupRequest } from "./components/plugins";
import { PluginSetupDialog } from "./components/PluginSetupDialog";
import { AgentPage } from "./pages/AgentPage";
import { AgentsPage } from "./pages/AgentsPage";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { ComingSoon } from "./pages/ComingSoon";
import { TasksPage } from "./pages/TasksPage";
import { WAITING_CHANGED } from "./components/waiting";
import { FilesPage } from "./pages/FilesPage";
import { HomePage } from "./pages/HomePage";
import { KnowledgePage } from "./pages/KnowledgePage";
import { PluginsPage } from "./pages/PluginsPage";
import { SettingsPage } from "./pages/SettingsPage";

export type PageId = "home" | "agents" | "plugins" | "tasks" | "approvals" | "knowledge" | "files" | "usage" | "settings";

const NAV: { id: PageId; label: string; icon: ReactElement }[] = [
  { id: "home", label: "Home", icon: <Home24Regular /> },
  { id: "agents", label: "Agents", icon: <Bot24Regular /> },
  { id: "plugins", label: "Plugins", icon: <PuzzlePiece24Regular /> },
  { id: "tasks", label: "Tasks", icon: <TaskListLtr24Regular /> },
  { id: "approvals", label: "Approvals", icon: <CheckmarkCircle24Regular /> },
  { id: "knowledge", label: "Knowledge", icon: <Database24Regular /> },
  { id: "files", label: "Files", icon: <Folder24Regular /> },
  { id: "usage", label: "Usage", icon: <DataBarVertical24Regular /> },
  { id: "settings", label: "Settings", icon: <Settings24Regular /> },
];

const useStyles = makeStyles({
  root: { height: "100%", display: "flex", flexDirection: "column", color: tokens.colorNeutralForeground1 },
  header: {
    height: "48px",
    flex: "none",
    background: "#1b1a19",
    color: "#ffffff",
    display: "flex",
    alignItems: "center",
    gap: "16px",
    // Room on the right for the Windows minimise / maximise / close buttons.
    padding: "0 150px 0 16px",
    // Lets the user drag the window by the top bar.
    WebkitAppRegion: "drag",
  } as never,
  noDrag: { WebkitAppRegion: "no-drag" } as never,
  brand: { display: "flex", alignItems: "center", gap: "10px", fontWeight: 600, fontSize: "15px" },
  logo: {
    width: "28px",
    height: "28px",
    borderRadius: "6px",
    background: "#0f6cbd",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontWeight: 700,
  },
  search: { flex: "1", display: "flex", justifyContent: "center" },
  searchBox: { width: "100%", maxWidth: "520px" },
  status: { display: "flex", alignItems: "center", gap: "6px", fontSize: "13px", whiteSpace: "nowrap" },
  dot: { width: "8px", height: "8px", borderRadius: "50%" },
  body: { flex: "1", display: "flex", minHeight: 0 },
  nav: {
    width: "220px",
    flex: "none",
    background: "#ffffff",
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    padding: "12px 8px",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    overflowY: "auto",
  },
  navItem: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    height: "40px",
    padding: "0 12px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    font: "inherit",
    fontSize: "14px",
    cursor: "pointer",
    textAlign: "left",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  navActive: {
    background: "#ebf3fc",
    color: "#0f548c",
    fontWeight: 600,
    ":hover": { background: "#ebf3fc" },
  },
  navGrow: { flex: "1" },
  main: { flex: "1", minWidth: 0, overflowY: "auto", padding: "20px 28px 32px" },
});

export function App() {
  const s = useStyles();
  const [page, setPage] = useState<PageId>("home");
  // Which knowledge table to open next, e.g. "profile" from the Get started list.
  const [focusTable, setFocusTable] = useState<string | null>(null);
  const go = (p: PageId, table?: string) => {
    setFocusTable(table ?? null);
    setPage(p);
  };
  const [agentId, setAgentId] = useState<string | null>(null);
  // Tasks page: which filter chip to start on, and an optional agent to limit it to.
  const [taskFilter, setTaskFilter] = useState("all");
  const [taskAgent, setTaskAgent] = useState<string | null>(null);
  const goTasks = (filter: string, forAgent?: string) => {
    setTaskFilter(filter);
    setTaskAgent(forAgent ?? null);
    setPage("tasks");
  };
  // Nav badges: how many things wait for the owner, and how many tasks are running.
  const [badges, setBadges] = useState({ waiting: 0, working: 0 });
  // The New agent dialog: closed, or open (optionally on a template tile / "describe").
  const [newAgent, setNewAgent] = useState<{ initial: string | null } | null>(null);
  // The profile interview dialog: closed (undefined) or open on a question / the paste view / the first open question (null).
  const [interview, setInterview] = useState<InterviewQuestionId | "paste" | null | undefined>(undefined);
  useEffect(() => onOpenInterview(setInterview), []);
  // The plugin setup dialog, and "Open agent" from plugin tiles, cards and that dialog.
  const [setup, setSetup] = useState<SetupRequest | null>(null);
  useEffect(() => onOpenPluginSetup(setSetup), []);
  const closeSetup = () => {
    const from = setup?.returnTo;
    setSetup(null);
    // After the dialog is gone, so it does not take the focus back.
    if (from) setTimeout(() => from.querySelector<HTMLElement>("[data-plugin-open]")?.focus(), 50);
  };
  useEffect(
    () =>
      onOpenAgentPage((id) => {
        setAgentId(id);
        setPage("agents");
      }),
    [],
  );
  const [query, setQuery] = useState("");
  const [embedding, setEmbedding] = useState<EmbeddingStatus | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const toasterId = useId("toaster");
  const notify = useNotify(toasterId);

  // Nothing fails silently: any rejected call nobody handled becomes a short toast.
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      console.error("Unhandled rejection:", e.reason);
      notify(e.reason instanceof Error ? e.reason.message : "Something went wrong. Please try again.", "error");
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, [notify]);

  useEffect(() => {
    void window.growmos.embeddings.status().then(setEmbedding);
    return window.growmos.embeddings.onStatus(setEmbedding);
  }, []);

  useEffect(() => {
    void window.growmos.updates.status().then(setUpdate).catch(() => {});
    return window.growmos.updates.onStatus(setUpdate);
  }, []);

  const loadBadges = useCallback(() => {
    void Promise.all([window.growmos.tasks.waitingCount(), window.growmos.tasks.list({ status: ["queued", "working"] })])
      .then(([w, active]) => setBadges({ waiting: w.total, working: active.length }))
      .catch((err: unknown) => console.error("Could not read task counts:", err));
  }, []);
  useEffect(() => {
    loadBadges();
    const off = window.growmos.tasks.onEvent((e) => {
      setBadges((b) => ({ ...b, waiting: e.waiting }));
      // The running count needs a fresh read; suggestions do not push, so those ping WAITING_CHANGED.
      void window.growmos.tasks
        .list({ status: ["queued", "working"] })
        .then((active) => setBadges((b) => ({ ...b, working: active.length })))
        .catch(() => {});
    });
    window.addEventListener(WAITING_CHANGED, loadBadges);
    return () => {
      off();
      window.removeEventListener(WAITING_CHANGED, loadBadges);
    };
  }, [loadBadges]);

  const searchStatus = describeSearch(embedding);

  return (
    <div className={s.root}>
      <header className={s.header}>
        <div className={s.brand}>
          <div className={s.logo}>G</div>
          GrowMos
        </div>
        <div className={s.search}>
          <SearchBox
            className={mergeClasses(s.searchBox, s.noDrag)}
            appearance="filled-darker"
            placeholder="Search knowledge"
            aria-label="Search knowledge"
            value={query}
            onChange={(_, d) => {
              setQuery(d.value);
              if (d.value) setPage("knowledge");
            }}
          />
        </div>
        {update?.state === "ready" && (
          <Button
            className={s.noDrag}
            appearance="primary"
            size="small"
            onClick={() => void window.growmos.updates.restart()}
          >
            Restart to update
          </Button>
        )}
        <Tooltip content={searchStatus.tip} relationship="description">
          <span className={mergeClasses(s.status, s.noDrag)} tabIndex={0}>
            <span className={s.dot} style={{ background: searchStatus.color }} />
            {searchStatus.label}
          </span>
        </Tooltip>
      </header>

      <div className={s.body}>
        <nav className={s.nav} aria-label="Main">
          {NAV.map((item) => (
            <button
              key={item.id}
              className={mergeClasses(s.navItem, page === item.id && s.navActive)}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => {
                setPage(item.id);
                if (item.id === "agents") setAgentId(null);
                if (item.id === "tasks") goTasks("all");
              }}
            >
              {item.icon}
              {item.label}
              {item.id === "approvals" && badges.waiting > 0 && (
                <>
                  <span className={s.navGrow} />
                  <CounterBadge count={badges.waiting} color="danger" size="small" aria-label={`${badges.waiting} waiting`} />
                </>
              )}
              {item.id === "tasks" && badges.working > 0 && (
                <>
                  <span className={s.navGrow} />
                  <CounterBadge count={badges.working} color="brand" size="small" aria-label={`${badges.working} working`} />
                </>
              )}
            </button>
          ))}
        </nav>

        <main className={s.main}>
          <ErrorBoundary key={`${page}:${agentId ?? ""}`}>
          {page === "home" && <HomePage toasterId={toasterId} go={go} goTasks={goTasks} newAgent={() => setNewAgent({ initial: null })} />}
          {page === "knowledge" && (
            <KnowledgePage
              toasterId={toasterId}
              query={query}
              setQuery={setQuery}
              embedding={embedding}
              focusTable={focusTable}
            />
          )}
          {page === "files" && <FilesPage />}
          {page === "settings" && <SettingsPage embedding={embedding} toasterId={toasterId} />}
          {page === "agents" && !agentId && (
            <AgentsPage toasterId={toasterId} openAgent={setAgentId} newAgent={(initial) => setNewAgent({ initial: initial ?? null })} />
          )}
          {page === "agents" && agentId && (
            <AgentPage key={agentId} agentId={agentId} toasterId={toasterId} go={go} goTasks={goTasks} back={() => setAgentId(null)} />
          )}
          {page === "plugins" && <PluginsPage toasterId={toasterId} />}
          {page === "approvals" && <ApprovalsPage toasterId={toasterId} />}
          {page === "tasks" && (
            <TasksPage
              key={`${taskFilter}:${taskAgent ?? ""}`}
              toasterId={toasterId}
              initialFilter={taskFilter}
              agentId={taskAgent}
              clearAgent={() => setTaskAgent(null)}
            />
          )}
          {page === "usage" && (
            <ComingSoon title={NAV.find((n) => n.id === page)!.label} icon={NAV.find((n) => n.id === page)!.icon} />
          )}
          </ErrorBoundary>
        </main>
      </div>
      <ErrorBoundary fallback={null}>
      <NewAgentDialog
        open={newAgent !== null}
        initial={newAgent?.initial ?? null}
        toasterId={toasterId}
        onClose={() => setNewAgent(null)}
        onCreated={(a) => {
          setNewAgent(null);
          setAgentId(a.id);
          setPage("agents");
        }}
      />
      </ErrorBoundary>
      {interview !== undefined && (
        <InterviewDialog at={interview} toasterId={toasterId} onClose={() => setInterview(undefined)} />
      )}
      {setup && <PluginSetupDialog key={setup.pluginId} pluginId={setup.pluginId} toasterId={toasterId} onClose={closeSetup} />}
      <Toaster toasterId={toasterId} position="bottom-end" />
    </div>
  );
}

function describeSearch(st: EmbeddingStatus | null): { label: string; color: string; tip: string } {
  if (!st || st.state === "idle" || st.state === "loading") {
    return { label: "Starting", color: "#8a8a8a", tip: "Smart search is starting" };
  }
  if (st.state === "downloading") {
    return { label: `Setting up ${st.progress}%`, color: "#f7b955", tip: st.message };
  }
  if (st.state === "error") return { label: "Word search only", color: "#e37d80", tip: st.message };
  if (st.pending > 0) return { label: `Indexing ${st.pending}`, color: "#f7b955", tip: "Preparing new knowledge for search" };
  return { label: "Search ready", color: "#54b054", tip: "Smart search is ready" };
}
