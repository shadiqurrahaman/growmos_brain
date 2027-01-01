import { Badge, Button, Checkbox, Input, Link, makeStyles, Spinner, Textarea, tokens } from "@fluentui/react-components";
import { Add20Regular, ChevronDown20Regular, ChevronRight20Regular, Dismiss16Regular, Document20Regular } from "@fluentui/react-icons";
import { toTableName, type ComposeMessage, type KbFileRead, type KbHelp, type KbProposal, type KbTable } from "@growmos/shared";
import { memo, useEffect, useRef, useState } from "react";
import { ChatSide } from "./ChatSide";
import { errorText, useNotify } from "./notify";
import { WideWindow } from "./WideWindow";
import { keyed } from "./keyed";
import { CHANGED_MS, MOVED_MS, openWeb, useLock } from "./shared";
import { useCardStyles } from "./cardStyles";
import { readDocuments, UploadFiles, useFileDrop } from "./upload";

type Item = KbProposal & { on: boolean };
type Line = ComposeMessage & { problems?: KbHelp["links"] };
/** The window's content, kept until Add or Discard. `session` tells a late answer it is too old. */
type Form = {
  session: number;
  name: string;
  items: Item[];
  lines: Line[];
  ask: string;
  working: string;
  chatError: string;
  /** Counts the lists that arrived from the AI or from documents: Add is off for a moment after each. */
  answers: number;
  /** The uploaded documents, with what went wrong with each. */
  files: { id: string; name: string; problem: string | null }[];
  /** Documents the owner opened or closed; the others are closed when they have many parts. */
  opened: Record<string, boolean>;
  /** How many uploads are being read. */
  reading: number;
  readError: string;
};

/** A document with more parts than this starts closed. */
const OPEN_UP_TO = 5;
/** What one Add takes. */
const MAX_ADD = 300;

const forms = keyed<Form>();
let sessions = 0;
let added = 0;
const blank = (): Form => ({ session: ++sessions, name: "", items: [], lines: [], ask: "", working: "", chatError: "", answers: 0, files: [], opened: {}, reading: 0, readError: "" });

const CHIPS = [
  { label: "Paste a website link", text: "https://" },
  { label: "Describe my service", text: "My service: " },
  { label: "Make it shorter", text: "Make it shorter" },
];
const LINK = /https?:\/\/\S|www\.\S|\b[a-z0-9-]{2,}\.(com|net|org|io|co|de|uk|bd|in|ai|app|dev|info|biz|shop)\b/i;

const plain = ({ on: _, ...p }: Item): KbProposal => p;
const filled = (x: Item) => !!x.title.trim() && !!x.content.trim();
const empty = (x: Item) => !x.title.trim() && !x.content.trim();

/** The AI's new list, without losing what the owner did while it was working. */
function merge(sent: KbProposal[], now: Item[], next: KbProposal[]): Item[] {
  const before = new Map(sent.map((p) => [p.key, p]));
  const mine = new Map(now.map((x) => [x.key, x]));
  const out = next.map((p): Item => {
    const old = mine.get(p.key);
    const was = before.get(p.key);
    // Edited while the answer was on its way: the owner's words stay.
    if (old && was && (old.title !== was.title || old.content !== was.content)) return old;
    const same = old && old.title === p.title && old.content === p.content;
    return { ...p, on: same ? old.on : !p.unproven.length };
  });
  // Typed by hand and not sent, or added meanwhile.
  const kept = now.filter((x) => !before.has(x.key) && !out.some((p) => p.key === x.key));
  return [...out, ...kept];
}

async function ask(id: string, tableId: string | undefined) {
  const form = forms.get()[id];
  const text = form?.ask.trim();
  if (!form || !text || form.working) return;
  const { session } = form;
  const lines: Line[] = [...form.lines, { from: "you", text }];
  const sent = form.items.filter((x) => !empty(x)).map(plain);
  const current = () => {
    const now = forms.get()[id];
    return now?.session === session ? now : null;
  };
  forms.set(id, { ...form, lines, ask: "", working: LINK.test(text) ? "Reading..." : "Writing...", chatError: "" });
  try {
    const answer = await window.growmos.kb.help({
      tableId,
      name: form.name.trim() || undefined,
      messages: lines.map(({ from, text }) => ({ from, text })),
      proposals: sent,
    });
    const now = current();
    if (!now) return;
    forms.set(id, {
      ...now,
      name: now.name.trim() ? now.name : (answer.name ?? ""),
      items: answer.proposals ? merge(sent, now.items, answer.proposals) : now.items,
      lines: [...now.lines, { from: "ai", text: answer.reply, problems: answer.links.filter((l) => l.problem) }],
      working: "",
      answers: now.answers + (answer.proposals ? 1 : 0),
    });
  } catch (err) {
    const now = current();
    // The question goes back into its box, to be sent again.
    if (now) forms.set(id, { ...now, lines: now.lines.slice(0, -1), ask: now.ask || text, working: "", chatError: errorText(err) });
  }
}

/** What was typed in the New entry panel before the files were chosen. */
export type OwnEntry = { title: string; content: string };

const ownItem = ({ title, content }: OwnEntry): Item => ({ key: `own-${Date.now()}-${++added}`, title, content, sourceUrl: null, unproven: [], replaces: null, on: true });

/** Puts read documents (and an entry typed before them) into the window of `tableId` (none = a new base). */
export function putDocuments(tableId: string | undefined, results: KbFileRead[], own?: OwnEntry) {
  const id = tableId ?? "new";
  const now = forms.get()[id] ?? blank();
  const typed = own && (own.title.trim() || own.content.trim()) ? [ownItem(own)] : [];
  forms.set(id, {
    ...now,
    items: [...now.items, ...typed, ...results.flatMap((r) => r.proposals.map((p) => ({ ...p, file: { id: r.id, name: r.name }, on: !p.unproven.length })))],
    files: [...now.files, ...results.map(({ id, name, problem }) => ({ id, name, problem }))],
    answers: now.answers + 1,
  });
}

/** Reads documents into the window; it goes on when the window is closed meanwhile, and is dropped after Discard. */
export async function uploadInto(tableId: string | undefined, files: File[]) {
  const id = tableId ?? "new";
  const before = forms.get()[id] ?? blank();
  const { session } = before;
  forms.set(id, { ...before, reading: before.reading + 1, readError: "" });
  const current = () => {
    const now = forms.get()[id];
    return now?.session === session ? now : null;
  };
  try {
    const results = await readDocuments(files, tableId);
    if (current()) putDocuments(tableId, results);
  } catch (err) {
    const now = current();
    if (now) forms.set(id, { ...now, readError: errorText(err) });
  } finally {
    const now = current();
    if (now) forms.set(id, { ...now, reading: now.reading - 1 });
  }
}

function editItem(id: string, key: string, patch: Partial<Item>) {
  const now = forms.get()[id];
  if (now) forms.set(id, { ...now, items: now.items.map((x) => (x.key === key ? { ...x, ...patch } : x)) });
}

const useStyles = makeStyles({
  over: { boxShadow: "inset 0 0 0 2px #0f6cbd" },
  doc: { border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusXLarge, flexShrink: 0, background: "#faf9f8" },
  docHead: { display: "flex", alignItems: "center", gap: "6px", padding: "4px 8px 4px 4px", flexWrap: "wrap" },
  docName: { fontWeight: 600, overflowWrap: "anywhere", minWidth: 0 },
  docProblem: { flexBasis: "100%", padding: "0 8px 4px 40px" },
  parts: { display: "flex", flexDirection: "column", gap: "8px", padding: "0 8px 8px" },
  adds: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", flexShrink: 0 },
  work: { flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" },
  page: { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "10px", padding: "12px 16px" },
  item: {
    display: "flex",
    gap: "6px",
    alignItems: "flex-start",
    padding: "8px 12px 10px 4px",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    flexShrink: 0,
  },
  check: { border: "1px solid #bc4b09" },
  fields: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "6px" },
  note: { padding: "0 16px" },
  bar: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", padding: "10px 16px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
});

const Part = memo(function Part({ formId, x, busy }: { formId: string; x: Item; busy: boolean }) {
  const s = useCardStyles();
  const c = useStyles();
  const edit = (patch: Partial<Item>) => editItem(formId, x.key, patch);
  const label = x.title.trim() || "entry";
  // Only what is still in the text: the owner may have taken it out.
  const unproven = x.unproven.filter((u) => `${x.title}\n${x.content}`.includes(u));
  return (
    <div className={unproven.length ? `${c.item} ${c.check}` : c.item} role="group" aria-label={label}>
      <Checkbox aria-label={`Add ${label}`} checked={x.on} disabled={busy} onChange={(_, d) => edit({ on: d.checked === true })} />
      <div className={c.fields}>
        <Input aria-label="Title" placeholder="Title" maxLength={200} readOnly={busy} value={x.title} onChange={(_, d) => edit({ title: d.value })} />
        <Textarea
          aria-label="Text"
          placeholder="Text"
          resize="vertical"
          textarea={{ rows: 3 }}
          maxLength={20000}
          readOnly={busy}
          value={x.content}
          onChange={(_, d) => edit({ content: d.value })}
        />
        <div className={s.row}>
          {x.replaces && (
            <Badge appearance="tint" color="brand" shape="rounded">
              {`Updates: ${x.replaces.title}`}
            </Badge>
          )}
          {x.sourceUrl && (
            <Link as="button" type="button" title={x.sourceUrl} onClick={() => openWeb(x.sourceUrl!)}>
              Source
            </Link>
          )}
          {unproven.length > 0 && <span className={s.warn}>{`Check: ${unproven.join(", ")}`}</span>}
        </div>
      </div>
    </div>
  );
});

/**
 * Fills a knowledge base, a new one or an existing `table`, with the main agent's help. Nothing is saved until Add.
 */
export function KnowledgeDialog({
  table,
  toasterId,
  onDone,
  onClose,
}: {
  table?: KbTable;
  toasterId: string;
  /** Something was saved into this knowledge base. */
  onDone: (table: KbTable) => void;
  onClose: () => void;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const id = table?.id ?? "new";
  const stored = forms.useOne(id);
  const [initial] = useState(blank);
  const form = stored ?? initial;
  useEffect(() => {
    if (!forms.get()[id]) forms.set(id, initial);
  }, [id, initial]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);

  const opened = useLock("open", MOVED_MS, true);
  const changed = useLock(String(form.answers), CHANGED_MS);
  const locked = opened || changed;

  const set = (patch: Partial<Form>) => {
    forms.set(id, { ...(forms.get()[id] ?? form), ...patch });
    setError("");
  };
  const ticked = form.items.filter((x) => x.on && !empty(x));
  const unfinished = ticked.some((x) => !filled(x));
  const savedName = toTableName(form.name);
  const named = !!table || !!savedName;
  const tooMany = ticked.length > MAX_ADD;
  const upload = (files: File[]) => void uploadInto(table?.id, files);
  const drop = useFileDrop(upload, busy);

  // The list as drawn: loose entries, and each document with its parts where its first one stands.
  const parts = new Map<string, Item[]>();
  for (const x of form.items) if (x.file) parts.set(x.file.id, [...(parts.get(x.file.id) ?? []), x]);
  const blocks: ({ item: Item } | { doc: Form["files"][number] })[] = [];
  const drawn = new Set<string>();
  for (const x of form.items) {
    if (!x.file) blocks.push({ item: x });
    else if (!drawn.has(x.file.id)) {
      drawn.add(x.file.id);
      blocks.push({ doc: form.files.find((f) => f.id === x.file!.id) ?? { ...x.file, problem: null } });
    }
  }
  // Documents that gave nothing.
  for (const f of form.files) if (!parts.has(f.id)) blocks.push({ doc: f });

  const setFile = (fileId: string, on: boolean) => set({ items: (forms.get()[id] ?? form).items.map((x) => (x.file?.id === fileId ? { ...x, on } : x)) });

  const documentBlock = (f: Form["files"][number]) => {
    const own = parts.get(f.id) ?? [];
    const open = form.opened[f.id] ?? own.length <= OPEN_UP_TO;
    const on = own.filter((x) => x.on).length;
    return (
      <div key={f.id} className={c.doc} role="group" aria-label={f.name}>
        <div className={c.docHead}>
          {own.length ? (
            <Checkbox aria-label={`Add all of ${f.name}`} checked={on === own.length ? true : on ? "mixed" : false} disabled={busy} onChange={() => setFile(f.id, on !== own.length)} />
          ) : null}
          <Document20Regular />
          <span className={c.docName}>{f.name}</span>
          {own.length > 0 && <span className={s.muted}>{`${own.length} ${own.length === 1 ? "part" : "parts"}`}</span>}
          <span className={s.grow} />
          {own.length > 0 ? (
            <Button
              size="small"
              appearance="subtle"
              icon={open ? <ChevronDown20Regular /> : <ChevronRight20Regular />}
              aria-expanded={open}
              aria-label={`Parts of ${f.name}`}
              onClick={() => set({ opened: { ...form.opened, [f.id]: !open } })}
            />
          ) : (
            <Button
              size="small"
              appearance="subtle"
              icon={<Dismiss16Regular />}
              aria-label={`Dismiss ${f.name}`}
              onClick={() => set({ files: form.files.filter((x) => x.id !== f.id) })}
            />
          )}
          {f.problem && (
            <span className={`${s.warn} ${c.docProblem}`} role="alert">
              {f.problem}
            </span>
          )}
        </div>
        {open && own.length > 0 && (
          <div className={c.parts}>
            {own.map((x) => (
              <Part key={x.key} formId={id} x={x} busy={busy} />
            ))}
          </div>
        )}
      </div>
    );
  };

  async function run(fn: () => Promise<{ table: KbTable; message: string }>) {
    if (saving.current || locked) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const done = await fn();
      forms.set(id, undefined);
      notify(done.message);
      onDone(done.table);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    } finally {
      saving.current = false;
    }
  }

  const add = () =>
    run(async () => {
      const result = await window.growmos.kb.addProposals({ tableId: table?.id, name: table ? undefined : form.name, proposals: ticked.map(plain) });
      return { table: result.table, message: `${result.added} added` };
    });
  const createEmpty = () =>
    run(async () => {
      const made = await window.growmos.kb.createTable({ name: form.name, kind: "shared" });
      return { table: made, message: "Created" };
    });

  const lines = form.lines.map((l) => ({
    from: l.from,
    text: l.text,
    extra: l.problems?.map((p) => (
      <span key={p.url} className={s.warn}>
        {`${p.url}: ${p.problem}`}
      </span>
    )),
  }));

  return (
    <WideWindow title={table ? table.name : "New knowledge base"} closeDisabled={busy} onClose={onClose} drop={drop.handlers}>
      <div className={drop.over ? `${c.work} ${c.over}` : c.work}>
        <div className={c.page}>
          {!table && (
            <>
              <Input
                aria-label="Name"
                placeholder="Name"
                autoFocus
                maxLength={60}
                readOnly={busy}
                value={form.name}
                onChange={(_, d) => set({ name: d.value })}
              />
              {savedName && savedName !== form.name && <span className={s.muted}>{`Saved as ${savedName}`}</span>}
            </>
          )}
          {blocks.map((b) => ("item" in b ? <Part key={b.item.key} formId={id} x={b.item} busy={busy} /> : documentBlock(b.doc)))}
          {form.reading > 0 && <Spinner size="tiny" label="Reading..." />}
          {form.readError && (
            <span className={s.error} role="alert">
              {form.readError}
            </span>
          )}
          <div className={c.adds}>
            <Button
              appearance="subtle"
              icon={<Add20Regular />}
              disabled={busy}
              onClick={() => set({ items: [...(forms.get()[id] ?? form).items, ownItem({ title: "", content: "" })] })}
            >
              Add entry
            </Button>
            <UploadFiles onFiles={upload} disabled={busy} />
          </div>
        </div>
        {(error || unfinished || tooMany) && (
          <div className={c.note} role="alert">
            <span className={s.error}>{error || (tooMany ? `${MAX_ADD} at most at a time.` : "Fill title and text.")}</span>
          </div>
        )}
        <div className={c.bar}>
          <Button
            appearance="primary"
            icon={busy ? <Spinner size="tiny" /> : undefined}
            disabled={busy || locked || form.reading > 0 || !named || !ticked.length || unfinished || tooMany}
            onClick={() => void add()}
          >
            {`Add ${ticked.length}`}
          </Button>
          {!table && form.items.every(empty) && (
            <Button disabled={busy || locked || form.reading > 0 || !named} onClick={() => void createEmpty()}>
              Create empty
            </Button>
          )}
          <span className={s.grow} />
          <Button
            appearance="subtle"
            disabled={busy}
            onClick={() => {
              forms.set(id, undefined);
              onClose();
            }}
          >
            Discard
          </Button>
        </div>
      </div>
      <ChatSide
        title="Main agent"
        hint="Paste a link or describe it."
        chips={CHIPS}
        lines={lines}
        working={form.working}
        error={form.chatError}
        value={form.ask}
        onChange={(value) => set({ ask: value })}
        onSend={() => void ask(id, table?.id)}
        disabled={busy}
        busy={!!form.working}
        inputLabel="Ask main agent"
        autoFocus={!!table}
      />
    </WideWindow>
  );
}
