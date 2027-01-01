import {
  Button,
  DrawerBody,
  DrawerFooter,
  DrawerHeader,
  DrawerHeaderTitle,
  Field,
  Input,
  Link,
  makeStyles,
  OverlayDrawer,
  Select,
  Spinner,
  Tab,
  TabList,
  Text,
  Textarea,
  tokens,
} from "@fluentui/react-components";
import { ArrowUndo16Regular, Delete20Regular, Dismiss24Regular } from "@fluentui/react-icons";
import type { KbEntry, KbEntryVersion, KbTable } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { timeAgo } from "../time";
import { putDocuments } from "./KnowledgeDialog";
import { errorText, useNotify } from "./notify";
import { readDocuments, UploadFiles } from "./upload";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "16px", paddingTop: "12px" },
  version: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "12px 0",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  versionHead: { display: "flex", alignItems: "center", gap: "8px" },
  meta: { color: tokens.colorNeutralForeground3, fontSize: "12px", flex: "1" },
  preview: {
    color: tokens.colorNeutralForeground2,
    fontSize: "13px",
    whiteSpace: "pre-wrap",
    maxHeight: "4.5em",
    overflow: "hidden",
  },
  current: { fontSize: "12px", color: "#0e700e" },
});

/** Opens one entry to edit it, or a blank one to add it. `entry: null` means a new entry. */
export function EntryDrawer({
  open,
  entry,
  tableId,
  tables,
  toasterId,
  onClose,
  onChanged,
  onUploaded,
}: {
  open: boolean;
  entry: KbEntry | null;
  tableId: string;
  tables: KbTable[];
  toasterId: string;
  onClose: () => void;
  onChanged: () => void;
  /** Documents were read for this knowledge base: its window takes over. */
  onUploaded: (tableId: string) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [tab, setTab] = useState<"edit" | "history">("edit");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [table, setTable] = useState(tableId);
  const [base, setBase] = useState<KbEntry | null>(null);
  const [history, setHistory] = useState<KbEntryVersion[]>([]);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  // Closing the panel gives up on what is being read.
  const upload = useRef(0);

  useEffect(() => {
    upload.current++;
    setReading(false);
    if (!open) return;
    setTab("edit");
    setBase(entry);
    setTitle(entry?.title ?? "");
    setContent(entry?.content ?? "");
    setTable(entry?.tableId ?? tableId);
  }, [open, entry, tableId]);

  useEffect(() => {
    if (open && tab === "history" && base) void window.growmos.kb.history(base.id).then(setHistory);
  }, [open, tab, base]);

  const dirty = !base || title !== base.title || content !== base.content || table !== base.tableId;

  async function save() {
    setBusy(true);
    try {
      const saved = await window.growmos.kb.saveEntry({
        id: base?.id,
        tableId: table,
        title,
        content,
        baseVersion: base?.version,
      });
      setBase(saved);
      notify(base ? `Saved as version ${saved.version}` : "Entry added");
      onChanged();
      if (!base) onClose();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function read(files: File[]) {
    const mine = ++upload.current;
    setReading(true);
    try {
      const results = await readDocuments(files, table);
      if (mine !== upload.current) return;
      putDocuments(table, results, { title, content });
      onUploaded(table);
    } catch (err) {
      if (mine === upload.current) notify(errorText(err), "error");
    } finally {
      if (mine === upload.current) setReading(false);
    }
  }

  async function openDocument() {
    if (!base) return;
    try {
      await window.growmos.kb.openFile(base.id);
    } catch (err) {
      notify(errorText(err), "error");
    }
  }

  async function remove() {
    if (!base) return;
    if (!window.confirm(`Delete "${base.title}"?`)) return;
    try {
      await window.growmos.kb.deleteEntry(base.id);
      notify("Entry deleted");
      onChanged();
      onClose();
    } catch (err) {
      notify(errorText(err), "error");
    }
  }

  async function restore(version: number) {
    if (!base) return;
    try {
      const saved = await window.growmos.kb.restore(base.id, version);
      setBase(saved);
      setTitle(saved.title);
      setContent(saved.content);
      setHistory(await window.growmos.kb.history(saved.id));
      notify(`Version ${version} restored`);
      onChanged();
    } catch (err) {
      notify(errorText(err), "error");
    }
  }

  return (
    <OverlayDrawer open={open} position="end" size="medium" onOpenChange={(_, d) => !d.open && onClose()}>
      <DrawerHeader>
        <DrawerHeaderTitle
          action={<Button appearance="subtle" aria-label="Close" icon={<Dismiss24Regular />} onClick={onClose} />}
        >
          {base ? base.title : "New entry"}
        </DrawerHeaderTitle>
        {base && (
          <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as "edit" | "history")}>
            <Tab value="edit">Edit</Tab>
            <Tab value="history">History</Tab>
          </TabList>
        )}
      </DrawerHeader>

      <DrawerBody>
        {tab === "edit" ? (
          <form
            id="entry-form"
            className={s.form}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {!base && (reading ? <Spinner size="tiny" label="Reading..." /> : <UploadFiles area onFiles={(files) => void read(files)} />)}
            <Field label="Table">
              <Select value={table} onChange={(_, d) => setTable(d.value)}>
                {tables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Title" required>
              <Input value={title} onChange={(_, d) => setTitle(d.value)} autoFocus={!base} />
            </Field>
            <Field label="Content" required>
              <Textarea value={content} onChange={(_, d) => setContent(d.value)} rows={14} resize="vertical" />
            </Field>
            {base?.file && (
              <Link as="button" type="button" style={{ alignSelf: "flex-start", overflowWrap: "anywhere" }} onClick={() => void openDocument()}>
                {base.file}
              </Link>
            )}
            {base && (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                Version {base.version} · {timeAgo(base.updatedAt)}
              </Text>
            )}
          </form>
        ) : (
          <div>
            {history.map((v) => (
              <div key={v.version} className={s.version}>
                <div className={s.versionHead}>
                  <Text weight="semibold">Version {v.version}</Text>
                  <span className={s.meta}>
                    {timeAgo(v.createdAt)} · {v.changedBy}
                    {v.reason ? ` · ${v.reason}` : ""}
                  </span>
                  {v.version === base?.version ? (
                    <span className={s.current}>Current</span>
                  ) : (
                    <Button size="small" icon={<ArrowUndo16Regular />} onClick={() => void restore(v.version)}>
                      Restore
                    </Button>
                  )}
                </div>
                <div className={s.preview}>{v.content}</div>
              </div>
            ))}
          </div>
        )}
      </DrawerBody>

      {tab === "edit" && (
        <DrawerFooter style={{ justifyContent: "space-between" }}>
          <Button appearance="primary" type="submit" form="entry-form" disabled={busy || reading || !dirty || !title.trim() || !content.trim()}>
            {base ? "Save" : "Add entry"}
          </Button>
          {base && (
            <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => void remove()}>
              Delete
            </Button>
          )}
        </DrawerFooter>
      )}
    </OverlayDrawer>
  );
}
