import { Button, makeStyles, Text, tokens } from "@fluentui/react-components";
import { FolderOpen20Regular } from "@fluentui/react-icons";
import type { AppInfo } from "@growmos/shared";
import { useEffect, useState } from "react";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "900px" },
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "16px",
    display: "flex",
    alignItems: "center",
    gap: "16px",
    flexWrap: "wrap",
  },
  path: { flex: "1", fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: "13px", wordBreak: "break-all" },
});

export function FilesPage() {
  const s = useStyles();
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => void window.growmos.app.info().then(setInfo), []);

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Files
      </Text>
      <div className={s.card}>
        <span className={s.path}>{info?.filesFolder ?? ""}</span>
        <Button appearance="primary" icon={<FolderOpen20Regular />} onClick={() => void window.growmos.app.openFilesFolder()}>
          Open folder
        </Button>
      </div>
    </div>
  );
}
