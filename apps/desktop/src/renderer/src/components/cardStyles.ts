import { makeStyles, tokens } from "@fluentui/react-components";

/** The card, rows and small texts that cards, dialogs and lists share. */
export const useCardStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "12px 16px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    minWidth: 0,
    ":focus-visible": { outline: "2px solid #0f6cbd", outlineOffset: "2px" },
  },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  grow: { flex: "1" },
  col: { display: "flex", flexDirection: "column", gap: "10px" },
  muted: { fontSize: "13px", color: tokens.colorNeutralForeground3 },
  label: { fontSize: "12px", fontWeight: 600, color: tokens.colorNeutralForeground3 },
  /** Mail text: plain, never HTML, long ones scroll in their box. */
  mail: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: "260px",
    overflowY: "auto",
    background: "#faf9f8",
    border: `1px solid ${tokens.colorNeutralStroke3}`,
    borderRadius: tokens.borderRadiusLarge,
    padding: "10px 12px",
    userSelect: "text",
  },
  warn: { color: "#8a3b06", fontSize: "13px", overflowWrap: "anywhere" },
  error: { color: "#a4262c", fontSize: "13px", overflowWrap: "anywhere" },
});
