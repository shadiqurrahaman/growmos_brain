import { Badge, Button, Checkbox, Text } from "@fluentui/react-components";
import { CalendarClock20Regular, Checkmark20Regular } from "@fluentui/react-icons";
import type { DraftRef, DraftResult, EmailDraft, MailAccount } from "@growmos/shared";
import { useCallback, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { EmailCard } from "./EmailCard";
import { SendTimeDialog } from "./SendTimeDialog";
import { drafts as typing, isDirty, setDraftUi, versionOf } from "./store";
import { hashOf } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

/** Approvals > Emails: waiting ones (tick several), then the ones that need a look, then the queue. */
export function EmailSection({
  drafts,
  accounts,
  toasterId,
  above: top = "",
  elsewhere,
}: {
  drafts: EmailDraft[];
  accounts: MailAccount[];
  toasterId: string;
  /** What is above this list: when that changes, its cards move. */
  above?: string;
  /** Emails shown on a meeting card: not repeated here, typed text or not. */
  elsewhere?: Set<string>;
}) {
  const s = useCardStyles();
  const notify = useNotify(toasterId);
  // Draws again when a form opens, closes or becomes changed, not on every letter typed.
  typing.useSelect((all) =>
    Object.entries(all)
      .map(([id, u]) => `${id}:${u.edit ? 1 : 0}${u.busy ? 1 : 0}${u.edit && isDirty(u.edit) ? 1 : 0}`)
      .join(),
  );
  const uis = typing.get();
  // Ticked emails with the version that was ticked: a changed one drops out by itself.
  const [ticked, setTicked] = useState<Record<string, string>>({});
  const [timing, setTiming] = useState<DraftRef[] | null>(null);
  const [busy, setBusy] = useState(false);

  // Emails that left the list while the owner had typed something: kept on screen.
  const orphans = Object.values(uis)
    .map((u) => u.edit)
    .filter((e) => e && isDirty(e) && !elsewhere?.has(e.draft.id) && !drafts.some((d) => d.id === e.draft.id))
    .map((e) => e!.draft);

  const waiting = drafts.filter((d) => d.status === "pending");
  const attention = drafts.filter((d) => d.status === "failed" || d.status === "unknown");
  const queue = drafts.filter((d) => d.status === "approved" || d.status === "sending");
  const selectable = (d: EmailDraft) =>
    (d.status === "pending" || d.status === "approved") && !uis[d.id]?.edit && !uis[d.id]?.busy;
  const selected = drafts.filter((d) => selectable(d) && ticked[d.id] === versionOf(d));
  const toApprove = selected.filter((d) => d.status === "pending" && d.accountId);
  const allWaiting = waiting.filter(selectable);
  const allTicked = allWaiting.length > 0 && allWaiting.every((d) => ticked[d.id] === versionOf(d));

  const toggle = useCallback(
    (d: EmailDraft, on: boolean) => setTicked(({ [d.id]: _, ...rest }) => (on ? { ...rest, [d.id]: versionOf(d) } : rest)),
    [],
  );

  if (drafts.length === 0 && orphans.length === 0) return null;

  const report = (results: DraftResult[], done: string) => {
    for (const r of results) if (!r.ok) setDraftUi(r.id, { error: r.error ?? "Something went wrong. Please try again." });
    else setDraftUi(r.id, { error: undefined });
    const ok = results.filter((r) => r.ok).length;
    const failed = results.length - ok;
    if (ok) notify(`${ok} ${done}${failed ? `, ${failed} not` : ""}`, failed ? "warning" : "success");
    else notify(results[0]?.error ?? "Nothing was changed.", "error");
  };

  async function approveSelected() {
    if (busy) return;
    setBusy(true);
    try {
      const results = await window.growmos.outreach.approve(toApprove.map((d) => ({ id: d.id, revision: d.revision, accountId: d.accountId })));
      report(results, "approved");
      setTicked({});
      pingWaiting();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  const order = [...waiting, ...attention, ...queue, ...orphans];
  // For each card: what is above it.
  const slots = new Map<string, string>();
  let above = top;
  for (const d of order) {
    slots.set(d.id, above);
    above = hashOf(`${above}|${d.id}|${d.status}|${d.revision}|${d.error}|${d.warning}`);
  }
  const gone = new Set(orphans.map((d) => d.id));
  const picked = new Set(selected.map((d) => d.id));
  const card = (d: EmailDraft) => (
    <EmailCard
      key={d.id}
      draft={d}
      accounts={accounts}
      toasterId={toasterId}
      slot={slots.get(d.id)}
      gone={gone.has(d.id)}
      onSelect={d.status === "pending" || d.status === "approved" ? toggle : undefined}
      checked={picked.has(d.id)}
      canSelect={selectable(d)}
    />
  );

  return (
    <section className={s.col} aria-label="Emails" onClickCapture={ignoreRepeatClick}>
      <div className={s.row}>
        <Text weight="semibold">Emails</Text>
        {waiting.length > 0 && (
          <Badge appearance="tint" color="brand" shape="rounded">
            {waiting.length}
          </Badge>
        )}
      </div>
      {(waiting.length > 0 || queue.length > 0) && (
        <div className={s.row} role="toolbar" aria-label="Selected emails">
          <Checkbox
            label="All waiting"
            checked={allTicked}
            disabled={allWaiting.length === 0}
            onChange={(_, d) => setTicked(d.checked === true ? Object.fromEntries(allWaiting.map((x) => [x.id, versionOf(x)])) : {})}
          />
          <span className={s.grow} />
          <Button
            appearance={toApprove.length ? "primary" : "secondary"}
            icon={<Checkmark20Regular />}
            disabled={!toApprove.length || busy}
            onClick={() => void approveSelected()}
          >
            {toApprove.length ? `Approve ${toApprove.length}` : "Approve selected"}
          </Button>
          <Button
            icon={<CalendarClock20Regular />}
            disabled={!selected.length || busy}
            onClick={() => setTiming(selected.map((d) => ({ id: d.id, revision: d.revision })))}
          >
            Set send time
          </Button>
        </div>
      )}
      {/* One list, so a card that changes group stays the same card (and notices that it moved). */}
      {[
        ...waiting.map(card),
        attention.length > 0 && (
          <span key="look" className={s.label}>
            Needs a look
          </span>
        ),
        ...attention.map(card),
        queue.length > 0 && (
          <span key="queue" className={s.label}>
            In queue
          </span>
        ),
        ...queue.map(card),
        ...orphans.map(card),
      ]}
      {timing && (
        <SendTimeDialog
          items={timing}
          onClose={() => setTiming(null)}
          onResults={(results) => {
            report(results, "moved");
            setTicked({});
          }}
        />
      )}
    </section>
  );
}
