import { Button, makeStyles, Spinner, Text, tokens } from "@fluentui/react-components";
import type { PluginInfo } from "@growmos/shared";
import { ignoreRepeatClick, openAgentPage, useEnablePlugin } from "./plugins";
import { PluginIcon, PluginStateChip } from "./pluginUi";
import { useNotify } from "./notify";

const useStyles = makeStyles({
  card: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "12px",
    padding: "10px 12px",
    background: "#ffffff",
    border: "1px solid #c7e0f4",
    borderLeft: "3px solid #0f6cbd",
    borderRadius: tokens.borderRadiusXLarge,
  },
  name: { flex: "1 1 120px", minWidth: 0 },
});

/** The plugin the master agent offered in a message, with its LIVE state. Enabling is always the owner's click. */
export function PluginCard({ plugin, toasterId }: { plugin: PluginInfo; toasterId: string }) {
  const s = useStyles();
  const { enable, busy } = useEnablePlugin(useNotify(toasterId));
  const agent = plugin.agents[0];
  return (
    <section className={s.card} aria-label={`Plugin: ${plugin.name}`} onClickCapture={ignoreRepeatClick}>
      <PluginIcon id={plugin.id} />
      <Text className={s.name} weight="semibold">
        {plugin.name}
      </Text>
      <PluginStateChip state={plugin.state} />
      {(plugin.state === "available" || plugin.state === "disabled") && (
        <Button
          appearance="primary"
          icon={busy ? <Spinner size="tiny" /> : undefined}
          disabledFocusable={busy !== null}
          aria-label={`Enable ${plugin.name}`}
          onClick={(e) => !busy && void enable(plugin, e.currentTarget.closest("section"))}
        >
          Enable
        </Button>
      )}
      {plugin.state === "enabled" && agent && <Button data-plugin-open onClick={() => openAgentPage(agent.id)}>
          Open agent
        </Button>}
    </section>
  );
}
