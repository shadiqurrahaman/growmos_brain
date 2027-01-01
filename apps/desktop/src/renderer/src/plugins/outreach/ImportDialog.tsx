import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { ChevronLeft20Regular, ChevronRight20Regular } from "@fluentui/react-icons";
import type { LeadImportPreview, LeadImportResult } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { formatWhen } from "../../time";
import { useCardStyles } from "../../components/cardStyles";

/** A big file is drawn a page at a time; the ticks cover all of it. */
const PER_PAGE = 100;

const useStyles = makeStyles({
  surface: { width: "820px", maxWidth: "calc(100vw - 48px)" },
  scroll: { maxHeight: "calc(100vh - 280px)", overflow: "auto" },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: "13px",
    "& th": { textAlign: "left", padding: "4px 8px", position: "sticky", top: 0, background: "#ffffff", zIndex: 1 },
    "& td": { padding: "4px 8px", borderTop: `1px solid ${tokens.colorNeutralStroke3}`, verticalAlign: "top", overflowWrap: "anywhere" },
  },
  off: { color: "#605e5c" },
  about: {
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  } as never,
});

/** Preview with a tick per row; rows with a problem stay off, repeats start off. */
export function ImportDialog({ preview, onClose }: { preview: LeadImportPreview; onClose: () => void }) {
  const s = useCardStyles();
  const c = useStyles();
  const [ticked, setTicked] = useState(() => new Set(preview.rows.filter((r) => !r.problem && !r.duplicate).map((r) => r.row)));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<LeadImportResult | null>(null);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const done = useRef<HTMLButtonElement>(null);
  // The Import button is gone: the keyboard moves to the one that closes.
  useEffect(() => done.current?.focus(), [result]);
  const pages = Math.ceil(preview.rows.length / PER_PAGE);
  const times = preview.rows.some((r) => r.sendAt);
  const froms = preview.rows.some((r) => r.from);

  async function run() {
    if (busy || !ticked.size) return;
    setBusy(true);
    setError("");
    try {
      setResult(await window.growmos.leads.importCommit(preview.token, [...ticked]));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && !busy && onClose()}>
      <DialogSurface className={c.surface} aria-label="Import leads" onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>{result ? "Imported" : preview.fileName}</DialogTitle>
          <DialogContent className={s.col}>
            {result ? (
              <>
                <span role="status">{`${result.added} added${result.skipped.length ? `, ${result.skipped.length} skipped` : ""}`}</span>
                <div className={c.scroll}>
                  {result.skipped.map((x) => (
                    <div key={x.row} className={s.warn}>{`Row ${x.row}: ${x.reason}`}</div>
                  ))}
                </div>
              </>
            ) : (
              <>
                {preview.warnings.map((w) => (
                  <span key={w} className={s.warn}>
                    {w}
                  </span>
                ))}
                <div className={c.scroll}>
                  <table className={c.table}>
                    <thead>
                      <tr>
                        <th>
                          <span aria-label="Include" />
                        </th>
                        <th>Email</th>
                        <th>Name</th>
                        <th>About them</th>
                        {times && <th>Not before</th>}
                        {froms && <th>From</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map((r) => (
                        <tr key={r.row} className={r.problem ? c.off : undefined}>
                          <td>
                            <Checkbox
                              aria-label={`Row ${r.row}: ${r.email || "no email"}`}
                              checked={ticked.has(r.row)}
                              disabled={!!r.problem || busy}
                              onChange={(_, d) =>
                                setTicked((all) => {
                                  const next = new Set(all);
                                  if (d.checked === true) next.add(r.row);
                                  else next.delete(r.row);
                                  return next;
                                })
                              }
                            />
                          </td>
                          <td>
                            {r.email}
                            {(r.problem || r.duplicate) && <div className={r.problem ? s.error : s.warn}>{r.problem ?? r.duplicate}</div>}
                          </td>
                          <td>
                            {r.name}
                            {r.company && <div className={s.muted}>{r.company}</div>}
                          </td>
                          <td>
                            <span className={c.about}>{r.description}</span>
                          </td>
                          {times && <td>{r.sendAt ? formatWhen(r.sendAt) : ""}</td>}
                          {froms && <td>{r.from}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {pages > 1 && (
                  <div className={s.row}>
                    <span className={s.grow} />
                    <Button size="small" aria-label="Previous rows" icon={<ChevronLeft20Regular />} disabled={page === 0} onClick={() => setPage(page - 1)} />
                    <span className={s.muted}>{`${page + 1} / ${pages}`}</span>
                    <Button size="small" aria-label="Next rows" icon={<ChevronRight20Regular />} disabled={page >= pages - 1} onClick={() => setPage(page + 1)} />
                  </div>
                )}
              </>
            )}
            {error && (
              <span className={s.error} role="alert">
                {error}
              </span>
            )}
          </DialogContent>
          <DialogActions>
            {result ? (
              <Button ref={done} appearance="primary" onClick={onClose}>
                Done
              </Button>
            ) : (
              <>
                <Button disabled={busy} onClick={onClose}>
                  Cancel
                </Button>
                <Button appearance="primary" icon={busy ? <Spinner size="tiny" /> : undefined} disabled={!ticked.size || busy} onClick={() => void run()}>
                  {`Import ${ticked.size}`}
                </Button>
              </>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
