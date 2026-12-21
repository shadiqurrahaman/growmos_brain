import {
  Badge,
  Button,
  makeStyles,
  mergeClasses,
  ProgressBar,
  SearchBox,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import { Add20Regular, Database20Regular, Delete20Regular } from "@fluentui/react-icons";
import type { EmbeddingStatus, KbEntry, KbTable, SearchHit } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { EntryDrawer } from "../components/EntryDrawer";
import { NewTableDialog } from "../components/NewTableDialog";
import { errorText, useNotify } from "../components/notify";
import { timeAgo } from "../time";

const card = {
  background: "#ffffff",
  border: `1px solid ${tokens.colorNeutralStroke2}`,
  borderRadius: tokens.borderRadiusXLarge,
};

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px" },
  top: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" },
  search: { width: "360px", maxWidth: "100%" },
  layout: { display: "flex", gap: "16px", alignItems: "flex-start", flexWrap: "wrap" },
  tree: { ...card, flex: "0 0 240px", padding: "8px 0" },
  workspace: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 14px", fontWeight: 600 },
  group: { padding: "12px 14px 4px 22px", fontSize: "12px", fontWeight: 600, color: tokens.colorNeutralForeground3 },
  tableBtn: {
    display: "flex",
    justifyContent: "space-between",
    width: "100%",
    padding: "8px 14px 8px 30px",
    border: "none",
    background: "transparent",
    font: "inherit",
    fontSize: "14px",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  tableActive: {
    background: "#ebf3fc",
    color: "#0f548c",
    fontWeight: 600,
    boxShadow: "inset 3px 0 0 #0f6cbd",
    ":hover": { background: "#ebf3fc" },
  },
  count: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  newTable: { margin: "8px 14px 4px" },
  content: { flex: "1 1 520px", minWidth: 0, display: "flex", flexDirection: "column", gap: "16px" },
  panel: { ...card },
  panelHead: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "14px 16px",
    flexWrap: "wrap",
  },
  grow: { flex: "1" },
  row: { cursor: "pointer" },
  empty: {
    padding: "48px 16px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "12px",
    color: tokens.colorNeutralForeground3,
  },
  hit: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    width: "100%",
    padding: "12px 16px",
    border: "none",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
    background: "transparent",
    font: "inherit",
    textAlign: "left",
    cursor: "pointer",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  hitHead: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  snippet: { fontSize: "13px", color: tokens.colorNeutralForeground2 },
  setup: { ...card, padding: "12px 16px", display: "flex", flexDirection: "column", gap: "8px" },
});

export function KnowledgePage({
  toasterId,
  query,
  setQuery,
  embedding,
  focusTable,
}: {
  toasterId: string;
  query: string;
  setQuery: (q: string) => void;
  embedding: EmbeddingStatus | null;
  /** Table name to open first, e.g. "profile". */
  focusTable?: string | null;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [tables, setTables] = useState<KbTable[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [entries, setEntries] = useState<KbEntry[]>([]);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [drawer, setDrawer] = useState<{ open: boolean; entry: KbEntry | null }>({ open: false, entry: null });
  const [newTable, setNewTable] = useState(false);

  const loadTables = useCallback(async () => {
    const list = await window.growmos.kb.listTables();
    setTables(list);
    setSelected((cur) => (cur && list.some((t) => t.id === cur) ? cur : (list[0]?.id ?? null)));
    return list;
  }, []);

  const loadEntries = useCallback(async () => {
    setEntries(selected ? await window.growmos.kb.listEntries(selected) : []);
  }, [selected]);

  useEffect(() => {
    void loadTables().then((list) => {
      const focus = focusTable && list.find((t) => t.name === focusTable);
      if (focus) setSelected(focus.id);
    });
  }, [loadTables, focusTable]);
  useEffect(() => void loadEntries(), [loadEntries]);

  // Search as the user types, a moment after they stop.
  useEffect(() => {
    if (!query.trim()) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => void window.growmos.kb.search(query, 20).then(setHits), 250);
    return () => clearTimeout(t);
  }, [query, embedding?.state]);

  const table = tables.find((t) => t.id === selected) ?? null;
  const shared = tables.filter((t) => t.kind === "shared");
  const agent = tables.filter((t) => t.kind === "agent");

  async function refresh() {
    await Promise.all([loadTables(), loadEntries()]);
    if (query.trim()) setHits(await window.growmos.kb.search(query, 20));
  }

  async function openEntry(id: string) {
    const entry = await window.growmos.kb.getEntry(id);
    if (entry) setDrawer({ open: true, entry });
  }

  async function deleteTable() {
    if (!table || !window.confirm(`Delete the table "${table.name}"?`)) return;
    try {
      await window.growmos.kb.deleteTable(table.id);
      notify("Table deleted");
      setSelected(null);
      await loadTables();
    } catch (err) {
      notify(errorText(err), "error");
    }
  }

  const tableButton = (t: KbTable) => (
    <button
      key={t.id}
      className={mergeClasses(s.tableBtn, t.id === selected && !hits && s.tableActive)}
      aria-current={t.id === selected ? "true" : undefined}
      onClick={() => {
        setSelected(t.id);
        setQuery("");
      }}
    >
      <span>{t.name}</span>
      <span className={s.count}>{t.entryCount}</span>
    </button>
  );

  return (
    <div className={s.page}>
      <div className={s.top}>
        <Text as="h1" size={600} weight="semibold">
          Knowledge
        </Text>
        <SearchBox
          className={s.search}
          placeholder="Search by meaning or words"
          aria-label="Search knowledge"
          value={query}
          onChange={(_, d) => setQuery(d.value)}
        />
      </div>

      {embedding?.state === "downloading" && (
        <div className={s.setup}>
          <Text weight="semibold">Setting up smart search · {embedding.progress}%</Text>
          <ProgressBar value={embedding.progress / 100} />
        </div>
      )}

      <div className={s.layout}>
        <nav className={s.tree} aria-label="Knowledge tables">
          <div className={s.workspace}>
            <Database20Regular color="#0f6cbd" />
            My workspace
          </div>
          <div className={s.group}>SHARED</div>
          {shared.map(tableButton)}
          <div className={s.group}>AGENT TABLES</div>
          {agent.length ? agent.map(tableButton) : <div className={s.group} style={{ fontWeight: 400 }}>None yet</div>}
          <Button className={s.newTable} appearance="subtle" icon={<Add20Regular />} onClick={() => setNewTable(true)}>
            New table
          </Button>
        </nav>

        <div className={s.content}>
          {hits ? (
            <section className={s.panel} aria-label="Search results">
              <div className={s.panelHead}>
                <Text as="h2" size={500} weight="semibold" className={s.grow}>
                  Results
                </Text>
                <Text size={200}>{hits.length}</Text>
              </div>
              {hits.length === 0 && <div className={s.empty}>No matches</div>}
              {hits.map((h) => (
                <button key={h.entryId} className={s.hit} onClick={() => void openEntry(h.entryId)}>
                  <span className={s.hitHead}>
                    <Text weight="semibold">{h.title}</Text>
                    <Badge appearance="outline" color="informative">
                      {h.tableName}
                    </Badge>
                    <Badge appearance="tint" color={h.matchedBy === "words" ? "subtle" : "brand"}>
                      {h.matchedBy === "both" ? "meaning + words" : h.matchedBy}
                    </Badge>
                  </span>
                  <span className={s.snippet}>{h.snippet}</span>
                </button>
              ))}
            </section>
          ) : table ? (
            <section className={s.panel} aria-label={table.name}>
              <div className={s.panelHead}>
                <Text as="h2" size={500} weight="semibold">
                  {table.name}
                </Text>
                <Badge appearance="tint" color={table.kind === "shared" ? "brand" : "important"}>
                  {table.kind === "shared" ? "Shared" : "Agent"}
                </Badge>
                <span className={s.grow} />
                <Button appearance="primary" icon={<Add20Regular />} onClick={() => setDrawer({ open: true, entry: null })}>
                  New entry
                </Button>
                <Tooltip
                  content={table.entryCount ? "Delete its entries first" : "Delete table"}
                  relationship="label"
                >
                  <Button
                    icon={<Delete20Regular />}
                    disabledFocusable={table.entryCount > 0}
                    onClick={() => void deleteTable()}
                  />
                </Tooltip>
              </div>

              {entries.length === 0 ? (
                <div className={s.empty}>
                  <Text>No entries yet</Text>
                  <Button icon={<Add20Regular />} onClick={() => setDrawer({ open: true, entry: null })}>
                    Add the first one
                  </Button>
                </div>
              ) : (
                <Table aria-label={`${table.name} entries`}>
                  <TableHeader>
                    <TableRow>
                      <TableHeaderCell style={{ width: "55%" }}>Entry</TableHeaderCell>
                      <TableHeaderCell style={{ width: "15%" }}>Version</TableHeaderCell>
                      <TableHeaderCell style={{ width: "30%" }}>Last changed</TableHeaderCell>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {entries.map((e) => (
                      <TableRow
                        key={e.id}
                        className={s.row}
                        tabIndex={0}
                        onClick={() => setDrawer({ open: true, entry: e })}
                        onKeyDown={(ev) => ev.key === "Enter" && setDrawer({ open: true, entry: e })}
                      >
                        <TableCell>{e.title}</TableCell>
                        <TableCell>v{e.version}</TableCell>
                        <TableCell>{timeAgo(e.updatedAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          ) : (
            <div className={mergeClasses(s.panel, s.empty)}>Create a table to start</div>
          )}
        </div>
      </div>

      <EntryDrawer
        open={drawer.open}
        entry={drawer.entry}
        tableId={selected ?? tables[0]?.id ?? ""}
        tables={tables}
        toasterId={toasterId}
        onClose={() => setDrawer({ open: false, entry: null })}
        onChanged={() => void refresh()}
      />
      <NewTableDialog
        open={newTable}
        onClose={() => setNewTable(false)}
        onCreated={(t) => {
          setNewTable(false);
          notify(`Table ${t.name} created`);
          void loadTables().then(() => setSelected(t.id));
        }}
      />
    </div>
  );
}
