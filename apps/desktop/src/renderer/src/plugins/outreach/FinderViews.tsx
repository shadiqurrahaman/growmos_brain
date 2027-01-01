import {
  Badge,
  Button,
  Checkbox,
  Link,
  makeStyles,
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
  type BadgeProps,
} from "@fluentui/react-components";
import { Add20Regular, ChevronLeft20Regular, Delete20Regular, Dismiss16Regular, Search20Regular, Stop20Regular } from "@fluentui/react-icons";
import type { LeadAddResult, LeadCandidate, LeadCandidateState, LeadSearch, LeadSearchDetail } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { AddFoundDialog } from "./AddFoundDialog";
import { showFinder } from "./finderNav";
import { addResults } from "./store";
import { useOutreachLoad } from "./ui";
import { formatWhen } from "../../time";
import { hashOf, MOVED_MS, openWeb, useLatest, useLock } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "1200px" },
  strip: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap",
    padding: "6px 12px",
    background: "#ebf3fc",
    color: "#0f548c",
    borderRadius: tokens.borderRadiusLarge,
  },
  cut: { flex: "1", minWidth: "160px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  box: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    overflow: "hidden",
  },
  empty: { padding: "32px 24px", display: "flex", justifyContent: "center", color: tokens.colorNeutralForeground3 },
  search: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap",
    width: "100%",
    padding: "10px 14px",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    background: "transparent",
    border: "none",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    cursor: "pointer",
    ":hover": { background: "#f5faff" },
    ":focus-visible": { outline: "2px solid #0f6cbd", outlineOffset: "-2px" },
  },
  words: { flex: "1", minWidth: "180px", overflowWrap: "anywhere" },
  tick: { width: "44px" },
  state: { width: "130px" },
  cell: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "2px", minWidth: 0, padding: "6px 0", overflowWrap: "anywhere" },
  // Long texts from the web are cut; the whole text shows on hover.
  two: { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: "2", overflow: "hidden" },
  name: { fontWeight: 600 },
});

const STATUS: Record<LeadSearch["status"], { label: string; color: BadgeProps["color"] }> = {
  running: { label: "Searching", color: "brand" },
  done: { label: "Finished", color: "success" },
  stopped: { label: "Stopped", color: "subtle" },
  failed: { label: "Failed", color: "danger" },
};

const STATE: Record<LeadCandidateState, { label: string; color: BadgeProps["color"] }> = {
  ready: { label: "Ready", color: "success" },
  no_email: { label: "No email", color: "subtle" },
  domain_bad: { label: "Can't receive", color: "danger" },
  already_lead: { label: "Already a lead", color: "informative" },
  blocked: { label: "Won't contact", color: "warning" },
  duplicate: { label: "Duplicate", color: "subtle" },
  added: { label: "Added", color: "brand" },
  dismissed: { label: "Dismissed", color: "subtle" },
};

/** Every search, newest first, kept live. Reading the list marks nothing as seen. */
export function useSearches(onError?: (message: string) => void): LeadSearch[] {
  const [searches, setSearches] = useState<LeadSearch[]>([]);
  const latest = useLatest();
  useOutreachLoad(
    useCallback(() => {
      const current = latest();
      window.growmos.finder
        .list()
        .then((l) => current() && setSearches(l))
        .catch((err: unknown) => onError?.(errorText(err)));
    }, []),
  );
  return searches;
}

/** What Stop did: the search may have finished just as it was pressed. */
const stopped = (x: LeadSearch) => (x.status === "stopped" ? "Stopped" : x.status === "failed" ? "Search failed" : "Search finished");

/** A view that has just opened takes the keyboard, which was on a button that is gone. */
function useHeadingFocus(ready = true) {
  const heading = useRef<HTMLElement>(null);
  useEffect(() => {
    if (ready) heading.current?.focus();
  }, [ready]);
  return heading;
}

function StripLine({ search, toasterId }: { search: LeadSearch; toasterId: string }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const running = search.status === "running";
  const locked = useLock(`${search.id}|${running}`, MOVED_MS, true);
  const [busy, setBusy] = useState(false);
  const text = running
    ? `${search.step} · ${search.found} found`
    : search.status === "failed"
      ? `Search failed: ${search.error ?? ""}`
      : `Search ${search.status === "stopped" ? "stopped" : "finished"}: ${search.found} found`;

  async function stop() {
    if (busy) return;
    setBusy(true);
    try {
      notify(stopped(await window.growmos.finder.stop(search.id)));
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.strip} role="status" aria-label={running ? "Search running" : "Search result"} onClickCapture={ignoreRepeatClick}>
      {running ? <Spinner size="tiny" /> : <Search20Regular />}
      <span className={s.cut} title={text}>
        {text}
      </span>
      <Button size="small" onClick={() => showFinder({ searchId: search.id })}>
        Open
      </Button>
      {running && (
        <Button size="small" icon={<Stop20Regular />} disabled={locked || busy} onClick={() => void stop()}>
          Stop
        </Button>
      )}
    </div>
  );
}

/** On the Leads page: the search that runs, and the newest finished one nobody opened yet. */
export function FinderStrip({ searches, toasterId }: { searches: LeadSearch[]; toasterId: string }) {
  const running = searches.find((x) => x.status === "running");
  const news = searches.find((x) => x.status !== "running" && !x.seen);
  return (
    <>
      {running && <StripLine key={running.id} search={running} toasterId={toasterId} />}
      {news && <StripLine key={news.id} search={news} toasterId={toasterId} />}
    </>
  );
}

export function SearchList({ searches, onFind }: { searches: LeadSearch[]; onFind: () => void }) {
  const s = useStyles();
  const o = useCardStyles();
  const heading = useHeadingFocus();
  return (
    <div className={s.page}>
      <div className={o.row}>
        <Button appearance="subtle" icon={<ChevronLeft20Regular />} onClick={() => showFinder(null)}>
          Leads
        </Button>
        <Text as="h1" size={600} weight="semibold" tabIndex={-1} ref={heading}>
          Searches
        </Text>
        <span className={o.grow} />
        <Button appearance="primary" icon={<Search20Regular />} onClick={onFind}>
          Find leads
        </Button>
      </div>
      <div className={s.box} role="group" aria-label="Searches">
        {!searches.length && <div className={s.empty}>No searches yet</div>}
        {searches.map((x) => (
          <button key={x.id} type="button" className={s.search} onClick={() => showFinder({ searchId: x.id })}>
            <span className={s.words}>
              <strong>{x.who}</strong> · {x.where}
            </span>
            <span className={o.muted}>{formatWhen(x.createdAt)}</span>
            <span className={o.muted}>{`${x.found} found, ${x.ready} ready`}</span>
            <Badge appearance="tint" color={STATUS[x.status].color} shape="rounded">
              {STATUS[x.status].label}
            </Badge>
            {!x.seen && x.status !== "running" && (
              <Badge appearance="filled" color="brand" shape="rounded">
                New
              </Badge>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

function WebLink({ url, children, title }: { url: string; children: string; title?: string }) {
  return (
    <Link as="button" type="button" title={title ?? url} onClick={() => openWeb(url)}>
      {children}
    </Link>
  );
}

function CandidateRowView({
  c,
  ticked,
  onTick,
  busy,
  onRestore,
}: {
  c: LeadCandidate;
  ticked: boolean;
  onTick: (on: boolean) => void;
  busy: boolean;
  onRestore: () => void;
}) {
  const s = useStyles();
  const o = useCardStyles();
  const can = c.state === "ready";
  const who = [c.contact, c.role].filter(Boolean).join(", ");
  // "Restore" comes up where the pointer may just have pressed "Dismiss".
  const locked = useLock(c.state, MOVED_MS, true);
  return (
    <TableRow aria-label={c.company}>
      <TableCell className={s.tick}>
        <Checkbox aria-label={`Select ${c.company}`} checked={can && ticked} disabled={!can} onChange={(_, d) => onTick(d.checked === true)} />
      </TableCell>
      <TableCell>
        <div className={s.cell}>
          <span className={`${s.name} ${s.two}`}>
            {c.website ? (
              <WebLink url={c.website} title={`${c.company}\n${c.website}`}>
                {c.company}
              </WebLink>
            ) : (
              <span title={c.company}>{c.company}</span>
            )}
          </span>
          {who && (
            <span className={s.two} title={who}>
              {who}
            </span>
          )}
          {c.reason && (
            <span className={`${o.muted} ${s.two}`} title={c.reason}>
              AI: {c.reason}
            </span>
          )}
          {c.note && (
            <span className={`${o.warn} ${s.two}`} title={c.note}>
              {c.note}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell>
        <div className={s.cell}>
          {c.email && <span>{c.email}</span>}
          {c.email && c.generalAddress && (
            <Badge appearance="outline" color="informative" shape="rounded">
              General address
            </Badge>
          )}
          <span className={o.row}>
            {c.proofUrl && <WebLink url={c.proofUrl}>Seen here</WebLink>}
            {c.sourceUrl && <WebLink url={c.sourceUrl}>Source</WebLink>}
          </span>
        </div>
      </TableCell>
      <TableCell className={s.state}>
        <div className={s.cell}>
          <Badge appearance="tint" color={STATE[c.state].color} shape="rounded">
            {STATE[c.state].label}
          </Badge>
          {c.state === "dismissed" && (
            <Button size="small" aria-label={`Restore ${c.company}`} disabled={locked || busy} onClick={onRestore}>
              Restore
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** One search and what it found. Being here is what marks a finished search as seen. */
export function SearchResults({ searchId, toasterId, openSettings }: { searchId: string; toasterId: string; openSettings: () => void }) {
  const s = useStyles();
  const o = useCardStyles();
  const notify = useNotify(toasterId);
  const [detail, setDetail] = useState<LeadSearchDetail | null | undefined>(undefined);
  const [failed, setFailed] = useState("");
  const [ticks, setTicks] = useState<Set<string>>(new Set());
  const [readyOnly, setReadyOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState("");
  const latest = useLatest();
  const heading = useHeadingFocus(!!detail);
  const result = addResults.useOne(searchId);

  const load = useCallback(() => {
    const current = latest();
    window.growmos.finder
      .get(searchId)
      .then((d) => {
        if (!current()) return;
        setFailed("");
        setDetail(d);
      })
      .catch((err: unknown) => current() && setFailed(errorText(err)));
  }, [searchId]);
  useOutreachLoad(load);

  const candidates = detail?.candidates ?? [];
  const ready = candidates.filter((c) => c.state === "ready");
  // A tick belongs to its result: one that can't be added any more loses it.
  const picked = ready.filter((c) => ticks.has(c.id)).map((c) => c.id);
  useEffect(() => {
    if (picked.length !== ticks.size && detail) setTicks(new Set(picked));
  }, [detail]);

  const running = detail?.status === "running";
  // Off when these buttons appear, and when what is above them changes.
  const moved = useLock(hashOf([detail ? 1 : 0, running, detail?.error, result ? `${result.added}/${result.skipped.length}` : ""].join("|")), MOVED_MS, true);

  const home = () =>
    setTimeout(() => {
      const at = document.activeElement;
      if (!at || at === document.body || (at as HTMLButtonElement).disabled) heading.current?.focus();
    }, 50);

  const added = (r: LeadAddResult) => {
    setAdding(false);
    setTicks(new Set());
    addResults.set(searchId, r);
    notify(r.skipped.length ? `${r.added} added, ${r.skipped.length} skipped` : `${r.added} added`, r.skipped.length ? "warning" : "success");
    load();
    home();
  };

  // Also from the toast, which may outlive this view: the engine's change brings the rows up to date.
  async function restore(ids: string[]) {
    try {
      setDetail(await window.growmos.finder.restore(searchId, ids));
      notify("Restored");
      home();
    } catch (err) {
      notify(errorText(err), "error");
    }
  }

  async function act(kind: "stop" | "dismiss" | "restore", id?: string) {
    if (busy) return;
    setBusy(kind);
    try {
      if (kind === "stop") notify(stopped(await window.growmos.finder.stop(searchId)));
      else if (kind === "restore") await restore([id!]);
      else {
        const ids = picked;
        setDetail(await window.growmos.finder.dismiss(searchId, ids));
        setTicks(new Set());
        notify(`${ids.length} dismissed`, "success", { label: "Undo", onClick: () => void restore(ids) });
      }
      home();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy("");
    }
  }

  const back = (
    <Button appearance="subtle" icon={<ChevronLeft20Regular />} onClick={() => showFinder({ searchId: null })}>
      Searches
    </Button>
  );
  if (!detail)
    return (
      <div className={s.page}>
        <div className={o.row}>{back}</div>
        {failed ? (
          <div className={o.row} role="alert">
            <span className={o.error}>{failed}</span>
            <Button onClick={load}>Try again</Button>
          </div>
        ) : detail === null ? (
          <div className={s.box}>
            <div className={s.empty}>Search not found</div>
          </div>
        ) : null}
      </div>
    );

  const shown = readyOnly ? ready : candidates;
  return (
    <div className={s.page}>
      <div className={o.row}>
        {back}
        <Text as="h1" size={500} weight="semibold" tabIndex={-1} ref={heading} style={{ overflowWrap: "anywhere", minWidth: 0 }}>
          {detail.who} · {detail.where}
        </Text>
        <Badge appearance="tint" color={STATUS[detail.status].color} shape="rounded">
          {STATUS[detail.status].label}
        </Badge>
      </div>

      {running && (
        <div className={s.strip} role="status" aria-label="Search running" onClickCapture={ignoreRepeatClick}>
          <Spinner size="tiny" />
          <span className={s.cut} title={detail.step}>{`${detail.step} · ${detail.found} found`}</span>
          <Button size="small" icon={<Stop20Regular />} disabled={moved || !!busy} onClick={() => void act("stop")}>
            Stop
          </Button>
        </div>
      )}
      {detail.error && (
        <div className={o.row} role="alert">
          <span className={detail.status === "failed" ? o.error : o.warn}>{detail.error}</span>
          {detail.status === "failed" && /model|key|credit|Settings/i.test(detail.error) && (
            <Button size="small" onClick={openSettings}>
              AI settings
            </Button>
          )}
        </div>
      )}
      {result && (
        <section className={o.card} aria-label="Added">
          <div className={o.row}>
            <strong>{`${result.added} added`}</strong>
            {result.skipped.length > 0 && <span className={o.warn}>{`${result.skipped.length} skipped`}</span>}
            <span className={o.grow} />
            <Button size="small" appearance="subtle" aria-label="Close" icon={<Dismiss16Regular />} onClick={() => addResults.set(searchId, undefined)} />
          </div>
          {result.skipped.map((x) => (
            <span key={x.id} className={o.warn}>
              {`${x.company || "Result"}: ${x.reason}`}
            </span>
          ))}
        </section>
      )}

      {candidates.length > 0 && (
        <div className={o.row} onClickCapture={ignoreRepeatClick}>
          <div className={o.row} role="group" aria-label="Show">
            <ToggleButton size="small" shape="circular" checked={!readyOnly} onClick={() => setReadyOnly(false)}>
              {`All ${candidates.length}`}
            </ToggleButton>
            <ToggleButton size="small" shape="circular" checked={readyOnly} onClick={() => setReadyOnly(true)}>
              {`Ready ${ready.length}`}
            </ToggleButton>
          </div>
          <span className={o.grow} />
          <Button icon={<Delete20Regular />} disabled={moved || !!busy || !picked.length} onClick={() => void act("dismiss")}>
            {picked.length ? `Dismiss ${picked.length}` : "Dismiss"}
          </Button>
          <Button appearance="primary" icon={<Add20Regular />} disabled={moved || !!busy || !picked.length} onClick={() => setAdding(true)}>
            {picked.length ? `Add ${picked.length} ${picked.length === 1 ? "lead" : "leads"}` : "Add leads"}
          </Button>
        </div>
      )}

      {shown.length ? (
        <div className={s.box} onClickCapture={ignoreRepeatClick}>
          <Table aria-label="Results">
            <TableHeader>
              <TableRow>
                <TableHeaderCell className={s.tick}>
                  <Checkbox
                    aria-label="Select all"
                    disabled={!ready.length}
                    checked={picked.length && picked.length === ready.length ? true : picked.length ? "mixed" : false}
                    onChange={(_, d) => setTicks(new Set(d.checked === true ? ready.map((c) => c.id) : []))}
                  />
                </TableHeaderCell>
                <TableHeaderCell>Company</TableHeaderCell>
                <TableHeaderCell>Email</TableHeaderCell>
                <TableHeaderCell className={s.state}>State</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((c) => (
                <CandidateRowView
                  key={c.id}
                  c={c}
                  ticked={ticks.has(c.id)}
                  busy={!!busy}
                  onRestore={() => void act("restore", c.id)}
                  onTick={(on) =>
                    setTicks((all) => {
                      const n = new Set(all);
                      if (on) n.add(c.id);
                      else n.delete(c.id);
                      return n;
                    })
                  }
                />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        !running && (
          <div className={s.box}>
            <div className={s.empty}>{readyOnly && candidates.length ? "None ready" : "Nothing found"}</div>
          </div>
        )
      )}

      {adding && <AddFoundDialog searchId={searchId} ids={picked} onAdded={added} onClose={() => setAdding(false)} />}
    </div>
  );
}
