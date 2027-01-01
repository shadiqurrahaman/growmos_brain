import { makeStyles, tokens } from "@fluentui/react-components";
import type { ReactElement } from "react";

const useStyles = makeStyles({
  tile: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    padding: "10px 14px",
    font: "inherit",
    textAlign: "left",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd", background: "#f5faff" },
  },
  tileIcon: {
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
  tileWarn: { background: "#fdf3e9", color: "#8a3b06" },
  value: { fontSize: "24px", fontWeight: 600, lineHeight: "28px" },
  label: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
});

/** A number (or short text) on Home that opens where it comes from. */
export function Tile({ icon, label, value, warn, onClick }: { icon: ReactElement; label: string; value: number | string; warn?: boolean; onClick: () => void }) {
  const s = useStyles();
  return (
    <button className={s.tile} onClick={onClick} aria-label={`${label} ${value}`}>
      <span className={warn ? `${s.tileIcon} ${s.tileWarn}` : s.tileIcon}>{icon}</span>
      <span>
        <div className={s.value}>{value}</div>
        <div className={s.label}>{label}</div>
      </span>
    </button>
  );
}
