import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  Radio,
  RadioGroup,
  Spinner,
} from "@fluentui/react-components";
import type { DraftRef, DraftResult } from "@growmos/shared";
import { useState } from "react";
import { errorText } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { isFuture, toLocalInput } from "../../time";
import { useCardStyles } from "../../components/cardStyles";

/** Now, or a date and time, for one or several emails. `items` carry the revisions that were on screen. */
export function SendTimeDialog({
  items,
  current,
  onClose,
  onResults,
}: {
  items: DraftRef[];
  /** The send time of a single email, to start from. */
  current?: string;
  onClose: () => void;
  onResults: (results: DraftResult[]) => void;
}) {
  const s = useCardStyles();
  const later0 = current && isFuture(current) ? toLocalInput(current) : "";
  // Several emails: nothing is chosen for the owner.
  const [mode, setMode] = useState(items.length > 1 ? "" : later0 ? "at" : "now");
  const [at, setAt] = useState(later0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      // "" means "now": only the radio button can say that.
      const results = await window.growmos.outreach.reschedule(items, mode === "now" ? "" : at);
      onResults(results);
      if (results.every((r) => !r.ok)) setError(results[0]?.error ?? "Nothing was changed.");
      else onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: "400px" }} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>{items.length > 1 ? `Send time (${items.length})` : "Send time"}</DialogTitle>
          <DialogContent className={s.col}>
            <RadioGroup aria-label="When" value={mode} onChange={(_, d) => setMode(d.value)}>
              <Radio value="now" label="Now" />
              <Radio value="at" label="Later" />
            </RadioGroup>
            {mode === "at" && <Input type="datetime-local" aria-label="Date and time" value={at} onChange={(_, d) => setAt(d.value)} />}
            {error && (
              <span className={s.error} role="alert">
                {error}
              </span>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              appearance="primary"
              icon={busy ? <Spinner size="tiny" /> : undefined}
              disabledFocusable={busy || !mode || (mode === "at" && !at)}
              onClick={() => mode && !(mode === "at" && !at) && void save()}
            >
              Set time
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
