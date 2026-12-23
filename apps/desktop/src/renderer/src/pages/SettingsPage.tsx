import { makeStyles, Text, tokens } from "@fluentui/react-components";
import type { AppInfo, EmbeddingStatus } from "@growmos/shared";
import { useEffect, useState } from "react";
import { AiSettings } from "../components/AiSettings";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ProfileSection } from "../components/ProfileSection";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "900px" },
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "8px 16px",
  },
  row: {
    display: "flex",
    justifyContent: "space-between",
    gap: "16px",
    padding: "10px 0",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    ":last-child": { borderBottom: "none" },
  },
  key: { color: tokens.colorNeutralForeground3 },
  val: { textAlign: "right", wordBreak: "break-all" },
});

export function SettingsPage({ embedding, toasterId }: { embedding: EmbeddingStatus | null; toasterId: string }) {
  const s = useStyles();
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => void window.growmos.app.info().then(setInfo), []);

  const search =
    embedding?.state === "ready"
      ? "Ready"
      : embedding?.state === "downloading"
        ? `Setting up (${embedding.progress}%)`
        : embedding?.state === "error"
          ? "Word search only"
          : "Starting";

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Settings
      </Text>
      <AiSettings toasterId={toasterId} />
      <ErrorBoundary>
        <ProfileSection />
      </ErrorBoundary>
      <div className={s.card}>
        <Row k="App version" v={info?.version ?? ""} />
        <Row k="Smart search" v={search} />
        <Row k="Data folder" v={info?.dataFolder ?? ""} />
        <Row k="Files folder" v={info?.filesFolder ?? ""} />
      </div>
    </div>
  );

  function Row({ k, v }: { k: string; v: string }) {
    return (
      <div className={s.row}>
        <span className={s.key}>{k}</span>
        <span className={s.val}>{v}</span>
      </div>
    );
  }
}
