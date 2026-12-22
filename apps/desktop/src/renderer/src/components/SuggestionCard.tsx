import { Button, makeStyles, Spinner, Text, tokens } from "@fluentui/react-components";
import {
  Checkmark20Regular,
  ChevronDown20Regular,
  ChevronUp20Regular,
  Dismiss20Regular,
  Lightbulb20Regular,
} from "@fluentui/react-icons";
import type { Agent, RoleCard, Suggestion } from "@growmos/shared";
import { useEffect, useState } from "react";
import { timeAgo } from "../time";
import { errorText, useNotify } from "./notify";
import { pingWaiting } from "./waiting";

const useStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: `1px solid #c7e0f4`,
    borderLeft: "3px solid #0f6cbd",
    borderRadius: tokens.borderRadiusXLarge,
    padding: "8px 12px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  head: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  icon: { color: "#0f6cbd", display: "flex" },
  grow: { flex: "1", minWidth: 0 },
  time: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  field: { display: "flex", flexDirection: "column", gap: "4px" },
  fieldName: { fontSize: "12px", fontWeight: 600, color: tokens.colorNeutralForeground3 },
  before: {
    background: "#fdf3f4",
    color: "#a4262c",
    borderRadius: tokens.borderRadiusMedium,
    padding: "6px 10px",
    fontSize: "13px",
    whiteSpace: "pre-wrap",
    maxHeight: "110px",
    overflowY: "auto",
  },
  after: {
    background: "#f1faf1",
    color: "#0b5a0b",
    borderRadius: tokens.borderRadiusMedium,
    padding: "6px 10px",
    fontSize: "13px",
    whiteSpace: "pre-wrap",
    maxHeight: "110px",
    overflowY: "auto",
  },
  actions: { display: "flex", gap: "6px", alignItems: "center", flex: "none" },
  changes: { display: "flex", flexDirection: "column", gap: "10px", maxHeight: "220px", overflowY: "auto", paddingRight: "4px" },
});

type Change = { field: string; before: string; after: string };

function diff(base: RoleCard, next: RoleCard): Change[] {
  const out: Change[] = [];
  if (base.job !== next.job) out.push({ field: "Job", before: base.job, after: next.job });
  const removed = base.never.filter((n) => !next.never.includes(n));
  const added = next.never.filter((n) => !base.never.includes(n));
  if (removed.length || added.length) {
    out.push({ field: "Never", before: removed.map((n) => `- ${n}`).join("\n"), after: added.map((n) => `+ ${n}`).join("\n") });
  }
  if (base.instructions !== next.instructions) {
    out.push({ field: "Instructions", before: base.instructions, after: next.instructions });
  }
  return out;
}

/** A pending change to an agent: reason, before/after of what changes, Approve / Reject. */
export function SuggestionCard({
  suggestion,
  agent,
  toasterId,
  onResolved,
  defaultExpanded = false,
}: {
  suggestion: Suggestion;
  /** The agent as it is now; used as the "before" when the old version can't be found. */
  agent: Agent;
  toasterId: string;
  /** Called after approve (with the new agent), reject (null) or a failed approve (null) so lists refresh. */
  onResolved: (agent: Agent | null) => void;
  defaultExpanded?: boolean;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [base, setBase] = useState<RoleCard>(agent.card);
  const [open, setOpen] = useState(defaultExpanded);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);

  useEffect(() => {
    let live = true;
    window.growmos.agents
      .versions(suggestion.agentId)
      .then((list) => {
        const v = list.find((x) => x.version === suggestion.baseVersion);
        if (live && v) setBase(v.card);
      })
      .catch((err: unknown) => notify(errorText(err), "error"));
    return () => {
      live = false;
    };
  }, [suggestion.agentId, suggestion.baseVersion, notify]);

  const changes = diff(base, suggestion.proposedCard);

  async function approve() {
    setBusy("approve");
    try {
      const updated = await window.growmos.suggestions.approve(suggestion.id);
      notify(`Saved as version ${updated.version}`);
      onResolved(updated);
    } catch (err) {
      notify(errorText(err), "error");
      onResolved(null);
    } finally {
      setBusy(null);
      pingWaiting();
    }
  }

  async function reject() {
    setBusy("reject");
    try {
      await window.growmos.suggestions.reject(suggestion.id);
      notify("Suggestion rejected");
      onResolved(null);
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(null);
      pingWaiting();
    }
  }

  return (
    <section className={s.card} aria-label="Suggested change">
      <div className={s.head}>
        <span className={s.icon}>
          <Lightbulb20Regular />
        </span>
        <Text weight="semibold" className={s.grow}>
          {suggestion.reason}
        </Text>
        <span className={s.time}>{timeAgo(suggestion.createdAt)}</span>
        <div className={s.actions}>
          <Button
            size="small"
            appearance="subtle"
            aria-expanded={open}
            icon={open ? <ChevronUp20Regular /> : <ChevronDown20Regular />}
            iconPosition="after"
            onClick={() => setOpen(!open)}
          >
            Changes
          </Button>
          <Button
            size="small"
            icon={busy === "reject" ? <Spinner size="tiny" /> : <Dismiss20Regular />}
            disabled={busy !== null}
            onClick={() => void reject()}
          >
            Reject
          </Button>
          <Button
            size="small"
            appearance="primary"
            icon={busy === "approve" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
            disabled={busy !== null}
            onClick={() => void approve()}
          >
            Approve
          </Button>
        </div>
      </div>
      {open && (
        <div className={s.changes}>
          {changes.map((c) => (
            <div key={c.field} className={s.field}>
              <span className={s.fieldName}>{c.field}</span>
              {c.before && <div className={s.before}>{c.before}</div>}
              {c.after && <div className={s.after}>{c.after}</div>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
