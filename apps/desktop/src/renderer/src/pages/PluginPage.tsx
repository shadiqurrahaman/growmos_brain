import {
  Badge,
  Button,
  makeStyles,
  mergeClasses,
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
import { MoreHorizontal20Regular, Power20Regular, TaskListLtr20Regular } from "@fluentui/react-icons";
import type { Agent, PluginInfo } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import type { PageId } from "../App";
import { shortModel } from "../components/AgentAvatar";
import { AgentTools } from "../components/AgentTools";
import { ChatTab } from "../components/ChatTab";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { HistoryTab } from "../components/HistoryTab";
import { errorText, useNotify } from "../components/notify";
import { openPluginSetup, type PluginPlace } from "../components/plugins";
import { PluginIcon } from "../components/pluginUi";
import { RoleCardTab } from "../components/RoleCardTab";
import { StopAgentDialog } from "../components/StopAgentDialog";
import { pingWaiting } from "../components/waiting";
import { pluginScreens } from "../plugins";
import type { PluginView } from "../plugins/types";
import { KnowledgePage } from "./KnowledgePage";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "14px" },
  head: { display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" },
  grow: { flex: "1" },
  chips: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" },
  tabs: { borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  settings: { display: "flex", gap: "16px", alignItems: "flex-start" },
  sections: { flex: "0 0 170px", display: "flex", flexDirection: "column", gap: "2px" },
  section: {
    padding: "8px 12px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    font: "inherit",
    fontSize: "14px",
    textAlign: "left",
    cursor: "pointer",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  active: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, boxShadow: "inset 3px 0 0 #0f6cbd", ":hover": { background: "#ebf3fc" } },
  content: { flex: "1", minWidth: 0, maxWidth: "900px" },
});

/** One page for every plugin: its own tabs, then Chat, Knowledge and Settings. */
export function PluginPage({
  plugin,
  place,
  onPlace,
  toasterId,
  go,
  goTasks,
}: {
  plugin: PluginInfo;
  /** The tab and settings section looked at last. */
  place: Omit<PluginPlace, "pluginId">;
  onPlace: (place: Omit<PluginPlace, "pluginId">) => void;
  toasterId: string;
  go: (p: PageId, table?: string) => void;
  goTasks: (filter: string, agentId?: string) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const screens = pluginScreens(plugin.id);
  const agentId = plugin.agents[0]?.id;
  const [agent, setAgent] = useState<Agent | null>(null);
  const [taskCount, setTaskCount] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [disabling, setDisabling] = useState(false);

  // Read again with every plugin change: choosing knowledge saves a new version of the agent.
  useEffect(() => {
    if (!agentId) return;
    window.growmos.agents
      .get(agentId)
      // The same version keeps the same object, so typing in the role card is not thrown away.
      .then((a) => a && setAgent((was) => (was && was.id === a.id && was.version === a.version && was.updatedAt === a.updatedAt ? was : a)))
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [agentId, plugin]);
  useEffect(() => {
    if (!agentId) return;
    window.growmos.tasks
      .list({ agentId })
      .then((l) => setTaskCount(l.length))
      .catch(() => {});
  }, [agentId]);
  const changed = useCallback((a: Agent) => setAgent(a), []);

  async function disable() {
    setDisabling(true);
    try {
      await window.growmos.plugins.disable(plugin.id);
      pingWaiting();
      notify(`${plugin.name} disabled`);
      setConfirming(false);
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setDisabling(false);
    }
  }

  const own: PluginView[] = screens.tabs ?? [];
  const tabs = [...own, { id: "chat", label: "Chat" }, { id: "knowledge", label: "Knowledge" }, { id: "settings", label: "Settings" }];
  const tab = tabs.find((t) => t.id === place.tab)?.id ?? tabs[0].id;
  const sections = [...(screens.settings ?? []), { id: "agent", label: "Agent" }, { id: "history", label: "History" }];
  const section = sections.find((x) => x.id === place.section)?.id ?? sections[0].id;
  const Own = own.find((t) => t.id === tab)?.component;
  const Part = screens.settings?.find((x) => x.id === section)?.component;

  return (
    <div className={s.page}>
      <div className={s.head}>
        <PluginIcon id={plugin.id} />
        <Text as="h1" size={600} weight="semibold" tabIndex={-1} data-focus-home>
          {plugin.name}
        </Text>
        <div className={s.chips}>
          {agent && (
            <Badge appearance="outline" color="informative">
              {shortModel(agent.card.model)}
            </Badge>
          )}
          {taskCount > 0 && (
            <Button size="small" shape="circular" icon={<TaskListLtr20Regular />} onClick={() => goTasks("all", agentId)}>
              {`${taskCount} ${taskCount === 1 ? "task" : "tasks"}`}
            </Button>
          )}
        </div>
        <span className={s.grow} />
        <Menu positioning="below-end">
          <MenuTrigger disableButtonEnhancement>
            <Button appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label="More" />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<Power20Regular />} onClick={() => setConfirming(true)}>
                Disable
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>

      <TabList
        className={s.tabs}
        selectedValue={tab}
        onTabSelect={(_, d) => {
          own.find((t) => t.id === d.value)?.reset?.();
          onPlace({ ...place, tab: d.value as string });
        }}
      >
        {tabs.map((t) => (
          <Tab key={t.id} value={t.id}>
            {t.label}
          </Tab>
        ))}
      </TabList>

      <ErrorBoundary key={tab}>
        {Own && <Own toasterId={toasterId} />}
        {tab === "chat" && agent && <ChatTab agent={agent} toasterId={toasterId} openTable={(t) => go("knowledge", t)} onAgentChanged={changed} />}
        {tab === "knowledge" && agent && (
          <KnowledgePage toasterId={toasterId} scope={{ only: plugin.knowledge, own: agent.slug, choose: () => openPluginSetup(plugin.id) }} />
        )}
        {tab === "settings" && (
          <div className={s.settings}>
            <nav className={s.sections} aria-label="Settings sections">
              {sections.map((x) => (
                <button
                  key={x.id}
                  className={mergeClasses(s.section, x.id === section && s.active)}
                  aria-current={x.id === section ? "true" : undefined}
                  onClick={() => onPlace({ tab, section: x.id })}
                >
                  {x.label}
                </button>
              ))}
            </nav>
            <div className={s.content}>
              <ErrorBoundary key={section}>
                {Part && <Part toasterId={toasterId} />}
                {section === "agent" && agent && (
                  <div>
                    <RoleCardTab agent={agent} toasterId={toasterId} onAgentChanged={changed} />
                    <AgentTools agentId={agent.id} toasterId={toasterId} />
                  </div>
                )}
                {section === "history" && agent && <HistoryTab agent={agent} toasterId={toasterId} onAgentChanged={changed} />}
              </ErrorBoundary>
            </div>
          </div>
        )}
      </ErrorBoundary>

      {confirming && (
        <StopAgentDialog
          title={`Disable ${plugin.name}?`}
          action="Disable"
          openTasks={plugin.openTasks}
          busy={disabling}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void disable()}
        />
      )}
    </div>
  );
}
