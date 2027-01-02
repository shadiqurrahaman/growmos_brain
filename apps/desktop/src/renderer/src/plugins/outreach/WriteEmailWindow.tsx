import { Badge, Button, makeStyles, mergeClasses, Spinner, tokens } from "@fluentui/react-components";
import { Add20Regular, ChevronLeft20Regular, ChevronRight20Regular, DocumentText20Regular, Sparkle20Regular } from "@fluentui/react-icons";
import { templateGaps, type EmailTemplate, type Lead, type MailAccount } from "@growmos/shared";
import { useCallback, useState, type ReactElement } from "react";
import { useCardStyles } from "../../components/cardStyles";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText, useNotify } from "../../components/notify";
import { WideWindow } from "../../components/WideWindow";
import { TemplateDialog } from "./TemplateDialog";
import { TemplateForm, TemplatePreview, type TemplateWords } from "./templateText";
import { useOutreachLoad } from "./ui";

const useStyles = makeStyles({
  main: { flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" },
  tiles: { display: "flex", flexWrap: "wrap", gap: "8px", padding: "14px 16px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, maxHeight: "132px", overflowY: "auto", flexShrink: 0 },
  tile: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "10px 14px",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusLarge,
    cursor: "pointer",
    ":hover": { background: "#f5faff" },
  },
  on: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, boxShadow: "inset 0 0 0 1px #0f6cbd", ":hover": { background: "#ebf3fc" } },
  dot: { width: "8px", height: "8px", borderRadius: "50%", background: "#d47500" },
  work: { flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: "16px", padding: "14px 16px", overflowY: "auto" },
  side: { display: "flex", flexDirection: "column", gap: "8px", minHeight: 0, minWidth: 0 },
  paper: { flex: 1 },
  who: { flex: 1, minWidth: 0, textAlign: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  people: { display: "flex", flexWrap: "wrap", alignContent: "flex-start", gap: "8px", flex: 1, overflowY: "auto", padding: "14px 16px" },
  person: { padding: "4px 12px", borderRadius: "999px", background: "#f3f2f1", overflowWrap: "anywhere" },
  bar: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", padding: "10px 16px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
});

/** Whether a first email can be written for this lead now. The engine decides again. */
export const canWriteFirst = (l: Lead): boolean =>
  !l.lastOutboundAt &&
  !l.openDraft &&
  !l.blocked &&
  l.emailVerified !== false &&
  l.status !== "stopped" &&
  l.status !== "not_interested" &&
  l.writing !== "writing" &&
  l.writing !== "waiting";

const who = (l: Lead) => [l.name || l.email, l.company].filter(Boolean).join(", ");

/** First emails for the picked leads: all written by the AI, or from one template. They wait in Approvals. */
export function WriteEmailWindow({ leads, toasterId, onClose, onDone }: { leads: Lead[]; toasterId: string; onClose: () => void; onDone: () => void }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  // The ones it was opened for: the list behind it may change.
  const [list] = useState(() => leads.filter(canWriteFirst));
  const leftOut = leads.length - list.length;
  const [templates, setTemplates] = useState<EmailTemplate[] | null>(null);
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  /** Typed here, for this time only unless saved; by template. */
  const [typed, setTyped] = useState<Record<string, TemplateWords>>({});
  const [at, setAt] = useState(0);
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState<"" | "write" | "save">("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    Promise.all([window.growmos.outreach.templates(), window.growmos.mail.accounts()])
      .then(([t, a]) => {
        setTemplates(t);
        setAccounts(a);
      })
      .catch((err: unknown) => setError(errorText(err)));
  }, []);
  useOutreachLoad(load);

  const template = templates?.find((t) => t.id === chosen);
  const words: TemplateWords | undefined = template && (typed[template.id] ?? { subject: template.subject, body: template.body });
  const changed = !!template && !!words && (words.subject !== template.subject || words.body !== template.body);
  const gaps = words ? templateGaps(words.subject, words.body) : [];
  const n = list.length;
  const lead = list[Math.min(at, n - 1)];
  const account = accounts.find((a) => a.id === lead?.accountId) ?? accounts.find((a) => a.isDefault);
  const ready = n > 0 && (!template || (!!words!.subject.trim() && !!words!.body.trim() && !gaps.length));
  const unsaved = (templates ?? []).some((t) => typed[t.id] && (typed[t.id].subject !== t.subject || typed[t.id].body !== t.body));
  const close = () => (unsaved ? setLeaving(true) : onClose());

  async function write() {
    if (!ready || busy) return;
    setBusy("write");
    setError("");
    try {
      const done = await window.growmos.outreach.writeFirst(
        list.map((l) => l.id),
        template && words ? { name: template.name, ...words } : undefined,
      );
      const rest = leads.length - done;
      notify(done ? (rest ? `Writing ${done}, ${rest} left out` : `Writing ${done}`) : "Nothing to write", done && !rest ? "success" : "warning");
      onDone();
    } catch (err) {
      setError(errorText(err));
      setBusy("");
    }
  }

  async function save() {
    if (!template || !words || busy) return;
    setBusy("save");
    setError("");
    try {
      const saved = await window.growmos.outreach.saveTemplate({ id: template.id, name: template.name, ...words });
      setTemplates((all) => all?.map((t) => (t.id === saved.id ? saved : t)) ?? null);
      setTyped(({ [saved.id]: _, ...rest }) => rest);
      notify("Saved");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  const tile = (id: string | null, label: string, icon: ReactElement, open = false) => (
    <button
      key={id ?? "ai"}
      type="button"
      className={mergeClasses(c.tile, chosen === id && c.on)}
      aria-pressed={chosen === id}
      disabled={!!busy}
      onClick={() => {
        setChosen(id);
        setError("");
      }}
    >
      {icon}
      {label}
      {open && <span className={c.dot} role="img" aria-label="Fill in" title="Fill in" />}
    </button>
  );

  return (
    <WideWindow
      title={n === 1 ? `Write email to ${list[0].name || list[0].email}` : `Write email to ${n} leads`}
      closeDisabled={!!busy}
      onClose={close}
      after={
        <>
          {adding && (
            <TemplateDialog
              start={{ name: "", subject: "", body: "" }}
              onClose={() => setAdding(false)}
              onSaved={(t) => {
                setAdding(false);
                setTemplates((all) => [...(all ?? []).filter((x) => x.id !== t.id), t]);
                setChosen(t.id);
              }}
            />
          )}
          {leaving && <ConfirmDialog title="Discard changes?" action="Discard" onCancel={() => setLeaving(false)} onConfirm={onClose} />}
        </>
      }
    >
      <div className={c.main}>
        <div className={c.tiles} role="group" aria-label="Template">
          {tile(null, "AI writes all", <Sparkle20Regular />)}
          {templates?.map((t) => tile(t.id, t.name, <DocumentText20Regular />, templateGaps(typed[t.id]?.subject ?? t.subject, typed[t.id]?.body ?? t.body).length > 0))}
          {!templates && !error && <Spinner size="tiny" />}
          <Button appearance="subtle" icon={<Add20Regular />} disabled={!!busy} onClick={() => setAdding(true)}>
            New
          </Button>
        </div>

        {template && words ? (
          <div className={c.work}>
            <div className={c.side}>
              <TemplateForm
                key={template.id}
                words={words}
                disabled={!!busy}
                onChange={(w) => {
                  setTyped((all) => ({ ...all, [template.id]: w }));
                  setError("");
                }}
              />
            </div>
            {lead && (
              <div className={c.side}>
                <div className={s.row} style={{ flexWrap: "nowrap" }}>
                  {n > 1 && <Button size="small" appearance="subtle" aria-label="Previous lead" icon={<ChevronLeft20Regular />} disabled={at === 0} onClick={() => setAt(at - 1)} />}
                  <strong className={c.who} title={who(lead)} aria-live="polite">
                    {who(lead)}
                  </strong>
                  {n > 1 && (
                    <>
                      <span className={s.muted}>{`${at + 1} of ${n}`}</span>
                      <Button size="small" appearance="subtle" aria-label="Next lead" icon={<ChevronRight20Regular />} disabled={at >= n - 1} onClick={() => setAt(at + 1)} />
                    </>
                  )}
                </div>
                <TemplatePreview className={c.paper} words={words} values={{ name: lead.name, company: lead.company, myName: account?.senderName ?? "" }} />
              </div>
            )}
          </div>
        ) : (
          <div className={c.people} role="list" aria-label="Leads">
            {list.map((l) => (
              <span key={l.id} role="listitem" className={c.person}>
                {who(l)}
              </span>
            ))}
          </div>
        )}

        <div className={c.bar}>
          {leftOut > 0 && (
            <Badge appearance="tint" color="warning" shape="rounded">
              {`${leftOut} left out`}
            </Badge>
          )}
          {error && (
            <span className={s.error} role="alert">
              {error}
            </span>
          )}
          <span className={s.grow} />
          {changed && (
            <Button appearance="subtle" disabled={!!busy} icon={busy === "save" ? <Spinner size="tiny" /> : undefined} onClick={() => void save()}>
              Save template
            </Button>
          )}
          <Button disabled={!!busy} onClick={close}>
            Cancel
          </Button>
          <Button appearance="primary" disabled={!ready || !!busy} icon={busy === "write" ? <Spinner size="tiny" /> : <Sparkle20Regular />} onClick={() => void write()}>
            {n === 1 ? "Write email" : `Write ${n} emails`}
          </Button>
        </div>
      </div>
    </WideWindow>
  );
}
