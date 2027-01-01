import { Badge, Button, Field, Input, makeStyles, Select, Spinner, Textarea, type BadgeProps } from "@fluentui/react-components";
import { CalendarClock20Regular, Checkmark20Regular, Delete20Regular, Edit20Regular } from "@fluentui/react-icons";
import type { EmailDraft, MailAccount, MeetingChange, MeetingEdit, MeetingPartName, MeetingPartState } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { CardBoundary } from "../../components/CardBoundary";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { openConnect } from "./connect";
import { EmailCard } from "./EmailCard";
import { MeetingPreview, whenText } from "./meetingViews";
import { dismissedMeetings, isMeetingDirty, meetingForms, ownVersions, seenVersions, startMeetingEdit, type MeetingForm } from "./store";
import { useOutreachLoad } from "./ui";
import { CHANGED_MS, halfTyped, hashOf, MOVED_MS, nextFocus, useLatest, useLock } from "../../components/shared";
import { formatWhen, toLocalInput } from "../../time";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  card: { borderLeft: "3px solid #0f6cbd" },
  flagged: { borderLeft: "3px solid #bc4b09" },
  who: { fontWeight: 600, overflowWrap: "anywhere" },
  wide: { width: "100%" },
  two: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px", "& .fui-Input": { minWidth: 0 } },
});

const PARTS: { part: MeetingPartName; label: string }[] = [
  { part: "calendar", label: "Calendar" },
  { part: "lead", label: "Email to lead" },
  { part: "owner", label: "Your copy" },
];

const STATE: Record<Exclude<MeetingPartState, "none">, { label: string; color: BadgeProps["color"] }> = {
  waiting: { label: "Waiting", color: "informative" },
  working: { label: "Working", color: "brand" },
  done: { label: "Done", color: "success" },
  failed: { label: "Failed", color: "danger" },
  unknown: { label: "Unclear", color: "warning" },
  needs_approval: { label: "Needs approval", color: "warning" },
  not_sent: { label: "Not sent", color: "subtle" },
};

type Mail = "lead" | "owner";

/** Everything about a change that can alter what its card shows, or how tall it is. */
export const changeKey = (c: MeetingChange) =>
  [c.id, c.status, c.revision, c.error, ...PARTS.map(({ part }) => `${c.parts[part].state}/${c.parts[part].revision}/${c.parts[part].error}`)].join("|");

type CardProps = {
  change: MeetingChange;
  accounts: MailAccount[];
  toasterId: string;
  /** What is above this card: when that changes, the card moved under the pointer. */
  slot?: string;
  /** Replaced by a newer proposal while the owner was editing it. */
  gone?: boolean;
};

export function MeetingCard(props: CardProps) {
  const { change } = props;
  return (
    <CardBoundary
      version={changeKey(change)}
      label={`Meeting with ${change.leadEmail}`}
      skip={change.status === "proposed" ? () => window.growmos.meetings.reject(change.id) : undefined}
    >
      <Card {...props} />
    </CardBoundary>
  );
}

/** One booking or move: first the whole proposal to approve, then what happened to each of its three parts. */
function Card({ change, accounts, toasterId, slot = "", gone }: CardProps) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const form = meetingForms.useOne(change.id);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const card = useRef<HTMLElement>(null);
  const time = useRef<HTMLInputElement | null>(null);

  const { parts } = change;
  // "Changed": another revision than the one that was last on screen (and not the owner's own save).
  const revision = String(change.revision);
  const [first] = useState(() => (seenVersions.get(change.id) ?? revision) !== revision);
  const [chip, setChip] = useState(first);
  const [shown, setShown] = useState(revision);
  if (shown !== revision) {
    setShown(revision);
    setChip(true);
  }
  useEffect(() => void seenVersions.set(change.id, revision), [change.id, revision]);
  const changed = chip && !ownVersions.has(`${change.id}|${revision}`);
  const moved = useLock(slot, MOVED_MS, true);
  // Also when it changed while the page was closed.
  const justChanged = useLock(changeKey(change), CHANGED_MS, first);
  const locked = moved || justChanged;

  // The two emails as they are now, once they are written: Retry and Send act on these, not on the proposal.
  const [emails, setEmails] = useState<EmailDraft[]>([]);
  const [mailFailed, setMailFailed] = useState("");
  const latest = useLatest();
  const written = [parts.lead, parts.owner].map((p) => `${p.draftId}/${p.revision}/${p.state}/${p.accountId}`).join();
  const loadEmails = useCallback(() => {
    if (!parts.lead.draftId && !parts.owner.draftId) return;
    const current = latest();
    window.growmos.outreach
      .drafts({ leadId: change.leadId })
      .then((l) => {
        if (!current()) return;
        setEmails(l);
        setMailFailed("");
      })
      .catch((err: unknown) => current() && setMailFailed(errorText(err)));
  }, [change.leadId, written]);
  useOutreachLoad(loadEmails);
  const email = (part: Mail) => {
    const p = parts[part];
    const draft = p.draftId ? emails.find((d) => d.id === p.draftId) : undefined;
    // Only the very email the part speaks of.
    const seen = draft && draft.revision === p.revision && draft.accountId === p.accountId ? draft : undefined;
    // Edited, or from another mailbox, since the approval: it gets its own card, with its own buttons.
    const own = !!seen && ["approved", "sending", "failed", "unknown"].includes(seen.status) && (seen.revision > 1 || seen.accountId !== change.accountId);
    return { draft: seen, own, elsewhere: own || seen?.status === "pending" };
  };
  const mail = { lead: email("lead"), owner: email("owner") };
  const text = (part: Mail, field: "subject" | "body", proposed: string) => (parts[part].draftId ? (mail[part].draft?.[field] ?? "") : proposed);
  const shownBody = (part: Mail, proposed: string) =>
    parts[part].draftId && (!mail[part].draft || mail[part].elsewhere) ? null : text(part, "body", proposed);

  const open = change.status === "proposed";
  const account = accounts.find((a) => a.id === (mail.lead.draft?.accountId ?? change.accountId));
  const broken = !!account && account.status !== "ok";
  const dirty = form ? isMeetingDirty(form) : false;
  const dead = !!gone || !open;
  const stale = !!form && !dead && form.base.revision !== change.revision;
  // Nothing typed yet: the form follows the proposal. Typed text is never thrown away by an outside change.
  useEffect(() => {
    if (form && !dirty && (dead || stale)) meetingForms.set(change.id, dead ? undefined : startMeetingEdit(change));
  }, [form, dirty, stale, dead, change]);
  const editButton = useRef<HTMLButtonElement>(null);
  const focusSoon = (target: () => HTMLElement | null | undefined) => setTimeout(() => target()?.focus(), 50);
  const beginEdit = () => {
    meetingForms.set(change.id, startMeetingEdit(change));
    focusSoon(() => card.current?.querySelector<HTMLElement>("input:not([disabled]), select, textarea"));
  };
  const endEdit = () => {
    meetingForms.set(change.id, undefined);
    focusSoon(() => editButton.current ?? card.current);
  };
  // A half-typed date reads as empty: forget it rather than bring back an empty field.
  useEffect(
    () => () => {
      const f = meetingForms.get()[change.id];
      if (f?.half) meetingForms.set(change.id, { ...f, start: toLocalInput(f.base.start), half: false });
    },
    [change.id],
  );

  /** One engine call at a time; a refusal stays on the card. */
  async function run(kind: string, fn: () => Promise<void>, moveOn = false) {
    if (busy) return;
    const focusNext = moveOn ? nextFocus(card.current) : null;
    setBusy(kind);
    setError("");
    try {
      await fn();
      if (focusNext) setTimeout(focusNext, 0);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
      pingWaiting();
    }
  }

  const approve = () =>
    run(
      "approve",
      async () => {
        // Exactly the revision on screen.
        const after = await window.growmos.meetings.approve(change.id, change.revision);
        const bad = PARTS.find(({ part }) => ["failed", "unknown", "needs_approval", "not_sent"].includes(after.parts[part].state));
        const state = bad && after.parts[bad.part].state;
        if (bad && state && state !== "none") notify(`Approved. ${bad.label}: ${STATE[state].label.toLowerCase()}`, "warning");
        else notify("Approved");
      },
      true,
    );

  const save = (f: MeetingForm) =>
    run("save", async () => {
      if (halfTyped(time.current)) throw new Error("Finish the time, or clear it.");
      const was = startMeetingEdit(f.base);
      const edit: MeetingEdit = { id: change.id, revision: f.base.revision };
      for (const key of ["start", "link", "accountId", "subject", "body", "noticeSubject", "noticeBody"] as const) {
        if (f[key] !== was[key]) edit[key] = f[key];
      }
      const saved = await window.growmos.meetings.update(edit);
      ownVersions.add(`${saved.id}|${saved.revision}`);
      endEdit();
      notify("Saved");
    });

  const drop = () =>
    run(
      "reject",
      async () => {
        await window.growmos.meetings.reject(change.id);
        notify(open ? "Skipped" : "Dropped");
      },
      true,
    );

  const retry = (part: MeetingPartName) =>
    run(`retry ${part}`, async () => {
      const p = parts[part];
      // For an email: the one and the mailbox the owner sees.
      const after =
        part === "calendar"
          ? await window.growmos.meetings.retry(change.id, part)
          : await window.growmos.meetings.retry(change.id, part, p.revision ?? undefined, p.accountId);
      const bad = after.status === "proposed" || ["failed", "unknown", "needs_approval", "not_sent"].includes(after.parts[part].state);
      notify(bad ? (after.parts[part].error ?? after.error ?? "It didn't work.") : "Trying again", bad ? "warning" : "success");
    });

  const check = (part: MeetingPartName) =>
    run(`check ${part}`, async () => {
      const after = await window.growmos.meetings.checkUnknown(change.id, part);
      const state = after.parts[part].state;
      if (part === "calendar") setChecked(state === "unknown");
      // Found as it was approved. Anything else, an event at another time included, is not good news.
      if (after.status !== "proposed" && state === "done" && !after.error) notify("Found");
      else notify(state === "unknown" ? "Still unclear" : (after.error ?? after.parts[part].error ?? "Check it again."), "warning");
    });

  /** The calendar was checked and the event was not found: trying again is then offered. */
  const [checked, setChecked] = useState(false);
  const [resend, setResend] = useState<{ id: string; revision: number } | null>(null);
  const settle = (draft: EmailDraft, choice: "sent" | "send_again", revision = draft.revision) =>
    run("settle", async () => {
      const after = await window.growmos.outreach.settleUnknown(draft.id, choice, revision);
      notify(choice === "sent" ? "Marked as sent" : after.status === "sent" ? "Found: it was sent" : "Sending again");
    });
  const skipEmail = (draft: EmailDraft) =>
    run("skip", async () => {
      await window.growmos.outreach.skip(draft.id, draft.revision);
      notify("Skipped");
    });
  const unfinished = Object.values(parts).filter((p) => p.state !== "done" && p.state !== "none");
  const cancelled = change.status === "approved" && unfinished.length > 0 && unfinished.every((p) => p.state === "not_sent");

  // Once an email is written, Send and Retry go from its own mailbox, not from the proposal's.
  const boxOf = (id: string | null) => accounts.find((a) => a.id === id)?.email;
  const leadBox = parts.lead.draftId ? boxOf(parts.lead.accountId) : (change.accountEmail ?? undefined);
  const noticeBox = parts.owner.draftId ? (boxOf(parts.owner.accountId) ?? "No mailbox") : null;

  const name = change.leadName || change.leadEmail;
  const set = (patch: Partial<MeetingForm>) => form && meetingForms.set(change.id, { ...form, ...patch });
  const mailbox = broken ? <span className={s.warn}>{`Needs reconnect: ${account.email}`}</span> : (leadBox ?? <span className={s.warn}>No mailbox</span>);

  return (
    <section
      ref={card}
      data-email-card
      tabIndex={-1}
      className={`${s.card} ${changed ? c.flagged : c.card}`}
      aria-label={`Meeting with ${change.leadEmail}`}
      onClickCapture={ignoreRepeatClick}
    >
      <div className={s.row}>
        <span className={c.who}>{name}</span>
        <Badge appearance="outline" color="informative" shape="rounded">
          {change.kind === "move" ? "Move" : "New meeting"}
        </Badge>
        {changed && (
          <Badge appearance="filled" color="warning" shape="rounded">
            Changed
          </Badge>
        )}
      </div>

      {!form && (
        <MeetingPreview
          when={whenText(change.start, change.oldStart)}
          from={mailbox}
          to={change.leadName ? `${change.leadName} <${change.leadEmail}>` : change.leadEmail}
          link={change.link}
          subject={text("lead", "subject", change.subject)}
          body={shownBody("lead", change.body)}
          noticeSubject={text("owner", "subject", change.noticeSubject)}
          noticeBody={shownBody("owner", change.noticeBody)}
        />
      )}

      {open && change.warnings.map((w) => (
        <span key={w} className={s.warn}>
          {w}
        </span>
      ))}
      {change.error && change.error !== error && !PARTS.some(({ part }) => parts[part].error === change.error) && <span className={s.warn}>{change.error}</span>}

      {form && (
        <div className={s.col}>
          {dead && dirty && (
            <div className={s.col} role="alert">
              <span className={s.error}>{gone ? "This proposal was replaced." : "This proposal can't be changed any more."}</span>
              <span className={s.muted}>Copy your text before discarding.</span>
            </div>
          )}
          {stale && dirty && busy !== "save" && (
            <div className={s.row} role="alert">
              <span className={s.error}>This proposal changed while you were editing.</span>
              <Button size="small" onClick={() => meetingForms.set(change.id, startMeetingEdit(change))}>
                Use new
              </Button>
              <Button
                size="small"
                onClick={() => {
                  // What the owner typed stays; everything else is the new version.
                  const was = startMeetingEdit(form.base);
                  const next = startMeetingEdit(change);
                  for (const key of ["start", "link", "accountId", "subject", "body", "noticeSubject", "noticeBody"] as const) {
                    if (form[key] !== was[key]) next[key] = form[key];
                  }
                  meetingForms.set(change.id, next);
                }}
              >
                Keep mine
              </Button>
            </div>
          )}
          <div className={c.two}>
            <Field label="When">
              <Input type="datetime-local" disabled={change.eventKept} input={{ ref: time }} value={form.start} onChange={(_, d) => set({ start: d.value, half: halfTyped(time.current) })} />
            </Field>
            <Field label="From">
              <Select value={form.accountId} onChange={(_, d) => set({ accountId: d.value })}>
                {!accounts.some((a) => a.id === form.accountId) && <option value={form.accountId}>No mailbox</option>}
                {accounts
                  .filter((a) => a.status === "ok" || a.id === form.accountId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
          <Field label="Your own meeting link">
            <Input type="url" placeholder="https://" value={form.link} maxLength={500} onChange={(_, d) => set({ link: d.value })} />
          </Field>
          <Field label="Subject">
            <Input value={form.subject} readOnly={change.subjectFixed} maxLength={300} onChange={(_, d) => set({ subject: d.value })} />
          </Field>
          <Field label="Email to them">
            <Textarea className={c.wide} textarea={{ rows: 9 }} resize="vertical" maxLength={20000} value={form.body} onChange={(_, d) => set({ body: d.value })} />
          </Field>
          <Field label="Your copy: subject">
            <Input value={form.noticeSubject} maxLength={300} onChange={(_, d) => set({ noticeSubject: d.value })} />
          </Field>
          <Field label="Your copy">
            <Textarea className={c.wide} textarea={{ rows: 6 }} resize="vertical" maxLength={20000} value={form.noticeBody} onChange={(_, d) => set({ noticeBody: d.value })} />
          </Field>
        </div>
      )}

      {error && (
        <span className={s.error} role="alert">
          {error}
        </span>
      )}

      {open && !form && !change.eventKept && change.options.length > 0 && (
        <div className={s.row} role="group" aria-label="Other free times">
          <span className={s.label}>Other times</span>
          {change.options
            .filter((o) => o.start !== change.start)
            .map((o) => (
              <Button
                key={o.start}
                size="small"
                shape="circular"
                icon={<CalendarClock20Regular />}
                disabled={locked || !!busy}
                onClick={() =>
                  void run("time", async () => {
                    const saved = await window.growmos.meetings.update({ id: change.id, revision: change.revision, start: o.start });
                    ownVersions.add(`${saved.id}|${saved.revision}`);
                    notify("Time changed");
                  })
                }
              >
                {formatWhen(o.start)}
              </Button>
            ))}
        </div>
      )}

      {(open || form) &&
        (form ? (
          <div className={s.row}>
            {!dead && (
              <Button
                appearance="primary"
                icon={busy === "save" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
                disabled={locked || !!busy || stale}
                onClick={() => void save(form)}
              >
                Save
              </Button>
            )}
            <Button
              appearance="subtle"
              disabled={!!busy}
              onClick={() => {
                endEdit();
                setError("");
              }}
            >
              {dirty ? "Discard" : "Cancel"}
            </Button>
          </div>
        ) : (
          <div className={s.row}>
            {broken && (
              <Button appearance="primary" onClick={() => openConnect(account)}>
                Reconnect
              </Button>
            )}
            <Button
              appearance="primary"
              icon={busy === "approve" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
              disabled={locked || !!busy || broken}
              onClick={() => void approve()}
            >
              Approve
            </Button>
            <Button ref={editButton} icon={<Edit20Regular />} disabled={!!busy} onClick={beginEdit}>
              Edit
            </Button>
            <span className={s.grow} />
            <Button appearance="subtle" icon={<Delete20Regular />} disabled={locked || !!busy} onClick={() => void drop()}>
              Skip
            </Button>
          </div>
        ))}

      {change.status === "approved" && (
        <div className={s.col}>
          {mailFailed && (
            <div className={s.row} role="alert">
              <span className={s.error}>{mailFailed}</span>
              <Button size="small" onClick={loadEmails}>
                Try again
              </Button>
            </div>
          )}
          {PARTS.map(({ part, label }) => {
            const p = parts[part];
            if (p.state === "none") return null;
            const m = part === "calendar" ? undefined : mail[part];
            const draft = m?.draft;
            const off = locked || !!busy;
            return (
              <div key={part} className={s.col}>
                <div className={s.row} role="group" aria-label={label}>
                  <span>{label}</span>
                  <Badge appearance="tint" color={STATE[p.state].color} shape="rounded">
                    {STATE[p.state].label}
                  </Badge>
                  {!m?.own && (
                    <>
                      {(p.state === "failed" || (p.state === "not_sent" && part !== "calendar")) && (
                        <Button size="small" appearance="primary" disabled={off || (!!m && !draft)} onClick={() => void retry(part)}>
                          {p.state === "failed" ? "Retry" : "Send"}
                        </Button>
                      )}
                      {p.state === "failed" && draft && (
                        <Button size="small" disabled={off} onClick={() => void skipEmail(draft)}>
                          Skip
                        </Button>
                      )}
                      {p.state === "unknown" && (
                        <Button size="small" appearance="primary" disabled={off} onClick={() => void check(part)}>
                          Check
                        </Button>
                      )}
                      {p.state === "unknown" && part === "calendar" && checked && (
                        <Button size="small" disabled={off} onClick={() => void retry(part)}>
                          Retry
                        </Button>
                      )}
                      {p.state === "unknown" && draft && (
                        <>
                          <Button size="small" disabled={off} onClick={() => void settle(draft, "sent")}>
                            It was sent
                          </Button>
                          <Button size="small" disabled={off} onClick={() => setResend({ id: draft.id, revision: draft.revision })}>
                            Send again
                          </Button>
                        </>
                      )}
                    </>
                  )}
                  {part === "owner" && noticeBox && !m?.own && noticeBox !== (leadBox ?? "No mailbox") && <span className={s.muted}>{`From ${noticeBox}`}</span>}
                  {p.error && !m?.own && <span className={p.state === "failed" ? s.error : s.warn}>{p.error}</span>}
                </div>
                {m?.own && draft && <EmailCard draft={draft} accounts={accounts} toasterId={toasterId} slot={hashOf(`${slot}|${changeKey(change)}`)} />}
              </div>
            );
          })}
          <div className={s.row}>
            {/* Only while nothing was booked or queued. */}
            {!parts.lead.draftId && parts.calendar.state !== "done" && parts.calendar.state !== "none" && (
              <Button appearance="subtle" icon={<Delete20Regular />} disabled={locked || !!busy} onClick={() => void drop()}>
                Drop
              </Button>
            )}
            {cancelled && (
              <Button appearance="subtle" disabled={locked} onClick={() => dismissedMeetings.set(change.id, true)}>
                Dismiss
              </Button>
            )}
          </div>
        </div>
      )}
      {resend && (
        <ConfirmDialog
          title="Send again?"
          text="It may arrive twice."
          action="Send again"
          onCancel={() => setResend(null)}
          onConfirm={() => {
            const { id, revision } = resend;
            setResend(null);
            const draft = emails.find((d) => d.id === id);
            if (draft) void settle(draft, "send_again", revision);
          }}
        />
      )}
    </section>
  );
}
