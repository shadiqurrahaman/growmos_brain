import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Spinner, Textarea } from "@fluentui/react-components";
import type { LeadSearchOptions } from "@growmos/shared";
import { useCallback, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { finderForms } from "./store";
import { useOutreachLoad } from "./ui";
import { halfTyped, MOVED_MS, useLock } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

/** What a search may use, said before it starts. */
export const costLine = (o: LeadSearchOptions) => `At most ${o.maxAiCalls} AI calls. ${o.costNote}`;
export const usedLine = (o: LeadSearchOptions) => `${o.usedToday} of ${o.dailyLimit} today`;

const EMPTY = { who: "", where: "", count: "", wishes: "" };

export function FindLeadsDialog({ toasterId, openSettings, onClose }: { toasterId: string; openSettings: () => void; onClose: () => void }) {
  const s = useCardStyles();
  const notify = useNotify(toasterId);
  const form = finderForms.useOne("find") ?? EMPTY;
  const [options, setOptions] = useState<LeadSearchOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = useRef<HTMLInputElement | null>(null);
  const sending = useRef(false);
  // A double click on "Find leads" must not start a search.
  const locked = useLock(options ? "ready" : "loading", MOVED_MS, true);

  useOutreachLoad(
    useCallback(() => {
      window.growmos.finder
        .options()
        .then(setOptions)
        .catch((err: unknown) => setError(errorText(err)));
    }, []),
  );

  const set = (patch: Partial<typeof form>) => {
    finderForms.set("find", { ...form, ...patch });
    setError("");
  };
  const ready = !!form.who.trim() && !!form.where.trim() && !!options?.available;

  async function start() {
    if (sending.current || !ready || locked) return;
    if (halfTyped(count.current)) return setError("Finish the number, or clear it.");
    sending.current = true;
    setBusy(true);
    try {
      await window.growmos.finder.start({
        who: form.who,
        where: form.where,
        wishes: form.wishes,
        count: form.count.trim() ? Number(form.count) : undefined,
      });
      finderForms.set("find", undefined);
      notify("Searching");
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    } finally {
      sending.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: "520px" }} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>Find leads</DialogTitle>
          <DialogContent>
            <form
              id="find-leads"
              className={s.col}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void start();
              }}
            >
              <Field label="Who" required>
                <Input autoFocus maxLength={300} value={form.who} onChange={(_, d) => set({ who: d.value })} />
              </Field>
              <Field label="Where" required>
                <Input maxLength={200} value={form.where} onChange={(_, d) => set({ where: d.value })} />
              </Field>
              <Field label="How many">
                <Input
                  type="number"
                  input={{ ref: count }}
                  min={1}
                  max={options?.maxCount ?? 25}
                  placeholder={String(options?.defaultCount ?? 10)}
                  value={form.count}
                  onChange={(_, d) => set({ count: d.value })}
                />
              </Field>
              <Field label="Also">
                <Textarea rows={2} maxLength={500} value={form.wishes} onChange={(_, d) => set({ wishes: d.value })} />
              </Field>
              {options && (
                <div className={s.col} style={{ gap: "2px" }} role="group" aria-label="Cost">
                  <span className={s.muted}>{costLine(options)}</span>
                  <span className={s.muted}>{usedLine(options)}</span>
                </div>
              )}
              {options && !options.available && (
                <div className={s.row}>
                  <span className={s.warn}>{options.reason}</span>
                  {/Settings/.test(options.reason ?? "") && (
                    <Button
                      size="small"
                      onClick={() => {
                        onClose();
                        openSettings();
                      }}
                    >
                      Settings
                    </Button>
                  )}
                </div>
              )}
              {error && (
                <span className={s.error} role="alert">
                  {error}
                </span>
              )}
            </form>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button appearance="primary" type="submit" form="find-leads" icon={busy ? <Spinner size="tiny" /> : undefined} disabled={!ready || busy || locked}>
              Start
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
