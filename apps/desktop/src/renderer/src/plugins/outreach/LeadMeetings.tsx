import { Badge, Button } from "@fluentui/react-components";
import { CalendarClock20Regular, Link20Regular } from "@fluentui/react-icons";
import type { LeadDetail, MailAccount, MeetingChange, MeetingList } from "@growmos/shared";
import { useState } from "react";
import { BookDialog } from "./BookDialog";
import { changeKey, MeetingCard } from "./MeetingCard";
import { openLink, whenText } from "./meetingViews";
import { dirtyMeetings, dismissedMeetings, isMeetingDirty, meetingForms } from "./store";
import { formatWhen } from "../../time";
import { hashOf } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

/** An email that was never sent stops mattering once the meeting is over or has been moved since. */
const superseded = (c: MeetingChange, list: MeetingList) =>
  Date.parse(c.end) <= Date.now() ||
  list.changes.some((o) => o.id !== c.id && o.leadId === c.leadId && o.status === "approved" && o.createdAt > c.createdAt) ||
  list.meetings.some((m) => m.id === c.meetingId && Date.parse(m.start) !== Date.parse(c.start));

/** Proposals and bookings that still have something to do. */
export const openChanges = (list: MeetingList, dismissed: Record<string, boolean>) =>
  list.changes.filter((c) => {
    if (c.status === "proposed") return true;
    if (c.status !== "approved") return false;
    const left = Object.values(c.parts).filter((p) => p.state !== "done" && p.state !== "none");
    if (left.every((p) => p.state === "not_sent")) return left.length > 0 && !dismissed[c.id] && !superseded(c, list);
    return true;
  });

/** What the owner typed into a proposal that has since been replaced, kept on screen. */
export const replacedChanges = (open: MeetingChange[], leadId?: string) =>
  Object.values(meetingForms.get())
    .filter((f) => isMeetingDirty(f) && (!leadId || f.base.leadId === leadId) && !open.some((c) => c.id === f.base.id))
    .map((f) => f.base);

/** The emails of approved meetings that show on the meeting's card (or in their own card inside it), not under Emails. */
export const meetingDraftIds = (open: MeetingChange[]) =>
  new Set(
    open
      .filter((c) => c.status === "approved")
      .flatMap((c) => [c.parts.lead, c.parts.owner])
      .flatMap((p) => (p.draftId && p.state !== "needs_approval" ? [p.draftId] : [])),
  );

/** The lead drawer: the coming meeting, what waits to be approved, and the history. */
export function LeadMeetings({
  lead,
  list,
  accounts,
  toasterId,
  slot,
}: {
  lead: LeadDetail;
  list: MeetingList;
  accounts: MailAccount[];
  toasterId: string;
  slot: string;
}) {
  const s = useCardStyles();
  const [booking, setBooking] = useState(false);
  const coming = list.meetings
    .filter((m) => m.status === "booked" && Date.parse(m.end) > Date.now())
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  // Draws again when a form starts or stops holding typed changes, and when one is dismissed.
  meetingForms.useSelect(dirtyMeetings);
  dismissedMeetings.useSelect((all) => Object.keys(all).join());
  const waiting = openChanges(list, dismissedMeetings.get());
  const replaced = replacedChanges(waiting, lead.id);
  const open = [...waiting, ...replaced];
  const history = list.changes.filter((c) => c.status === "approved" && c.parts.lead.draftId);
  const gone = list.meetings.filter((m) => m.status === "gone");
  const closed = lead.status === "stopped" || lead.status === "not_interested" || lead.blocked;

  return (
    <section className={s.col} aria-label="Meetings">
      {coming && (
        <div className={s.row} role="group" aria-label="Next meeting">
          <CalendarClock20Regular />
          <strong>{formatWhen(coming.start)}</strong>
          {coming.inCalendar && (
            <Badge appearance="tint" color="success" shape="rounded">
              In your calendar
            </Badge>
          )}
          <span className={s.grow} />
          {coming.link.startsWith("https://") && (
            <Button size="small" icon={<Link20Regular />} onClick={() => openLink(coming.link)}>
              Open link
            </Button>
          )}
          {!closed && (
            <Button size="small" onClick={() => setBooking(true)}>
              Move
            </Button>
          )}
        </div>
      )}
      {!coming && !closed && (
        <div className={s.row}>
          <Button icon={<CalendarClock20Regular />} onClick={() => setBooking(true)}>
            Book a meeting
          </Button>
        </div>
      )}
      {open.map((c, i) => (
        <MeetingCard
          key={c.id}
          change={c}
          accounts={accounts}
          toasterId={toasterId}
          gone={replaced.includes(c)}
          slot={hashOf([slot, coming?.start, ...open.slice(0, i).map(changeKey)].join("|"))}
        />
      ))}
      {(history.length > 0 || gone.length > 0) && (
        <ul aria-label="Meeting history" style={{ margin: 0, padding: 0, listStyle: "none" }}>
          {history.map((c) => (
            <li key={c.id} className={s.muted}>
              {`${c.kind === "move" ? "Moved" : "Booked"} ${whenText(c.start, c.oldStart)}${c.decidedAt ? ` · ${formatWhen(c.decidedAt)}` : ""}`}
            </li>
          ))}
          {gone.map((m) => (
            <li key={m.id} className={s.muted}>{`Deleted in calendar ${formatWhen(m.start)}`}</li>
          ))}
        </ul>
      )}
      {booking && (
        <BookDialog
          leadId={lead.id}
          meeting={coming}
          accounts={accounts}
          accountId={lead.accountId}
          toasterId={toasterId}
          onClose={() => setBooking(false)}
        />
      )}
    </section>
  );
}
