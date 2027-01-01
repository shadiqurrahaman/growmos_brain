import {
  Button,
  Checkbox,
  makeStyles,
  mergeClasses,
  SearchBox,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import {
  Compose20Regular,
  ArrowUpload20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
  People24Regular,
  Play20Regular,
  Prohibited20Regular,
  Search20Regular,
} from "@fluentui/react-icons";
import type { EmailDraft, Lead, LeadFilter, LeadImportPreview, LeadStatus, MailAccount, MeetingChange, OutreachNumbers } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { errorText, useNotify } from "../../components/notify";
import { ComposeDialog } from "./ComposeDialog";
import { openConnect } from "./connect";
import { FindLeadsDialog } from "./FindLeadsDialog";
import { showFinder, useFinderView } from "./finderNav";
import { FinderStrip, SearchList, SearchResults, useSearches } from "./FinderViews";
import { ImportDialog } from "./ImportDialog";
import { LeadDrawer } from "./LeadDrawer";
import { LEAD_STATUS, LeadStatusChip } from "./ui";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { timeAgo } from "../../time";
import { formatWhen, isFuture } from "../../time";
import { useLatest } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

const PER_PAGE = 25;

type Filter = "all" | "attention" | LeadStatus;
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "attention", label: "Needs you" },
  ...(["scheduled", "sent", "replied", "meeting_booked", "not_interested", "stopped", "failed"] as const).map((id) => ({
    id,
    label: LEAD_STATUS[id].label,
  })),
];

const useStyles = makeStyles({
  hidden: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)", margin: 0 },
  page: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "1200px" },
  strip: {
    display: "flex",
    alignItems: "center",
    gap: "12px",
    flexWrap: "wrap",
    padding: "6px 12px",
    background: "#fdf3e9",
    color: "#6b2f05",
    borderRadius: tokens.borderRadiusLarge,
  },
  tiles: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "12px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    padding: "10px 14px",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
  },
  button: { cursor: "pointer", ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd", background: "#f5faff" } },
  value: { fontSize: "24px", fontWeight: 600, lineHeight: "28px" },
  chipOn: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, ":hover": { background: "#ebf3fc", color: "#0f548c" } },
  table: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    overflow: "hidden",
  },
  row: {
    cursor: "pointer",
    ":hover": { background: "#f5faff" },
    ":focus-visible": { outline: "2px solid #0f6cbd", outlineOffset: "-2px" },
  },
  selected: { background: "#ebf3fc", boxShadow: "inset 3px 0 0 #0f6cbd" },
  tick: { width: "44px" },
  // Narrow windows keep name, status and what happens next.
  wide: { "@media (max-width: 1100px)": { display: "none" } },
  name: { display: "flex", flexDirection: "column", minWidth: 0, padding: "4px 0", overflowWrap: "anywhere" },
  empty: {
    padding: "40px 24px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "10px",
    color: tokens.colorNeutralForeground3,
  },
});

/** What a meeting of this lead needs from the owner, or "". */
function meetingNeeds(changes: MeetingChange[]): string {
  if (changes.some((c) => c.status === "proposed")) return "Meeting to approve";
  for (const c of changes.filter((x) => x.status === "approved")) {
    const { calendar, lead, owner } = c.parts;
    // A calendar part only waits for the owner while no email has been written.
    if (!lead.draftId && calendar.state === "failed") return "Booking failed";
    if (!lead.draftId && calendar.state === "unknown") return "Check calendar";
    const states = [lead.state, owner.state];
    if (states.includes("needs_approval")) return "Email waiting";
    if (states.includes("failed")) return "Send failed";
    if (states.includes("unknown")) return "Check mailbox";
  }
  return "";
}

/** What happens next for this lead, in a few words. */
function next(lead: Lead, queued: Map<string, EmailDraft>, notices: Map<string, EmailDraft>, meetings: MeetingChange[]): string {
  const meeting = meetingNeeds(meetings.filter((c) => c.leadId === lead.id));
  if (meeting) return meeting;
  const d = lead.openDraft;
  if (d?.status === "pending") return "Email waiting";
  if (d?.status === "approved") {
    const at = queued.get(d.id)?.sendAt;
    return at && isFuture(at) ? `Sends ${formatWhen(at)}` : "In queue";
  }
  if (d?.status === "sending") return "Sending";
  if (d?.status === "failed") return "Send failed";
  if (d?.status === "unknown") return "Check mailbox";
  // The owner's copy of a meeting that is over: nothing else here speaks of it.
  const copy = notices.get(lead.id);
  if (copy) return copy.status === "failed" ? "Copy not sent" : copy.status === "unknown" ? "Check mailbox" : "Email waiting";
  if (lead.writing === "writing") return "Writing...";
  if (lead.writing === "failed") return "Couldn't write";
  if (lead.meetingAt && isFuture(lead.meetingAt)) return `Meeting ${formatWhen(lead.meetingAt)}`;
  if (lead.status === "scheduled" && isFuture(lead.sendAt)) return `From ${formatWhen(lead.sendAt)}`;
  return "";
}

export function LeadsPage({ toasterId, openSettings }: { toasterId: string; openSettings: () => void }) {
  const s = useStyles();
  const o = useCardStyles();
  const notify = useNotify(toasterId);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{
    leads: Lead[];
    total: number;
    needsYou: number;
    numbers: OutreachNumbers;
    accounts: MailAccount[];
    queued: Map<string, EmailDraft>;
    notices: Map<string, EmailDraft>;
    meetings: MeetingChange[];
  } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState<LeadImportPreview | null>(null);
  const latest = useLatest();
  const [failed, setFailed] = useState("");
  const [finding, setFinding] = useState(false);
  const view = useFinderView();
  const searches = useSearches();

  const load = useCallback(() => {
    const current = latest();
    const f: LeadFilter = {
      query,
      page,
      perPage: PER_PAGE,
      status: filter === "all" || filter === "attention" ? undefined : filter,
      attention: filter === "attention" || undefined,
    };
    Promise.all([
      window.growmos.leads.list(f),
      window.growmos.leads.list({ attention: true, perPage: 1 }),
      window.growmos.outreach.numbers(),
      window.growmos.mail.accounts(),
      window.growmos.outreach.drafts(),
      window.growmos.meetings.list(),
    ])
      .then(([list, attention, numbers, accounts, drafts, meetings]) => {
        if (!current()) return;
        setFailed("");
        // The last row of the last page went away.
        if (!list.leads.length && list.total && page > 1) return setPage(Math.ceil(list.total / PER_PAGE));
        setData({
          ...list,
          needsYou: attention.total, numbers, accounts, queued: new Map(drafts.filter((d) => d.status === "approved").map((d) => [d.id, d])),
          notices: new Map(drafts.filter((d) => d.toOwner && ["pending", "failed", "unknown"].includes(d.status)).map((d) => [d.leadId, d])),
          meetings: meetings.changes,
        });
      })
      .catch((err: unknown) => {
        if (!current()) return;
        setFailed(errorText(err));
        notify(errorText(err), "error");
      });
  }, [filter, query, page]);
  useEffect(() => {
    load();
    const off = window.growmos.outreach.onChanged(load);
    const offPlugins = window.growmos.plugins.onChanged(load);
    return () => {
      off();
      offPlugins();
    };
  }, [load]);
  // Ticks belong to the rows that are on screen.
  useEffect(() => setPicked(new Set()), [filter, query, page]);

  const show = (f: Filter) => {
    setFilter(f);
    setPage(1);
  };

  const importFile = async () => {
    try {
      const preview = await window.growmos.leads.importPreview();
      if (preview) setImporting(preview);
    } catch (err) {
      notify(errorText(err), "error");
    }
  };

  const find = finding && <FindLeadsDialog toasterId={toasterId} openSettings={openSettings} onClose={() => setFinding(false)} />;
  if (view)
    return (
      <>
        {view.searchId ? (
          <SearchResults key={view.searchId} searchId={view.searchId} toasterId={toasterId} openSettings={openSettings} />
        ) : (
          <SearchList searches={searches} onFind={() => setFinding(true)} />
        )}
        {find}
      </>
    );

  if (!data)
    return failed ? (
      <div className={s.page}>
        <h2 className={s.hidden}>
          Leads
        </h2>
        <div className={s.table}>
          <div className={s.empty} role="alert">
            <Text>{failed}</Text>
            <Button
              onClick={() => {
                setFailed("");
                load();
              }}
            >
              Try again
            </Button>
          </div>
        </div>
      </div>
    ) : null;
  const { leads, total, numbers, accounts } = data;
  const selected = leads.filter((l) => picked.has(l.id));
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const filtered = filter !== "all" || !!query;

  const act = async (kind: "stop" | "resume") => {
    try {
      const n = await window.growmos.leads[kind](selected.map((l) => l.id));
      const rest = selected.length - n;
      const done = `${n} ${kind === "stop" ? "stopped" : "resumed"}`;
      notify(n ? (rest ? `${done}, ${rest} not changed` : done) : "Nothing to change", rest ? "warning" : "success");
      setPicked(new Set());
      pingWaiting();
    } catch (err) {
      notify(errorText(err), "error");
    }
  };

  // Only the most important problem.
  const strip = !numbers.active
    ? {
        text: "Outreach is off",
        action: "Turn on",
        run: () => window.growmos.plugins.enable("outreach").catch((err: unknown) => notify(errorText(err), "error")),
      }
    : numbers.paused
      ? { text: numbers.paused, action: "AI settings", run: openSettings }
      : !accounts.some((a) => a.status === "ok")
        ? accounts.length
          ? { text: "Mailbox needs reconnecting", action: "Reconnect", run: () => openConnect(accounts[0]) }
          : { text: "No mailbox connected", action: "Connect", run: () => openConnect() }
        : null;

  const tiles: { label: string; value: number; go?: Filter }[] = [
    { label: "Leads", value: numbers.leads, go: "all" },
    { label: "Waiting for you", value: data.needsYou, go: "attention" },
    { label: "Sent today", value: numbers.sentToday },
    { label: "Replies (7 days)", value: numbers.repliesLast7Days, go: "replied" },
  ];

  const buttons = (
    <>
      <Button icon={<Search20Regular />} onClick={() => setFinding(true)}>
        Find leads
      </Button>
      <Button icon={<ArrowUpload20Regular />} onClick={() => void importFile()}>
        Import
      </Button>
      <Button appearance="primary" icon={<Compose20Regular />} onClick={() => setAdding(true)}>
        New email
      </Button>
    </>
  );

  return (
    <div className={s.page}>
      <div className={o.row}>
        <h2 className={s.hidden}>
          Leads
        </h2>
        <span className={o.grow} />
        {searches.length > 0 && (
          <Button appearance="subtle" onClick={() => showFinder({ searchId: null })}>
            Searches
          </Button>
        )}
        {numbers.leads > 0 && buttons}
      </div>

      {strip && (
        <div className={s.strip} role="status">
          <span className={o.grow}>{strip.text}</span>
          <Button size="small" onClick={() => void strip.run()}>
            {strip.action}
          </Button>
        </div>
      )}

      <ErrorBoundary>
        <FinderStrip searches={searches} toasterId={toasterId} />
      </ErrorBoundary>

      <div className={s.tiles}>
        {tiles.map((t) => {
          const content = (
            <>
              <span className={s.value}>{t.value}</span>
              <span className={o.muted}>{t.label}</span>
            </>
          );
          return t.go ? (
            <button key={t.label} type="button" className={mergeClasses(s.tile, s.button)} aria-label={`${t.label} ${t.value}`} onClick={() => show(t.go!)}>
              {content}
            </button>
          ) : (
            <div key={t.label} className={s.tile} role="group" aria-label={`${t.label} ${t.value}`}>
              {content}
            </div>
          );
        })}
      </div>

      {numbers.leads === 0 ? (
        <div className={s.table}>
          <div className={s.empty}>
            <People24Regular />
            <Text>No leads yet</Text>
            <div className={o.row}>{buttons}</div>
          </div>
        </div>
      ) : (
        <>
          <div className={o.row} role="group" aria-label="Filter">
            {FILTERS.map((f) => (
              <ToggleButton key={f.id} className={filter === f.id ? s.chipOn : undefined} size="small" shape="circular" checked={filter === f.id} onClick={() => show(f.id)}>
                {f.label}
              </ToggleButton>
            ))}
          </div>
          <div className={o.row}>
            <SearchBox
              aria-label="Search leads"
              placeholder="Search"
              value={query}
              onChange={(_, d) => {
                setQuery(d.value);
                setPage(1);
              }}
            />
            <span className={o.grow} />
            {selected.length > 0 && (
              <div className={o.row} onClickCapture={ignoreRepeatClick}>
                <span className={o.muted}>{`${selected.length} selected`}</span>
                <Button size="small" icon={<Prohibited20Regular />} onClick={() => void act("stop")}>
                  Stop
                </Button>
                <Button size="small" icon={<Play20Regular />} onClick={() => void act("resume")}>
                  Resume
                </Button>
              </div>
            )}
          </div>

          <div className={s.table}>
            {leads.length === 0 ? (
              <div className={s.empty}>
                <Text>{filtered ? "No matches" : "No leads yet"}</Text>
              </div>
            ) : (
              <Table aria-label="Leads">
                <TableHeader>
                  <TableRow>
                    <TableHeaderCell className={s.tick}>
                      <Checkbox
                        aria-label="Select all"
                        checked={selected.length === leads.length ? true : selected.length ? "mixed" : false}
                        onChange={(_, d) => setPicked(new Set(d.checked === true ? leads.map((l) => l.id) : []))}
                      />
                    </TableHeaderCell>
                    <TableHeaderCell>Name</TableHeaderCell>
                    <TableHeaderCell className={s.wide}>Company</TableHeaderCell>
                    <TableHeaderCell>Status</TableHeaderCell>
                    <TableHeaderCell>Next</TableHeaderCell>
                    <TableHeaderCell className={s.wide}>Last activity</TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {leads.map((l) => (
                    <TableRow
                      key={l.id}
                      className={mergeClasses(s.row, open === l.id && s.selected)}
                      tabIndex={0}
                      aria-label={`Open lead ${l.email}`}
                      onClick={() => setOpen(l.id)}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          setOpen(l.id);
                        }
                      }}
                    >
                      <TableCell className={s.tick} onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          aria-label={`Select ${l.email}`}
                          checked={picked.has(l.id)}
                          onChange={(_, d) =>
                            setPicked((all) => {
                              const n = new Set(all);
                              if (d.checked === true) n.add(l.id);
                              else n.delete(l.id);
                              return n;
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className={s.name}>
                          <strong>{l.name || l.email}</strong>
                          {l.name && <span className={o.muted}>{l.email}</span>}
                        </div>
                      </TableCell>
                      <TableCell className={s.wide}>{l.company}</TableCell>
                      <TableCell>
                        <LeadStatusChip status={l.status} />
                      </TableCell>
                      <TableCell>
                        {l.writing === "writing" && !l.openDraft && <Spinner size="extra-tiny" />} {next(l, data.queued, data.notices, data.meetings)}
                      </TableCell>
                      <TableCell className={mergeClasses(s.wide, o.muted)}>{l.lastActivityAt ? timeAgo(l.lastActivityAt) : ""}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>

          {pages > 1 && (
            <div className={o.row}>
              <span className={o.grow} />
              <Button size="small" aria-label="Previous page" icon={<ChevronLeft20Regular />} disabled={page === 1} onClick={() => setPage(page - 1)} />
              <span className={o.muted}>{`${page} / ${pages}`}</span>
              <Button size="small" aria-label="Next page" icon={<ChevronRight20Regular />} disabled={page >= pages} onClick={() => setPage(page + 1)} />
            </div>
          )}
        </>
      )}

      {find}
      {adding && <ComposeDialog toasterId={toasterId} onClose={() => setAdding(false)} />}
      {importing && <ImportDialog key={importing.token} preview={importing} onClose={() => setImporting(null)} />}
      <LeadDrawer leadId={open} toasterId={toasterId} onClose={() => setOpen(null)} />
    </div>
  );
}
