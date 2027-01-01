import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  Select,
  Spinner,
  ToggleButton,
} from "@fluentui/react-components";
import type { MailAccount, Meeting, MeetingSlot } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { openConnect } from "./connect";
import { formatWhen } from "../../time";
import { halfTyped } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  surface: { width: "560px", maxWidth: "calc(100vw - 48px)" },
  slots: { maxHeight: "180px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "8px", padding: "2px" },
});

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** Pick a time to book or move to. It only makes a proposal: nothing is sent from here. */
export function BookDialog({
  leadId,
  meeting,
  accounts,
  accountId: preferred,
  toasterId,
  onClose,
}: {
  leadId: string;
  /** Set for a move. */
  meeting?: Meeting;
  accounts: MailAccount[];
  accountId: string | null;
  toasterId: string;
  onClose: () => void;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const usable = accounts.filter((a) => a.status === "ok");
  const [slots, setSlots] = useState<MeetingSlot[] | null>(null);
  const [slot, setSlot] = useState("");
  const [own, setOwn] = useState("");
  const [link, setLink] = useState("");
  // The lead's own mailbox needing a sign-in is no reason to pick another one for them.
  // A lead without one goes by the default mailbox, so the same holds for that.
  const wanted = preferred ?? accounts.find((a) => a.isDefault)?.id;
  const broken = accounts.find((a) => a.id === wanted && a.status !== "ok");
  const [picked, setAccountId] = useState("");
  const accountId = picked || (broken ? "" : ((usable.find((a) => a.id === preferred) ?? usable.find((a) => a.isDefault) ?? usable[0])?.id ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const time = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    window.growmos.meetings
      .slots(leadId)
      .then(setSlots)
      .catch((err: unknown) => {
        setSlots([]);
        setError(errorText(err));
      });
  }, [leadId]);

  const start = slot || own;

  async function prepare() {
    if (busy || !start || (broken && !accountId)) return;
    // A date still being typed would be passed over for the chosen time.
    if (halfTyped(time.current)) return setError("Finish the time, or clear it.");
    setBusy(true);
    setError("");
    try {
      const input = { start, link: link.trim() || undefined, accountId: accountId || undefined };
      if (meeting) await window.growmos.meetings.move({ ...input, meetingId: meeting.id });
      else await window.growmos.meetings.propose({ ...input, leadId });
      pingWaiting();
      notify("Ready to approve");
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const days = [...new Set((slots ?? []).map((x) => day(x.start)))];

  return (
    // A click outside must not throw the typing away.
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && !busy && onClose()}>
      <DialogSurface className={c.surface} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>{meeting ? "Move meeting" : "Book a meeting"}</DialogTitle>
          <DialogContent>
            <form
              id="book-meeting"
              className={s.col}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void prepare();
              }}
            >
              {meeting && <span className={s.muted}>{`Now ${formatWhen(meeting.start)}`}</span>}
              {slots === null ? (
                <Spinner size="small" label="Looking for free times" />
              ) : slots.length === 0 ? (
                <span className={s.muted}>No free times</span>
              ) : (
                <div className={c.slots} role="group" aria-label="Free times">
                  {days.map((d) => (
                    <div key={d} className={s.row} role="group" aria-label={d}>
                      <span className={s.label} style={{ width: "80px" }}>
                        {d}
                      </span>
                      {slots
                        .filter((x) => day(x.start) === d)
                        .map((x) => (
                          <ToggleButton
                            key={x.start}
                            size="small"
                            shape="circular"
                            appearance={slot === x.start ? "primary" : "secondary"}
                            checked={slot === x.start}
                            aria-label={formatWhen(x.start)}
                            onClick={() => {
                              setSlot(x.start);
                              setOwn("");
                            }}
                          >
                            {new Date(x.start).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                          </ToggleButton>
                        ))}
                    </div>
                  ))}
                </div>
              )}
              <Field label="Or another time">
                <Input
                  type="datetime-local"
                  input={{ ref: time }}
                  value={own}
                  onChange={(_, d) => {
                    setOwn(d.value);
                    setSlot("");
                  }}
                />
              </Field>
              <Field label="Your own meeting link">
                <Input type="url" placeholder="https://" maxLength={500} value={link} onChange={(_, d) => setLink(d.value)} />
              </Field>
              <Field label="From">
                <Select value={accountId} onChange={(_, d) => setAccountId(d.value)}>
                  {broken && !picked && <option value="">{`Needs reconnect: ${broken.email}`}</option>}
                  {!broken && !usable.length && <option value="">No mailbox</option>}
                  {usable.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.email}
                    </option>
                  ))}
                </Select>
              </Field>
              {broken && !accountId && (
                <div className={s.row}>
                  <Button size="small" appearance="primary" onClick={() => openConnect(broken)}>
                    Reconnect
                  </Button>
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
            <Button appearance="primary" type="submit" form="book-meeting" icon={busy ? <Spinner size="tiny" /> : undefined} disabled={!start || busy || (!!broken && !accountId)}>
              Prepare
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
