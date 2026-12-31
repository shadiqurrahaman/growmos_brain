import {
  Button,
  makeStyles,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Spinner,
  Text,
  tokens,
} from "@fluentui/react-components";
import { MoreHorizontal20Regular, Power20Regular, Settings20Regular } from "@fluentui/react-icons";
import type { PluginInfo } from "@growmos/shared";
import { useState } from "react";
import { errorText, useNotify } from "../components/notify";
import { ignoreRepeatClick, openAgentPage, openPluginSetup, useEnablePlugin, usePluginList } from "../components/plugins";
import { PluginIcon, PluginStateChip } from "../components/pluginUi";
import { StopAgentDialog } from "../components/StopAgentDialog";
import { pingWaiting } from "../components/waiting";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "1200px" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "16px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "14px 16px",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
  },
  head: { display: "flex", alignItems: "center", gap: "10px" },
  name: { flex: "1", minWidth: 0 },
  summary: { fontSize: "13px", color: tokens.colorNeutralForeground3, minHeight: "36px" },
  chips: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minHeight: "24px" },
  foot: { display: "flex", alignItems: "center", gap: "8px", minHeight: "32px", marginTop: "auto" },
  grow: { flex: "1" },
});

export function PluginsPage({ toasterId }: { toasterId: string }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const { plugins, failed, retry } = usePluginList();
  const { enable, busy } = useEnablePlugin(notify);
  // The plugin waiting for a "Disable?" answer.
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [disabling, setDisabling] = useState(false);
  const confirm = plugins?.find((p) => p.id === confirmId);

  async function disable(p: PluginInfo) {
    setDisabling(true);
    try {
      await window.growmos.plugins.disable(p.id);
      pingWaiting();
      notify(`${p.name} disabled`);
      setConfirmId(null);
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setDisabling(false);
    }
  }

  if (failed) {
    return (
      <div className={s.page}>
        <Text as="h1" size={600} weight="semibold">
          Plugins
        </Text>
        <div className={s.foot} role="alert">
          <Text>Couldn't load plugins</Text>
          <Button onClick={retry}>Retry</Button>
        </div>
      </div>
    );
  }
  if (!plugins) return null;

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Plugins
      </Text>
      <div className={s.grid}>
        {plugins.map((p) => {
          const agent = p.agents[0];
          const answered = p.setup.length - p.setupPending;
          return (
            <section key={p.id} className={s.tile} aria-label={p.name} onClickCapture={ignoreRepeatClick}>
              <div className={s.head}>
                <PluginIcon id={p.id} dim={p.state === "coming_soon"} />
                <Text className={s.name} weight="semibold" size={400}>
                  {p.name}
                </Text>
              </div>
              <span className={s.summary}>{p.summary}</span>
              <div className={s.chips}>
                <PluginStateChip state={p.state} />
                {p.state === "enabled" && p.setupPending > 0 && (
                  <Button size="small" shape="circular" onClick={() => openPluginSetup(p.id)}>
                    {`Setup ${answered}/${p.setup.length}`}
                  </Button>
                )}
              </div>
              <div className={s.foot}>
                {(p.state === "available" || p.state === "disabled") && (
                  <Button
                    appearance="primary"
                    icon={busy === p.id ? <Spinner size="tiny" /> : undefined}
                    disabledFocusable={busy !== null}
                    aria-label={`Enable ${p.name}`}
                    onClick={(e) => !busy && void enable(p, e.currentTarget.closest("section"))}
                  >
                    Enable
                  </Button>
                )}
                {p.state === "enabled" && (
                  <>
                    {agent && (
                      <Button appearance="primary" data-plugin-open aria-label={`Open ${p.name}`} onClick={() => openAgentPage(agent.id)}>
                        Open
                      </Button>
                    )}
                    <span className={s.grow} />
                    <Menu positioning="below-end">
                      <MenuTrigger disableButtonEnhancement>
                        <Button appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label={`More: ${p.name}`} />
                      </MenuTrigger>
                      <MenuPopover>
                        <MenuList>
                          {p.setup.length > 0 && (
                            <MenuItem icon={<Settings20Regular />} onClick={() => openPluginSetup(p.id)}>
                              Setup
                            </MenuItem>
                          )}
                          <MenuItem icon={<Power20Regular />} onClick={() => setConfirmId(p.id)}>
                            Disable
                          </MenuItem>
                        </MenuList>
                      </MenuPopover>
                    </Menu>
                  </>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {confirm && (
        <StopAgentDialog
          title={`Disable ${confirm.name}?`}
          action="Disable"
          openTasks={confirm.openTasks}
          busy={disabling}
          onCancel={() => setConfirmId(null)}
          onConfirm={() => void disable(confirm)}
        />
      )}
    </div>
  );
}
