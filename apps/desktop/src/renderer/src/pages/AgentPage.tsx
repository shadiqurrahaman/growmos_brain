import {
  Badge,
  Button,
  makeStyles,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Tab,
  TabList,
  Text,
  tokens,
} from "@fluentui/react-components";
import { Archive20Regular, ChevronLeft20Regular, MoreHorizontal20Regular, TaskListLtr20Regular } from "@fluentui/react-icons";
import type { Agent } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import type { PageId } from "../App";
import { AgentAvatar, shortModel } from "../components/AgentAvatar";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ChatTab } from "../components/ChatTab";
import { HistoryTab } from "../components/HistoryTab";
import { errorText, useNotify } from "../components/notify";
import { AgentTools } from "../components/AgentTools";
import { RoleCardTab } from "../components/RoleCardTab";
import { StopAgentDialog } from "../components/StopAgentDialog";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "14px" },
  back: { alignSelf: "flex-start" },
  head: { display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" },
  grow: { flex: "1" },
  chips: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" },
  tabs: { borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
});

type TabId = "chat" | "card" | "history";

export function AgentPage({
  agentId,
  toasterId,
  go,
  goTasks,
  back,
}: {
  agentId: string;
  toasterId: string;
  go: (p: PageId, table?: string) => void;
  goTasks: (filter: string, agentId?: string) => void;
  back: () => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [agent, setAgent] = useState<Agent | null>(null);
  const [tab, setTab] = useState<TabId>("chat");
  const [missing, setMissing] = useState(false);
  const [taskCount, setTaskCount] = useState(0);
  const [templateName, setTemplateName] = useState<string | null>(null);

  useEffect(() => {
    window.growmos.agents
      .get(agentId)
      .then((a) => (a ? setAgent(a) : setMissing(true)))
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [agentId]);
  useEffect(() => {
    window.growmos.tasks
      .list({ agentId })
      .then((l) => setTaskCount(l.length))
      .catch(() => {});
  }, [agentId]);
  useEffect(() => {
    if (!agent?.template) return setTemplateName(null);
    window.growmos.agents
      .templates()
      .then((l) => setTemplateName(l.find((t) => t.id === agent.template)?.name ?? null))
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [agent?.template]);

  const changed = useCallback((a: Agent) => setAgent(a), []);

  // Asking "Archive?": how many queued and working tasks would stop (kept live while asking), else null.
  const [stopping, setStopping] = useState<number | null>(null);
  const [archiving, setArchiving] = useState(false);
  const countOpen = useCallback(
    () => window.growmos.tasks.list({ agentId, status: ["queued", "working"] }).then((l) => l.length),
    [agentId],
  );
  const asking = stopping !== null;
  useEffect(() => {
    if (!asking) return;
    return window.growmos.tasks.onEvent(() => {
      void countOpen()
        .then((n) => setStopping((v) => (v === null ? v : n)))
        .catch(() => {});
    });
  }, [asking, countOpen]);

  const askArchive = () =>
    void countOpen()
      .then(setStopping)
      .catch((err: unknown) => notify(errorText(err), "error"));

  async function archive() {
    if (!agent) return;
    setArchiving(true);
    try {
      await window.growmos.agents.setStatus(agent.id, "archived");
      notify("Agent archived");
      back();
    } catch (err) {
      notify(errorText(err), "error");
      setArchiving(false);
    }
  }

  if (missing) {
    return (
      <div className={s.page}>
        <Text weight="semibold">Agent not found</Text>
        <Button className={s.back} icon={<ChevronLeft20Regular />} onClick={back}>
          My agents
        </Button>
      </div>
    );
  }
  if (!agent) return null;

  return (
    <div className={s.page}>
      <Button className={s.back} appearance="subtle" size="small" icon={<ChevronLeft20Regular />} onClick={back}>
        My agents
      </Button>
      <div className={s.head}>
        <AgentAvatar name={agent.name} size={44} />
        <Text as="h1" size={600} weight="semibold">
          {agent.name}
        </Text>
        <div className={s.chips}>
          {templateName && (
            <Badge appearance="tint" color="brand">
              {templateName}
            </Badge>
          )}
          <Badge appearance="outline" color="informative">
            {shortModel(agent.card.model)}
          </Badge>
          <Badge appearance="outline" color="informative">
            v{agent.version}
          </Badge>
          {taskCount > 0 && (
            <Button size="small" shape="circular" icon={<TaskListLtr20Regular />} onClick={() => goTasks("all", agent.id)}>
              {`${taskCount} ${taskCount === 1 ? "task" : "tasks"}`}
            </Button>
          )}
        </div>
        <span className={s.grow} />
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label="More" />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<Archive20Regular />} onClick={askArchive}>
                Archive
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>

      <TabList className={s.tabs} selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as TabId)}>
        <Tab value="chat">Chat</Tab>
        <Tab value="card">Role card</Tab>
        <Tab value="history">History</Tab>
      </TabList>

      <ErrorBoundary key={tab}>
      {tab === "chat" && (
        <ChatTab agent={agent} toasterId={toasterId} openTable={(t) => go("knowledge", t)} onAgentChanged={changed} />
      )}
      {tab === "card" && (
        <div>
          <RoleCardTab agent={agent} toasterId={toasterId} onAgentChanged={changed} />
          <AgentTools agentId={agent.id} toasterId={toasterId} />
        </div>
      )}
      {tab === "history" && <HistoryTab agent={agent} toasterId={toasterId} onAgentChanged={changed} />}
      </ErrorBoundary>

      {stopping !== null && (
        <StopAgentDialog
          title={`Archive ${agent.name}?`}
          action="Archive"
          openTasks={stopping}
          busy={archiving}
          onCancel={() => setStopping(null)}
          onConfirm={() => void archive()}
        />
      )}
    </div>
  );
}
