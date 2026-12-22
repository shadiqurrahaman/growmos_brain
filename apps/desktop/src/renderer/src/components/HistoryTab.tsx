import {
  Badge,
  Button,
  makeStyles,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  tokens,
} from "@fluentui/react-components";
import { ArrowUndo20Regular } from "@fluentui/react-icons";
import type { Agent, AgentVersion } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { timeAgo } from "../time";
import { errorText, useNotify } from "./notify";

const useStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    maxWidth: "900px",
    overflow: "hidden",
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

const COLOR: Record<string, "brand" | "success" | "warning" | "informative"> = {
  you: "brand",
  feedback: "success",
  rollback: "warning",
};

export function HistoryTab({
  agent,
  toasterId,
  onAgentChanged,
}: {
  agent: Agent;
  toasterId: string;
  onAgentChanged: (agent: Agent) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [busy, setBusy] = useState(false);
  const [versions, setVersions] = useState<AgentVersion[]>([]);
  const load = useCallback(
    async () => setVersions((await window.growmos.agents.versions(agent.id)).sort((a, b) => b.version - a.version)),
    [agent.id],
  );
  useEffect(() => void load(), [load, agent.version]);

  async function restore(v: number) {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await window.growmos.agents.rollback(agent.id, v);
      notify(`Version ${v} restored`);
      onAgentChanged(updated);
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.card}>
      <Table aria-label="Versions">
        <TableHeader>
          <TableRow>
            <TableHeaderCell style={{ width: 70 }}>Version</TableHeaderCell>
            <TableHeaderCell style={{ width: 110 }}>By</TableHeaderCell>
            <TableHeaderCell>Reason</TableHeaderCell>
            <TableHeaderCell style={{ width: 120 }}>When</TableHeaderCell>
            <TableHeaderCell style={{ width: 110 }} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {versions.map((v) => (
            <TableRow key={v.version}>
              <TableCell>v{v.version}</TableCell>
              <TableCell>
                <Badge appearance="tint" color={COLOR[v.changedBy] ?? "informative"}>
                  {v.changedBy}
                </Badge>
              </TableCell>
              <TableCell>{v.reason ?? <span className={s.muted}>—</span>}</TableCell>
              <TableCell>{timeAgo(v.createdAt)}</TableCell>
              <TableCell>
                {v.version === agent.version ? (
                  <Badge appearance="outline" color="informative">
                    Current
                  </Badge>
                ) : (
                  <Button size="small" icon={<ArrowUndo20Regular />} disabled={busy} onClick={() => void restore(v.version)}>
                    Restore
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
