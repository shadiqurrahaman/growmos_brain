import { Badge, makeStyles, Text } from "@fluentui/react-components";
import type { EmailDraft, MailAccount, MeetingList } from "@growmos/shared";
import { useCallback, useLayoutEffect, useState } from "react";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { errorText, useNotify } from "../../components/notify";
import { hashOf, useLatest } from "../../components/shared";
import type { ApprovalsProps } from "../types";
import { EmailSection } from "./EmailSection";
import { meetingDraftIds, openChanges, replacedChanges } from "./LeadMeetings";
import { changeKey, MeetingCard } from "./MeetingCard";
import { dirtyIds, dirtyMeetings, dismissedMeetings, drafts as typing, meetingForms } from "./store";
import { useOutreachLoad } from "./ui";

const useStyles = makeStyles({
  group: { display: "flex", flexDirection: "column", gap: "8px" },
  head: { display: "flex", alignItems: "center", gap: "8px" },
});

type Data = { drafts: EmailDraft[]; accounts: MailAccount[]; meetings: MeetingList };
const NOTHING: Data = { drafts: [], accounts: [], meetings: { meetings: [], changes: [] } };

/** Approvals: meetings, then emails. */
export function OutreachApprovals({ toasterId, above: start, onState }: ApprovalsProps) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [data, setData] = useState<Data | null>(null);
  const latest = useLatest();
  // Typed changes to an email that has left the list still need showing.
  const typed = !!typing.useSelect(dirtyIds);

  const load = useCallback(() => {
    const current = latest();
    Promise.all([window.growmos.outreach.drafts(), window.growmos.mail.accounts(), window.growmos.meetings.list()]).then(
      // An older read must not put an older email back on screen.
      ([drafts, accounts, meetings]) => current() && setData({ drafts, accounts, meetings }),
      (err: unknown) => {
        notify(errorText(err), "error");
        setData((prev) => prev ?? NOTHING);
      },
    );
  }, [notify]);
  useOutreachLoad(load);

  // Draws again when a proposal starts or stops holding typed changes, and when one is dismissed.
  const typedMeetings = !!meetingForms.useSelect(dirtyMeetings);
  dismissedMeetings.useSelect((all) => Object.keys(all).join());

  const waiting = data ? openChanges(data.meetings, dismissedMeetings.get()) : [];
  const replaced = replacedChanges(waiting);
  const meetings = [...waiting, ...replaced];
  // What is above each card, so one that moved is off for a moment.
  let top = hashOf(`${start}|meetings`);
  const meetingSlots = meetings.map((m) => {
    const slot = top;
    top = hashOf(`${top}|${changeKey(m)}`);
    return slot;
  });
  // The emails of a meeting show on its card, not again here; one that needs a new approval does.
  const covered = meetingDraftIds(waiting);
  const emails = (data?.drafts ?? []).filter((d) => !covered.has(d.id));
  const above = hashOf([top, ...emails.map((d) => `${d.id}|${d.status}|${d.revision}|${d.error}|${d.warning}`)].join());
  // Nothing at all is listed, emails in the queue included.
  const empty =
    !typed &&
    !typedMeetings &&
    meetings.length === 0 &&
    !(data?.drafts ?? []).some((d) => ["pending", "approved", "sending", "failed", "unknown"].includes(d.status));
  const loaded = data !== null;
  // Before paint: the cards below must be off from the moment they move.
  useLayoutEffect(() => {
    if (loaded) onState({ empty, above });
  }, [loaded, empty, above, onState]);

  if (!data) return null;
  return (
    <>
      {meetings.length > 0 && (
        <section className={s.group} aria-label="Meetings">
          <div className={s.head}>
            <Text weight="semibold">Meetings</Text>
            {waiting.some((m) => m.status === "proposed") && (
              <Badge appearance="tint" color="brand" shape="rounded">
                {waiting.filter((m) => m.status === "proposed").length}
              </Badge>
            )}
          </div>
          {meetings.map((m, i) => (
            <MeetingCard key={m.id} change={m} gone={replaced.includes(m)} accounts={data.accounts} toasterId={toasterId} slot={meetingSlots[i]} />
          ))}
        </section>
      )}
      <ErrorBoundary>
        <EmailSection drafts={emails} above={top} elsewhere={covered} accounts={data.accounts} toasterId={toasterId} />
      </ErrorBoundary>
    </>
  );
}
