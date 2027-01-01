import { Button, Checkbox, Field, Input, makeStyles, Radio, RadioGroup, Select, Text } from "@fluentui/react-components";
import type { MailAccount, MailSignInOptions, MeetingMode, MeetingSettings as Settings } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { openConnect } from "./connect";
import { settingsForm } from "./store";
import { useOutreachLoad } from "./ui";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: "10px", "& .fui-Input": { minWidth: 0 } },
});

const DAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
] as const;

const NUMBERS = [
  ["minutes", "Length (min)"],
  ["startHour", "From (hour)"],
  ["endHour", "To (hour)"],
  ["noticeHours", "Notice (hours)"],
  ["daysAhead", "Days ahead"],
] as const;

export type SettingsForm = {
  mode: MeetingMode;
  bookingLink: string;
  calendarAccountId: string;
  workDays: number[];
} & Record<(typeof NUMBERS)[number][0], string>;

const toForm = (x: Settings): SettingsForm => ({
  mode: x.mode,
  bookingLink: x.bookingLink,
  calendarAccountId: x.calendarAccountId ?? "",
  workDays: x.workDays,
  minutes: String(x.minutes),
  startHour: String(x.startHour),
  endHour: String(x.endHour),
  noticeHours: String(x.noticeHours),
  daysAhead: String(x.daysAhead),
});

/** Settings > Email > Meetings. */
export function MeetingSettings({ accounts, toasterId }: { accounts: MailAccount[]; toasterId: string }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const [saved, setSaved] = useState<Settings | null>(null);
  // Typed and not saved yet: kept when the page changes.
  const typed = settingsForm.useOne("meetings");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Which sign-ins this build has; null until asked.
  const [signIns, setSignIns] = useState<MailSignInOptions | null>(null);
  useEffect(() => void window.growmos.mail.signInOptions().then(setSignIns, () => {}), []);

  const load = useCallback(() => {
    window.growmos.meetings
      .settings()
      .then(setSaved)
      .catch((err: unknown) => setError(errorText(err)));
  }, []);
  useOutreachLoad(load);

  if (!saved) return error ? <span className={s.error}>{error}</span> : null;
  const form = typed ?? toForm(saved);
  const set = (patch: Partial<SettingsForm>) => {
    setError("");
    settingsForm.set("meetings", { ...form, ...patch });
  };
  const calendars = accounts.filter((a) => a.provider === "gmail" || a.provider === "outlook");
  const account = calendars.find((a) => a.id === form.calendarAccountId);
  const canSignIn = signIns && (account?.provider === "outlook" ? signIns.microsoft : signIns.google);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    const was = toForm(saved!);
    try {
      const patch = {
        ...(form.mode !== was.mode ? { mode: form.mode } : {}),
        // Only what is on screen: the link field shows with "Booking link".
        ...(form.mode === "link" && form.bookingLink !== was.bookingLink ? { bookingLink: form.bookingLink } : {}),
        ...(form.calendarAccountId !== was.calendarAccountId ? { calendarAccountId: form.calendarAccountId || null } : {}),
        ...(form.workDays.join() !== was.workDays.join() ? { workDays: form.workDays } : {}),
        ...Object.fromEntries(NUMBERS.filter(([k]) => form[k] !== was[k]).map(([k]) => [k, form[k].trim() ? Number(form[k]) : Number.NaN])),
      };
      setSaved(await window.growmos.meetings.setSettings(patch));
      settingsForm.set("meetings", undefined);
      notify("Saved");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className={s.col}
      aria-label="Meetings"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Text weight="semibold">Meetings</Text>
      <RadioGroup layout="horizontal" aria-label="Meeting requests" value={form.mode} onChange={(_, d) => set({ mode: d.value as MeetingMode })}>
        <Radio value="ask" label="Ask me" />
        <Radio value="link" label="Booking link" />
        <Radio value="calendar" label="My calendar" />
      </RadioGroup>
      {form.mode === "link" && (
        <Field label="Booking link">
          <Input type="url" placeholder="https://" maxLength={500} value={form.bookingLink} onChange={(_, d) => set({ bookingLink: d.value })} />
        </Field>
      )}
      {form.mode === "calendar" && (
        <>
          {calendars.length === 0 ? (
            <div className={s.row}>
              <span className={s.muted}>Needs a Gmail or Outlook mailbox</span>
              <Button size="small" onClick={() => openConnect()}>
                Connect
              </Button>
            </div>
          ) : (
            <Field label="Calendar of">
              <Select value={form.calendarAccountId} onChange={(_, d) => set({ calendarAccountId: d.value })}>
                <option value="">Choose</option>
                {calendars.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.email}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {account && signIns && (!account.calendar || account.status !== "ok") && (
            <div className={s.row}>
              <span className={s.warn}>{canSignIn ? "Sign in again to use the calendar" : "Not available yet"}</span>
              {canSignIn && (
                <Button size="small" appearance="primary" onClick={() => openConnect(account, true)}>
                  Sign in
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {form.mode === "calendar" && saved.calendarProblem && !typed && <span className={s.warn}>{saved.calendarProblem}</span>}
      <div className={c.grid}>
        {NUMBERS.map(([key, label]) => (
          <Field key={key} label={label}>
            <Input type="number" value={form[key]} onChange={(_, d) => set({ [key]: d.value })} />
          </Field>
        ))}
      </div>
      <div className={s.row} role="group" aria-label="Working days">
        {DAYS.map(([n, label]) => (
          <Checkbox
            key={n}
            label={label}
            checked={form.workDays.includes(n)}
            onChange={(_, d) => set({ workDays: d.checked === true ? [...form.workDays, n].sort() : form.workDays.filter((x) => x !== n) })}
          />
        ))}
      </div>
      {error && (
        <span className={s.error} role="alert">
          {error}
        </span>
      )}
      <div className={s.row}>
        <Button appearance="primary" type="submit" disabled={!typed || busy}>
          Save meetings
        </Button>
        {typed && (
          <Button
            appearance="subtle"
            disabled={busy}
            onClick={() => {
              settingsForm.set("meetings", undefined);
              setError("");
            }}
          >
            Discard
          </Button>
        )}
      </div>
    </form>
  );
}
