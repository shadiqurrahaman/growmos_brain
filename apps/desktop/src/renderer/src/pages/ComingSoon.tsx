import { makeStyles, Text, tokens } from "@fluentui/react-components";
import type { ReactElement } from "react";

const useStyles = makeStyles({
  wrap: { display: "flex", flexDirection: "column", gap: "16px" },
  empty: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "64px 24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "12px",
    color: tokens.colorNeutralForeground3,
  },
  icon: { fontSize: "40px", color: "#0f6cbd", display: "flex" },
});

export function ComingSoon({ title, icon }: { title: string; icon: ReactElement }) {
  const s = useStyles();
  return (
    <div className={s.wrap}>
      <Text as="h1" size={600} weight="semibold">
        {title}
      </Text>
      <div className={s.empty}>
        <span className={s.icon}>{icon}</span>
        <Text size={400} weight="semibold">
          Coming soon
        </Text>
      </div>
    </div>
  );
}
