import {
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  makeStyles,
  Select,
  Spinner,
  Tag,
  Textarea,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  Attach16Regular,
  CalendarClock20Regular,
  Checkmark20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Database16Regular,
  Delete20Regular,
  Edit20Regular,
  Sparkle20Regular,
} from "@fluentui/react-icons";
import type { EmailDraft, MailAccount } from "@growmos/shared";
import { memo, useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { AttachmentPicker } from "./Attachments";
import { openConnect } from "./connect";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { SendTimeDialog } from "./SendTimeDialog";
import { drafts, isDirty, ownVersions, seenVersions, setDraftUi, startEdit, versionOf, type DraftUi, type Edit } from "./store";
import { KIND_LABEL } from "./ui";
import { CHANGED_MS, MOVED_MS, nextFocus, useLock } from "../../components/shared";
import { formatWhen, isFuture } from "../../time";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  who: { fontWeight: 600, overflowWrap: "anywhere" },
  meta: { display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", columnGap: "12px", rowGap: "2px", fontSize: "13px" },
  key: { color: tokens.colorNeutralForeground3 },
  val: { overflowWrap: "anywhere" },
  subject: { fontWeight: 600 },
  toggle: { alignSelf: "flex-start" },
  wide: { width: "100%" },
  two: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px" },
  flagged: { borderLeft: "3px solid #bc4b09" },
});

const NO_UI: DraftUi = {};

/** The chosen mailbox when it only needs signing in again. */
const reconnectFor = (draft: EmailDraft, accounts: MailAccount[]) =>
  !draft.accountId && ["pending", "approved", "failed"].includes(draft.status)
    ? accounts.find((a) => a.id === draft.chosenAccountId && a.status !== "ok")
    : undefined;

export type EmailCardProps = {
  draft: EmailDraft;
  accounts: MailAccount[];
  toasterId: string;
  /** Which emails are above this one: when that changes, the card moved under the pointer. */
  slot?: string;
  /** No longer in the list while the owner was editing it. */
  gone?: boolean;
  /** Set when the email can be ticked (Approvals). */
  onSelect?: (draft: EmailDraft, on: boolean) => void;
  checked?: boolean;
  canSelect?: boolean;
};

/** Only draws again when its own email or its own typing changes. */
export const EmailCard = memo(function EmailCard({ draft, accounts, toasterId, slot = "", gone, onSelect, checked, canSelect }: EmailCardProps) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const ui = drafts.useOne(draft.id) ?? NO_UI;
  const card = useRef<HTMLElement>(null);
  const { edit, busy } = ui;
  const version = versionOf(draft);

  // "Changed": another revision or mailbox than the one that was last on screen.
  const [first] = useState(() => (seenVersions.get(draft.id) ?? version) !== version);
  const justChanged = useLock(version, CHANGED_MS, first);
  // Also right after appearing: it may have come up under a pointer that was about to click.
  const moved = useLock(slot, MOVED_MS, true);
  const [changedChip, setChangedChip] = useState(first);
  const [shown, setShown] = useState(version);
  if (shown !== version) {
    setShown(version);
    setChangedChip(true);
  }
  useEffect(() => void seenVersions.set(draft.id, version), [draft.id, version]);
  const locked = justChanged || moved;
  const changed = changedChip && !ownVersions.has(`${draft.id}|${version}`);

  const queued = draft.status === "approved" || draft.status === "sending";
  const [expanded, setExpanded] = useState(false);
  const [theirs, setTheirs] = useState(false);
  const [newer, setNewer] = useState(false);
  const [timing, setTiming] = useState<number | null>(null);
  const [resend, setResend] = useState<number | null>(null);

  const account = accounts.find((a) => a.id === draft.accountId);
  const reconnect = reconnectFor(draft, accounts);
  const from = (a: MailAccount | undefined, email: string | null) =>
    a ? (a.senderName ? `${a.senderName} <${a.email}>` : a.email) : (email ?? "");
  const dirty = edit ? isDirty(edit) : false;
  const stale = !!edit && versionOf(edit.draft) !== version;
  const editable = !gone && (draft.status === "pending" || draft.status === "approved" || draft.status === "failed");

  // Nothing typed yet: the form simply follows the email.
  useEffect(() => {
    if (edit && !dirty && (stale || !editable)) setDraftUi(draft.id, { edit: gone || !editable ? undefined : startEdit(draft) });
  }, [edit, dirty, stale, editable, gone, draft]);

  /** One engine call at a time per email; a refusal stays on the card. */
  async function run(kind: "approve" | "save" | "rewrite" | "other", fn: () => Promise<void>, moveOn = false) {
    if (busy) return;
    const focusNext = moveOn ? nextFocus(card.current) : null;
    setDraftUi(draft.id, { busy: kind, error: undefined });
    try {
      await fn();
      setChangedChip(false);
      if (focusNext) setTimeout(focusNext, 0);
    } catch (err) {
      setDraftUi(draft.id, { error: errorText(err) });
    } finally {
      setDraftUi(draft.id, { busy: undefined });
      pingWaiting();
    }
  }

  const approve = () =>
    run("approve", async () => {
      // Exactly the revision and the mailbox on screen.
      const [result] = await window.growmos.outreach.approve([{ id: draft.id, revision: draft.revision, accountId: draft.accountId }]);
      if (!result.ok) throw new Error(result.error ?? "Something went wrong. Please try again.");
      notify("Approved");
    }, true);

  const save = (e: Edit, andApprove: boolean) =>
    run("save", async () => {
      const changes = {
        id: draft.id,
        revision: e.draft.revision,
        subject: e.subject,
        body: e.body,
        toName: e.toName,
        attachments: e.attachments,
        // Only a mailbox the owner picked: otherwise it stays as it was.
        accountId: e.accountId !== e.draft.accountId && e.accountId ? e.accountId : undefined,
      };
      const saved = andApprove
        ? await window.growmos.outreach.saveAndApprove({ ...changes, seenAccountId: e.draft.accountId })
        : await window.growmos.outreach.updateDraft(changes);
      ownVersions.add(`${saved.id}|${versionOf(saved)}`);
      setDraftUi(draft.id, { edit: undefined });
      notify(andApprove ? "Approved" : "Saved");
    });

  const rewrite = () => {
    const instruction = ui.rewrite?.trim();
    if (!instruction || edit) return;
    void run("rewrite", async () => {
      await window.growmos.outreach.rewrite(draft.id, draft.revision, instruction);
      setDraftUi(draft.id, { rewrite: undefined, rewriteOpen: false });
    });
  };

  const sendLabel = draft.status === "sending" ? "Sending" : isFuture(draft.sendAt) ? formatWhen(draft.sendAt) : draft.status === "approved" ? "In queue" : "Now";
  const open = !queued || expanded;
  const name = draft.leadName || draft.to;

  return (
    <section
      ref={card}
      data-email-card
      tabIndex={-1}
      className={`${s.card} ${changed ? c.flagged : ""}`}
      aria-label={`Email to ${draft.to}`}
      onClickCapture={ignoreRepeatClick}
    >
      <div className={s.row}>
        {onSelect && (
          <Checkbox
            aria-label={`Select email to ${draft.to}`}
            checked={checked}
            disabled={!canSelect}
            onChange={(_, d) => onSelect(draft, d.checked === true)}
          />
        )}
        <span className={c.who}>{name}</span>
        <Badge appearance="outline" color="informative" shape="rounded">
          {KIND_LABEL[draft.kind]}
        </Badge>
        {draft.toOwner && (
          <Badge appearance="outline" color="informative" shape="rounded">
            Your copy
          </Badge>
        )}
        {draft.status === "approved" && (
          <Badge appearance="tint" color="success" shape="rounded">
            Approved
          </Badge>
        )}
        {draft.status === "failed" && (
          <Badge appearance="tint" color="danger" shape="rounded">
            Failed
          </Badge>
        )}
        {draft.status === "unknown" && (
          <Badge appearance="tint" color="warning" shape="rounded">
            May have been sent
          </Badge>
        )}
        {changed && (
          <Badge appearance="filled" color="warning" shape="rounded">
            Changed
          </Badge>
        )}
        <span className={s.grow} />
        <span className={s.muted} aria-label="Send time">
          {(draft.status === "pending" || queued) && sendLabel}
        </span>
      </div>

      {!edit && (
        <>
          <div className={c.meta}>
            <span className={c.key}>To</span>
            <span className={c.val}>{draft.toName ? `${draft.toName} <${draft.to}>` : draft.to}</span>
            <span className={c.key}>From</span>
            <span className={c.val}>
              {draft.accountId || draft.accountEmail ? (
                from(account, draft.accountEmail)
              ) : (
                <span className={s.warn}>{reconnect ? `Needs reconnect: ${reconnect.email}` : "No mailbox"}</span>
              )}
            </span>
            <span className={c.key}>Subject</span>
            <span className={`${c.val} ${c.subject}`}>{draft.subject}</span>
          </div>
          {open && (
            <div className={s.mail} tabIndex={0} role="group" aria-label="Email text">
              {draft.body}
            </div>
          )}
          {open && draft.attachments.length > 0 && (
            <div className={s.row}>
              {draft.attachments.map((a) => (
                <Tag key={a} size="small" icon={<Attach16Regular />}>
                  {a}
                </Tag>
              ))}
            </div>
          )}
          {!open && draft.attachments.length > 0 && <span className={s.muted}>{`${draft.attachments.length} attached`}</span>}
        </>
      )}

      {open && draft.incoming && (
        <>
          <Button
            className={c.toggle}
            appearance="subtle"
            size="small"
            aria-expanded={theirs}
            icon={theirs ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
            onClick={() => setTheirs(!theirs)}
          >
            Their message
          </Button>
          {theirs && (
            <div className={s.mail} tabIndex={0} role="group" aria-label="Their message">
              {draft.incoming.body || "Read it in your mailbox."}
            </div>
          )}
        </>
      )}

      {open && !edit && draft.sources.length > 0 && (
        <div className={s.row}>
          <span className={s.label}>Used</span>
          {draft.sources.map((t) => (
            <Tag key={t} size="small" icon={<Database16Regular />}>
              {t}
            </Tag>
          ))}
        </div>
      )}
      {draft.warning && <span className={s.warn}>{draft.warning}</span>}
      {draft.error && <span className={draft.status === "pending" ? s.warn : s.error}>{draft.error}</span>}

      {edit && (
        <div className={s.col}>
          {(stale || !editable) && dirty && busy !== "save" && (
            <div className={s.col} role="alert">
              <div className={s.row}>
                <span className={s.error}>
                  {editable ? "This email changed while you were editing." : "This email can't be changed any more."}
                </span>
                {editable && (
                  <>
                    <Button size="small" aria-expanded={newer} onClick={() => setNewer(!newer)}>
                      Show new
                    </Button>
                    <Button size="small" onClick={() => setDraftUi(draft.id, { edit: startEdit(draft), error: undefined })}>
                      Use new
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        // The typed text stays; it now goes on top of the new version.
                        setDraftUi(draft.id, {
                          edit: { ...edit, draft, accountId: edit.accountId !== edit.draft.accountId ? edit.accountId : draft.accountId },
                          error: undefined,
                        })
                      }
                    >
                      Keep mine
                    </Button>
                  </>
                )}
              </div>
              {newer && editable && (
                <div className={s.mail} tabIndex={0} role="group" aria-label="New version">
                  {`${draft.subject}\n\n${draft.body}`}
                </div>
              )}
            </div>
          )}
          <span className={s.muted}>{`To ${draft.to}`}</span>
          <div className={c.two}>
            <Field label="Name">
              <Input value={edit.toName} maxLength={200} onChange={(_, d) => setDraftUi(draft.id, { edit: { ...edit, toName: d.value } })} />
            </Field>
            <Field label="From">
              <Select value={edit.accountId ?? ""} onChange={(_, d) => setDraftUi(draft.id, { edit: { ...edit, accountId: d.value || null } })}>
                {!edit.accountId && <option value="">{reconnect ? "Needs reconnect" : "No mailbox"}</option>}
                {accounts
                  .filter((a) => a.status === "ok" || a.id === edit.accountId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {from(a, a.email)}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>
          <Field label="Subject">
            <Input value={edit.subject} maxLength={300} onChange={(_, d) => setDraftUi(draft.id, { edit: { ...edit, subject: d.value } })} />
          </Field>
          <Field label="Text">
            <Textarea
              className={c.wide}
              textarea={{ rows: 9 }}
              resize="vertical"
              maxLength={20000}
              value={edit.body}
              onChange={(_, d) => setDraftUi(draft.id, { edit: { ...edit, body: d.value } })}
            />
          </Field>
          <AttachmentPicker
            value={edit.attachments}
            onChange={(attachments) => setDraftUi(draft.id, { edit: { ...edit, attachments } })}
            onError={(message) => setDraftUi(draft.id, { error: message })}
          />
        </div>
      )}

      {ui.error && (
        <span className={s.error} role="alert">
          {ui.error}
        </span>
      )}

      {busy === "rewrite" ? (
        <div className={s.row} role="status">
          <Spinner size="tiny" />
          <span>Rewriting...</span>
        </div>
      ) : edit ? (
        <div className={s.row}>
          <Button
            appearance="primary"
            icon={busy === "save" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
            disabled={!editable || stale || locked || !!busy || !edit.accountId || !edit.subject.trim() || !edit.body.trim()}
            onClick={() => void save(edit, true)}
          >
            Save and approve
          </Button>
          <Button disabled={!editable || stale || locked || !!busy || !edit.subject.trim() || !edit.body.trim()} onClick={() => void save(edit, false)}>
            Save
          </Button>
          <Button appearance="subtle" disabled={!!busy} onClick={() => setDraftUi(draft.id, { edit: undefined, error: undefined })}>
            {dirty ? "Discard" : "Cancel"}
          </Button>
          <span className={s.grow} />
          <Tooltip content={dirty ? "Save first" : "Rewrite with AI"} relationship="description">
            <Button
              appearance="subtle"
              icon={<Sparkle20Regular />}
              disabledFocusable={dirty || !!busy || !editable}
              onClick={() => !dirty && editable && setDraftUi(draft.id, { edit: undefined, rewriteOpen: true })}
            >
              Rewrite
            </Button>
          </Tooltip>
        </div>
      ) : (
        <>
          {ui.rewriteOpen && editable && (
            <div className={s.row}>
              <Input
                className={s.grow}
                autoFocus
                aria-label="What to change"
                placeholder="Make it shorter"
                maxLength={2000}
                value={ui.rewrite ?? ""}
                onChange={(_, d) => setDraftUi(draft.id, { rewrite: d.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") rewrite();
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setDraftUi(draft.id, { rewriteOpen: false });
                  }
                }}
              />
              <Button appearance="primary" disabled={!ui.rewrite?.trim() || locked || !!busy} onClick={rewrite}>
                Rewrite now
              </Button>
            </div>
          )}
          <div className={s.row}>
            {(reconnect || (draft.status === "pending" && !draft.accountId)) && (
              <Button appearance="primary" onClick={() => openConnect(reconnect)}>
                {reconnect ? "Reconnect" : "Connect"}
              </Button>
            )}
            {draft.status === "pending" && (
              <Button
                appearance="primary"
                icon={busy === "approve" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
                disabled={locked || !!busy || !draft.accountId}
                onClick={() => void approve()}
              >
                Approve
              </Button>
            )}
            {draft.status === "failed" && (
              <Button
                appearance="primary"
                disabled={locked || !!busy || !draft.accountId}
                onClick={() =>
                  void run("approve", async () => {
                    await window.growmos.outreach.retry(draft.id, draft.revision, draft.accountId);
                    notify("Trying again");
                  }, true)
                }
              >
                Retry
              </Button>
            )}
            {draft.status === "unknown" && (
              <>
                <Button
                  appearance="primary"
                  icon={busy === "other" ? <Spinner size="tiny" /> : undefined}
                  disabled={locked || !!busy}
                  onClick={() =>
                    void run("other", async () => {
                      const after = await window.growmos.outreach.checkUnknown(draft.id);
                      const found = after.status === "sent";
                      notify(found ? "Found: it was sent" : "Not found in the mailbox", found ? "success" : "warning");
                    })
                  }
                >
                  Check mailbox
                </Button>
                <Button
                  disabled={locked || !!busy}
                  onClick={() =>
                    void run("other", async () => {
                      await window.growmos.outreach.settleUnknown(draft.id, "sent", draft.revision);
                      notify("Marked as sent");
                    }, true)
                  }
                >
                  It was sent
                </Button>
                <Button disabled={locked || !!busy} onClick={() => setResend(draft.revision)}>
                  Send again
                </Button>
              </>
            )}
            {queued && (
              <Button appearance="subtle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {expanded ? "Hide" : "Show"}
              </Button>
            )}
            {editable && (
              <>
                <Button
                  icon={<Edit20Regular />}
                  disabled={!!busy}
                  onClick={() => setDraftUi(draft.id, { edit: startEdit(draft), rewriteOpen: false, error: undefined })}
                >
                  Edit
                </Button>
                {draft.status !== "approved" && (
                  <Button
                    icon={<Sparkle20Regular />}
                    disabled={!!busy}
                    aria-expanded={!!ui.rewriteOpen}
                    onClick={() => setDraftUi(draft.id, { rewriteOpen: !ui.rewriteOpen })}
                  >
                    Rewrite
                  </Button>
                )}
                {draft.status !== "failed" && (
                  <Button icon={<CalendarClock20Regular />} disabled={!!busy} onClick={() => setTiming(draft.revision)}>
                    Send time
                  </Button>
                )}
                <span className={s.grow} />
                <Button
                  appearance="subtle"
                  icon={<Delete20Regular />}
                  disabled={locked || !!busy}
                  onClick={() =>
                    void run("other", async () => {
                      await window.growmos.outreach.skip(draft.id, draft.revision);
                      notify("Skipped");
                    }, true)
                  }
                >
                  Skip
                </Button>
              </>
            )}
          </div>
        </>
      )}
      {gone && edit && <span className={s.muted}>Copy your text before discarding.</span>}

      {timing !== null && (
        <SendTimeDialog
          items={[{ id: draft.id, revision: timing }]}
          current={draft.sendAt}
          onClose={() => setTiming(null)}
          onResults={([r]) => r?.ok && notify("Time set")}
        />
      )}
      {resend !== null && (
        <ConfirmDialog
          title="Send again?"
          text="It may arrive twice."
          action="Send again"
          onCancel={() => setResend(null)}
          onConfirm={() => {
            const revision = resend;
            setResend(null);
            void run("other", async () => {
              const after = await window.growmos.outreach.settleUnknown(draft.id, "send_again", revision);
              notify(after.status === "sent" ? "Found: it was sent" : "Sending again");
            });
          }}
        />
      )}
    </section>
  );
});
