import { makeStyles, Text, tokens } from "@fluentui/react-components";
import { CheckmarkCircle24Regular } from "@fluentui/react-icons";
import type { Agent, Suggestion } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { AgentAvatar } from "../components/AgentAvatar";
import { errorText, useNotify } from "../components/notify";
import { SuggestionCard } from "../components/SuggestionCard";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "900px" },
  group: { display: "flex", flexDirection: "column", gap: "8px" },
  who: { display: "flex", alignItems: "center", gap: "8px" },
  empty: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "48px 24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "10px",
    color: tokens.colorNeutralForeground3,
  },
});

export function ApprovalsPage({ toasterId }: { toasterId: string }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [rows, setRows] = useState<{ agent: Agent; items: Suggestion[] }[] | null>(null);

  const load = useCallback(async () => {
    try {
      const agents = await window.growmos.agents.list();
      const all = await Promise.all(
        agents.map(async (agent) => ({
          agent,
          items: await window.growmos.suggestions.list({ agentId: agent.id, status: "pending" }),
        })),
      );
      setRows(all.filter((r) => r.items.length > 0));
    } catch (err) {
      notify(errorText(err), "error");
      setRows((prev) => prev ?? []);
    }
  }, [notify]);
  useEffect(() => void load(), [load]);

  if (!rows) return null;

  return (
    <div className={s.page}>
      <Text as="h1" size={600} weight="semibold">
        Approvals
      </Text>
      {rows.length === 0 ? (
        <div className={s.empty}>
          <CheckmarkCircle24Regular />
          <Text>Nothing waiting</Text>
        </div>
      ) : (
        rows.map(({ agent, items }) => (
          <section key={agent.id} className={s.group} aria-label={agent.name}>
            <div className={s.who}>
              <AgentAvatar name={agent.name} size={24} />
              <Text weight="semibold">{agent.name}</Text>
            </div>
            {items.map((sg) => (
              <SuggestionCard key={sg.id} suggestion={sg} agent={agent} toasterId={toasterId} defaultExpanded onResolved={() => void load()} />
            ))}
          </section>
        ))
      )}
    </div>
  );
}
