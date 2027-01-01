import { Badge, makeStyles, mergeClasses } from "@fluentui/react-components";
import { PuzzlePiece24Regular } from "@fluentui/react-icons";
import type { PluginState } from "@growmos/shared";
import { pluginScreens } from "../plugins";

const useStyles = makeStyles({
  icon: {
    width: "40px",
    height: "40px",
    flex: "none",
    borderRadius: "10px",
    background: "#ebf3fc",
    color: "#0f548c",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  off: { background: "#f3f2f1", color: "#605e5c" },
});

export function PluginIcon({ id, dim }: { id: string; dim?: boolean }) {
  const s = useStyles();
  return (
    <span className={mergeClasses(s.icon, dim && s.off)} aria-hidden="true">
      {pluginScreens(id).icon ?? <PuzzlePiece24Regular />}
    </span>
  );
}

export function PluginStateChip({ state }: { state: PluginState }) {
  if (state === "enabled") return <Badge appearance="tint" color="success">Enabled</Badge>;
  if (state === "disabled") return <Badge appearance="tint" color="informative">Disabled</Badge>;
  if (state === "coming_soon") return <Badge appearance="tint" color="informative">Coming soon</Badge>;
  return <Badge appearance="outline" color="informative">Available</Badge>;
}
