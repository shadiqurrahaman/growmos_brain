import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  makeStyles,
  Radio,
  RadioGroup,
  Spinner,
  Tag,
  TagGroup,
  tokens,
} from "@fluentui/react-components";
import { Attach20Regular, Clock20Regular, Delete20Regular } from "@fluentui/react-icons";
import type { MailAccount } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { WideWindow } from "../../components/WideWindow";
import { ComposeChat } from "./ComposeChat";
import { openConnect } from "./connect";
import { composing, newCompose, type Compose } from "./store";
import { useOutreachLoad } from "./ui";
import { CHANGED_MS, halfTyped, MOVED_MS, useLock } from "../../components/shared";
import { formatWhen, isFuture } from "../../time";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  mail: { flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" },
  // Scrolls only when the window is too low for the rows and a usable text area.
  page: { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", padding: "0 16px" },
  line: { display: "flex", alignItems: "center", gap: "8px", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, flexShrink: 0 },
  key: { width: "64px", flexShrink: 0, fontSize: "13px", color: tokens.colorNeutralForeground3 },
  field: {
    flex: 1,
    minWidth: 0,
    padding: "9px 0",
    border: "none",
    background: "transparent",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    outline: "none",
    ":focus-visible": { boxShadow: "inset 0 -2px 0 #0f6cbd" },
  },
  body: {
    flex: 1,
    minHeight: "140px",
    resize: "none",
    padding: "12px 0",
    border: "none",
    background: "transparent",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    outline: "none",
    ":focus-visible": { boxShadow: "inset 2px 0 0 #0f6cbd", paddingLeft: "8px" },
  },
  chips: { display: "flex", flexWrap: "wrap", gap: "6px", padding: "6px 0", flexShrink: 0 },
  note: { padding: "0 16px" },
  // Stays at the right, also when the bar wraps.
  last: { marginLeft: "auto" },
  bar: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", padding: "10px 16px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
});

/** A new email, written like in a mail program, with the AI beside it. It makes the lead and its first email. */
export function ComposeDialog({ toasterId, onClose }: { toasterId: string; onClose: () => void }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const stored = composing.useOne("new");
  const [accounts, setAccounts] = useState<MailAccount[] | null>(null);
  const [busy, setBusy] = useState<"" | "send" | "save">("");
  const [error, setError] = useState("");
  // Which button was refused because the address is a lead already: "Write anyway" repeats that one.
  const [repeat, setRepeat] = useState<"send" | "save" | null>(null);
  const [timing, setTiming] = useState(false);
  const sending = useRef(false);

  const [blank] = useState(newCompose);
  const form = stored ?? blank;
  useEffect(() => {
    if (!composing.get().new) composing.set("new", blank);
  }, [blank]);

  useOutreachLoad(
    useCallback(() => {
      window.growmos.mail
        .accounts()
        .then(setAccounts)
        .catch((err: unknown) => setError(errorText(err)));
    }, []),
  );

  // The one picked, else the default. One that needs reconnecting is never swapped for another.
  const account = accounts?.find((a) => a.id === form.accountId) ?? accounts?.find((a) => a.isDefault) ?? accounts?.[0];
  const opened = useLock(accounts ? "ready" : "loading", MOVED_MS, true);
  const moved = useLock(account?.id ?? "", CHANGED_MS);
  const refused = useLock(repeat ?? "", MOVED_MS);
  const locked = opened || moved;

  const set = (patch: Partial<Compose>) => {
    composing.set("new", { ...(composing.get().new ?? form), ...patch });
    setError("");
    setRepeat(null);
  };
  const ready = !!form.to.trim() && !!form.subject.trim() && !!form.body.trim();
  const later = !!form.sendAt && isFuture(form.sendAt);

  async function write(send: boolean, again = false) {
    if (sending.current || locked || !ready || (send && account?.status !== "ok")) return;
    sending.current = true;
    setBusy(send ? "send" : "save");
    setError("");
    setRepeat(null);
    try {
      const notes = form.lines
        .filter((l) => l.from === "you")
        .map((l) => l.note ?? l.text)
        .filter(Boolean)
        .join("\n")
        .slice(0, 4000);
      await window.growmos.outreach.compose({
        to: form.to,
        subject: form.subject,
        body: form.body,
        attachments: form.attachments,
        sendAt: form.sendAt || undefined,
        // The mailbox on screen.
        accountId: account?.id ?? null,
        notes: notes || undefined,
        again,
        send,
      });
      composing.set("new", undefined);
      pingWaiting();
      notify(!send ? "Saved in Approvals" : later ? "Scheduled" : "Sending");
      onClose();
    } catch (err) {
      const message = errorText(err);
      setError(message);
      if (/ is already a lead\.$/.test(message)) setRepeat(send ? "send" : "save");
      setBusy("");
    } finally {
      sending.current = false;
    }
  }

  async function attach() {
    try {
      const names = await window.growmos.outreach.pickAttachments();
      const now = composing.get().new;
      if (names.length && now) set({ attachments: [...new Set([...now.attachments, ...names])] });
    } catch (err) {
      setError(errorText(err));
    }
  }

  const line = (label: string, key: "to" | "subject", max: number, focus = false) => (
    <label className={c.line}>
      <span className={c.key}>{label}</span>
      <input
        className={c.field}
        type="text"
        inputMode={key === "to" ? "email" : undefined}
        autoFocus={focus}
        maxLength={max}
        readOnly={!!busy}
        value={form[key]}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );

  return (
    <WideWindow
      title="New email"
      closeDisabled={!!busy}
      onClose={onClose}
      after={timing && <WhenDialog at={form.sendAt} onClose={() => setTiming(false)} onSet={(sendAt) => set({ sendAt })} />}
    >
          <div className={c.mail}>
            <div className={c.page}>
              <label className={c.line}>
                <span className={c.key}>From</span>
                {accounts && accounts.length > 1 ? (
                  <select className={c.field} disabled={!!busy} value={account?.id} onChange={(e) => set({ accountId: e.target.value })}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.status === "ok" ? a.email : `Needs reconnect: ${a.email}`}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className={c.field}>{account?.email ?? (accounts ? "No mailbox" : "")}</span>
                )}
              </label>
              {line("To", "to", 320, true)}
              {line("Subject", "subject", 300)}
              <textarea
                className={c.body}
                aria-label="Email text"
                maxLength={20000}
                readOnly={!!busy}
                value={form.body}
                onChange={(e) => set({ body: e.target.value })}
              />
              {form.attachments.length > 0 && (
                <TagGroup aria-label="Attached files" className={c.chips} onDismiss={(_, d) => set({ attachments: form.attachments.filter((n) => n !== d.value) })}>
                  {form.attachments.map((name) => (
                    <Tag key={name} value={name} dismissible dismissIcon={{ "aria-label": `Remove ${name}` }} disabled={!!busy}>
                      {name}
                    </Tag>
                  ))}
                </TagGroup>
              )}
            </div>
            {error && (
              <div className={`${s.row} ${c.note}`} role="alert">
                <span className={s.error}>{error}</span>
                {repeat && (
                  <Button size="small" disabled={refused || !!busy} onClick={() => void write(repeat === "send", true)}>
                    Write anyway
                  </Button>
                )}
              </div>
            )}
            <div className={c.bar}>
              <Button
                appearance="primary"
                icon={busy === "send" ? <Spinner size="tiny" /> : undefined}
                disabled={!ready || !!busy || locked || account?.status !== "ok"}
                onClick={() => void write(true)}
              >
                {form.sendAt ? `Send at ${formatWhen(form.sendAt)}` : "Send"}
              </Button>
              <Button aria-label="Send time" title="Send time" icon={<Clock20Regular />} disabled={!!busy} onClick={() => setTiming(true)} />
              <Button appearance="subtle" icon={<Attach20Regular />} disabled={!!busy} onClick={() => void attach()}>
                Attach
              </Button>
              <Button icon={busy === "save" ? <Spinner size="tiny" /> : undefined} disabled={!ready || !!busy || locked} onClick={() => void write(false)}>
                Save draft
              </Button>
              {accounts && account?.status !== "ok" && (
                <Button onClick={() => openConnect(account)}>{account ? "Reconnect" : "Connect mailbox"}</Button>
              )}
              <Button
                appearance="subtle"
                aria-label="Discard"
                className={c.last}
                title="Discard"
                icon={<Delete20Regular />}
                disabled={!!busy}
                onClick={() => {
                  composing.set("new", undefined);
                  onClose();
                }}
              />
            </div>
          </div>
          <ComposeChat form={form} accountId={account?.id ?? null} disabled={!!busy} />
    </WideWindow>
  );
}

/** Now, or a date and time, for an email that is not saved yet. */
function WhenDialog({ at: current, onClose, onSet }: { at: string; onClose: () => void; onSet: (at: string) => void }) {
  const s = useCardStyles();
  const [mode, setMode] = useState(current ? "at" : "now");
  const [at, setAt] = useState(current);
  const [error, setError] = useState("");
  const time = useRef<HTMLInputElement | null>(null);

  const save = () => {
    if (mode === "now") onSet("");
    else if (halfTyped(time.current) || !at) return setError("Finish the time, or clear it.");
    else if (!isFuture(at)) return setError("Choose a later time.");
    else onSet(at);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: "400px" }} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>Send time</DialogTitle>
          <DialogContent className={s.col}>
            <RadioGroup aria-label="When" value={mode} onChange={(_, d) => setMode(d.value)}>
              <Radio value="now" label="Now" />
              <Radio value="at" label="Later" />
            </RadioGroup>
            {mode === "at" && (
              <Input
                type="datetime-local"
                aria-label="Date and time"
                input={{ ref: time }}
                value={at}
                onChange={(_, d) => {
                  setAt(d.value);
                  setError("");
                }}
              />
            )}
            {error && (
              <span className={s.error} role="alert">
                {error}
              </span>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" onClick={save}>
              Set time
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
