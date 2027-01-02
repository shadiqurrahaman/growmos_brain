import {
  Badge,
  Button,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderTitle,
  Field,
  Input,
  Link,
  makeStyles,
  OverlayDrawer,
  Spinner,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { Dismiss24Regular, Edit20Regular, Play20Regular, Prohibited20Regular, Sparkle20Regular } from "@fluentui/react-icons";
import type { LeadDetail, LeadMessage, MailAccount, MeetingList } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { EmailCard } from "./EmailCard";
import { LeadMeetings, meetingDraftIds, openChanges } from "./LeadMeetings";
import { changeKey } from "./MeetingCard";
import { dirtyIds, dismissedMeetings, drafts, isDirty, leadForms, type LeadForm } from "./store";
import { INTENT_LABEL, LEAD_STATUS, LeadStatusChip, useOutreachLoad } from "./ui";
import { canWriteFirst, WriteEmailWindow } from "./WriteEmailWindow";
import { formatWhen, toLocalInput } from "../../time";
import { halfTyped, hashOf, openWeb, useLatest } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  body: { display: "flex", flexDirection: "column", gap: "14px", paddingTop: "8px", paddingBottom: "16px" },
  talk: { display: "flex", flexDirection: "column", gap: "8px", margin: 0, padding: 0, listStyle: "none" },
  bubble: {
    maxWidth: "88%",
    padding: "8px 12px",
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    background: "#ffffff",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  mine: { alignSelf: "flex-end", background: "#ebf3fc", color: "#0c3b5e" },
  theirs: { alignSelf: "flex-start" },
  subject: { fontWeight: 600, overflowWrap: "anywhere" },
  text: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "240px", overflowY: "auto", userSelect: "text" },
});

const OPEN = ["pending", "approved", "sending", "failed", "unknown"];

function Bubble({ m, who, address }: { m: LeadMessage; who: string; address: string }) {
  const s = useCardStyles();
  const c = useStyles();
  const out = m.direction === "out";
  // Someone else answered for them: say who.
  const other = !out && m.fromEmail && m.fromEmail.toLowerCase() !== address.toLowerCase() ? m.fromEmail : null;
  return (
    <li className={`${c.bubble} ${out ? c.mine : c.theirs}`} aria-label={out ? "Sent" : `From ${other ?? who}`}>
      {other && <span className={s.warn}>{`From ${other}`}</span>}
      <span className={c.subject}>{m.subject}</span>
      <div className={c.text} tabIndex={0}>
        {m.body || "Read it in your mailbox."}
      </div>
      <span className={s.muted}>{formatWhen(m.createdAt)}</span>
    </li>
  );
}

export function LeadDrawer({ leadId, toasterId, onClose }: { leadId: string | null; toasterId: string; onClose: () => void }) {
  return (
    <OverlayDrawer open={leadId !== null} position="end" size="medium" onOpenChange={(_, d) => !d.open && onClose()}>
      {leadId !== null && <Content key={leadId} leadId={leadId} toasterId={toasterId} onClose={onClose} />}
    </OverlayDrawer>
  );
}

function Content({ leadId, toasterId, onClose }: { leadId: string; toasterId: string; onClose: () => void }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [meetings, setMeetings] = useState<MeetingList>({ meetings: [], changes: [] });
  // Kept by lead: a click outside or a page change does not lose what was typed.
  const form = leadForms.useOne(leadId);
  const setForm = (next: LeadForm | undefined) => leadForms.set(leadId, next);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const time = useRef<HTMLInputElement | null>(null);
  const latest = useLatest();
  drafts.useSelect(dirtyIds);
  // A half-typed date reads as empty: forget it rather than bring back an empty field.
  useEffect(
    () => () => {
      const f = leadForms.get()[leadId];
      if (f?.halfTime) leadForms.set(leadId, { ...f, sendAt: f.base.sendAt, halfTime: false });
    },
    [leadId],
  );

  const load = useCallback(() => {
    const current = latest();
    Promise.all([window.growmos.leads.get(leadId), window.growmos.mail.accounts(), window.growmos.meetings.list({ leadId })])
      .then(([l, a, m]) => {
        if (!current()) return;
        setAccounts(a);
        setMeetings(m);
        setLead(l);
      })
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [leadId]);
  useOutreachLoad(load);

  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      load();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
      pingWaiting();
    }
  }

  // The emails of a meeting show on its card; one that needs a new approval shows here as well.
  const covered = meetingDraftIds(openChanges(meetings, dismissedMeetings.get()));
  const open = lead?.drafts.filter((d) => OPEN.includes(d.status) && !covered.has(d.id)) ?? [];
  // Text typed into an email that is no longer open stays on screen.
  const orphans = Object.values(drafts.get())
    .map((u) => u.edit)
    .filter((e) => e && isDirty(e) && e.draft.leadId === leadId && !covered.has(e.draft.id) && !open.some((d) => d.id === e.draft.id))
    .map((e) => e!.draft);
  const last = lead?.drafts[lead.drafts.length - 1];
  const stopped = lead?.status === "stopped";
  const closed = stopped || lead?.status === "not_interested" || lead?.blocked;
  // Nobody is emailed by themselves: the first email is written when asked for here or in the list.
  const neverEmailed = lead?.status === "scheduled" && !last && lead.writing === null;
  const writeAgain =
    !!lead && !closed && !open.length && lead.writing !== "writing" && lead.writing !== "waiting" && (neverEmailed || lead.writing === "failed" || last?.status === "skipped");

  const save = () =>
    run(async () => {
      if (!lead || !form) return;
      if (halfTyped(time.current)) throw new Error("Finish the time, or clear it.");
      // Only what the owner changed: the form may have been open for a while.
      const changed = (key: keyof LeadForm["base"]) => (form[key] !== form.base[key] ? form[key] : undefined);
      await window.growmos.leads.update({
        id: lead.id,
        name: changed("name"),
        company: changed("company"),
        description: changed("description"),
        sendAt: changed("sendAt"),
      });
      setForm(undefined);
      notify("Saved");
    });

  return (
    <>
      <DrawerHeader>
        <DrawerHeaderTitle action={<Button appearance="subtle" aria-label="Close" icon={<Dismiss24Regular />} onClick={onClose} />}>
          {lead ? lead.name || lead.email : "Lead"}
        </DrawerHeaderTitle>
      </DrawerHeader>
      <DrawerBody>
        {!lead ? (
          <Spinner size="small" />
        ) : (
          <div className={c.body} data-focus-scope onClickCapture={ignoreRepeatClick}>
            <div className={s.row} tabIndex={-1} data-focus-home aria-label="Status" role="group">
              <LeadStatusChip status={lead.status} />
              {lead.blocked && (
                <Badge appearance="tint" color="severe" shape="rounded">
                  Do not contact
                </Badge>
              )}
              {lead.writing === "waiting" && !open.length && <span className={s.muted}>Waiting to write</span>}
              {lead.writing === "writing" && (
                <span className={s.row} role="status">
                  <Spinner size="tiny" /> Writing...
                </span>
              )}
            </div>
            <div style={{ overflowWrap: "anywhere" }}>
              <div>{lead.email}</div>
              {lead.company && <div className={s.muted}>{lead.company}</div>}
              {!form && lead.description && <div className={s.muted}>{lead.description}</div>}
              {lead.sourceUrl && (
                <div className={s.row}>
                  <Link as="button" type="button" title={lead.sourceUrl} onClick={() => openWeb(lead.sourceUrl!)}>
                    Found here
                  </Link>
                </div>
              )}
            </div>

            {(lead.intent || lead.summary || lead.preferredTime) && (
              <div className={s.row}>
                {lead.intent && INTENT_LABEL[lead.intent] !== LEAD_STATUS[lead.status].label && (
                  <Badge appearance="tint" color="brand" shape="rounded">
                    {INTENT_LABEL[lead.intent]}
                  </Badge>
                )}
                {lead.summary && <span>{lead.summary}</span>}
                {lead.preferredTime && <span className={s.muted}>{`Asked for ${formatWhen(lead.preferredTime)}`}</span>}
              </div>
            )}
            {lead.notice && <span className={s.warn}>{lead.notice}</span>}
            {(lead.error || lead.writeError) && <span className={s.error}>{lead.writeError ?? lead.error}</span>}
            {writeAgain && (
              <div className={s.row}>
                <Button
                  icon={<Sparkle20Regular />}
                  disabled={busy}
                  // A first email: choose a template, or let the AI write all of it.
                  onClick={() => (canWriteFirst(lead) && !lead.messages.length ? setWriting(true) : void run(() => window.growmos.outreach.writeAgain(lead.id)))}
                >
                  {neverEmailed ? "Write email" : "Write again"}
                </Button>
              </div>
            )}

            <LeadMeetings
              lead={lead}
              list={meetings}
              accounts={accounts}
              toasterId={toasterId}
              slot={hashOf([lead.intent, lead.summary, lead.notice, lead.error, lead.writeError, lead.writing, writeAgain].join("|"))}
            />

            {[...open, ...orphans].map((d, i, all) => (
              <EmailCard
                key={d.id}
                draft={d}
                accounts={accounts}
                toasterId={toasterId}
                gone={orphans.includes(d)}
                // What is above it: when that changes, the card moved under the pointer.
                slot={hashOf(
                  [lead.intent, lead.summary, lead.notice, lead.error, lead.writeError, lead.writing, writeAgain, ...meetings.changes.map(changeKey), ...all.slice(0, i).map((x) => `${x.id}|${x.status}|${x.revision}`)].join("|"),
                )}
              />
            ))}

            {lead.messages.length > 0 && (
              <ul className={c.talk} aria-label="Conversation">
                {lead.messages.map((m) => (
                  <Bubble key={m.id} m={m} who={lead.name || lead.email} address={lead.email} />
                ))}
              </ul>
            )}

            {form ? (
              <form
                className={s.col}
                aria-label="Details"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <Field label="Name">
                  <Input autoFocus value={form.name} maxLength={200} onChange={(_, d) => setForm({ ...form, name: d.value })} />
                </Field>
                <Field label="Company">
                  <Input value={form.company} maxLength={200} onChange={(_, d) => setForm({ ...form, company: d.value })} />
                </Field>
                <Field label="About them">
                  <Textarea rows={3} maxLength={4000} value={form.description} onChange={(_, d) => setForm({ ...form, description: d.value })} />
                </Field>
                {!lead.lastOutboundAt && (
                  <Field label="Not before">
                    <Input type="datetime-local" input={{ ref: time }} value={form.sendAt} onChange={(_, d) => setForm({ ...form, sendAt: d.value, halfTime: halfTyped(time.current) })} />
                  </Field>
                )}
                <div className={s.row}>
                  <Button appearance="primary" type="submit" disabled={busy || !form.description.trim()}>
                    Save details
                  </Button>
                  <Button onClick={() => setForm(undefined)}>Cancel</Button>
                </div>
              </form>
            ) : (
              <div className={s.row}>
                <Button
                  icon={<Edit20Regular />}
                  onClick={() => {
                    const at = toLocalInput(lead.sendAt);
                    const base = { name: lead.name, company: lead.company, description: lead.description, sendAt: at };
                    setForm({ ...base, base });
                  }}
                >
                  Edit details
                </Button>
                {stopped ? (
                  <Button
                    icon={<Play20Regular />}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const n = await window.growmos.leads.resume([lead.id]);
                        notify(n ? "Resumed" : "They asked for no emails", n ? "success" : "error");
                      })
                    }
                  >
                    Resume
                  </Button>
                ) : (
                  lead.status !== "not_interested" && (
                    <Button
                      icon={<Prohibited20Regular />}
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await window.growmos.leads.stop([lead.id]);
                          notify("Stopped");
                        })
                      }
                    >
                      Stop
                    </Button>
                  )
                )}
              </div>
            )}
          </div>
        )}
        {writing && lead && (
          <WriteEmailWindow
            leads={[lead]}
            toasterId={toasterId}
            onClose={() => setWriting(false)}
            onDone={() => {
              setWriting(false);
              load();
            }}
          />
        )}
      </DrawerBody>
    </>
  );
}
