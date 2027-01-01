import { Switch, Text } from "@fluentui/react-components";
import type { AgentToolInfo } from "@growmos/shared";
import { useEffect, useState } from "react";
import { errorText, useNotify } from "./notify";
import { useCardStyles } from "./cardStyles";

/** The tools an agent gets from its plugin, each on or off. Nothing is shown for other agents. */
export function AgentTools({ agentId, toasterId }: { agentId: string; toasterId: string }) {
  const s = useCardStyles();
  const notify = useNotify(toasterId);
  const [tools, setTools] = useState<AgentToolInfo[]>([]);

  useEffect(() => {
    window.growmos.agentTools
      .list(agentId)
      .then(setTools)
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [agentId]);

  if (!tools.length) return null;
  return (
    <section className={s.card} style={{ maxWidth: "820px", marginTop: "14px" }} aria-label="Tools">
      <Text weight="semibold">Tools</Text>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "4px" }}>
        {tools.map((t) => (
          <Switch
            key={t.name}
            label={t.label}
            checked={t.enabled}
            onChange={(_, d) =>
              window.growmos.agentTools
                .set(agentId, t.name, d.checked)
                .then(setTools)
                .catch((err: unknown) => notify(errorText(err), "error"))
            }
          />
        ))}
      </div>
    </section>
  );
}
