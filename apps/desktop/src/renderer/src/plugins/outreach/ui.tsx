import { Badge, type BadgeProps } from "@fluentui/react-components";
import type { DraftKind, LeadStatus, ReplyIntent } from "@growmos/shared";
import { useEffect } from "react";

export const KIND_LABEL: Record<DraftKind, string> = { first: "First email", reply: "Reply", followup: "Follow-up", meeting: "Meeting" };

export const LEAD_STATUS: Record<LeadStatus, { label: string; color: BadgeProps["color"] }> = {
  scheduled: { label: "Scheduled", color: "informative" },
  sending: { label: "Sending", color: "brand" },
  sent: { label: "Contacted", color: "brand" },
  replied: { label: "Replied", color: "success" },
  meeting_booked: { label: "Meeting", color: "success" },
  not_interested: { label: "Not interested", color: "subtle" },
  failed: { label: "Failed", color: "danger" },
  stopped: { label: "Stopped", color: "subtle" },
};

export function LeadStatusChip({ status }: { status: LeadStatus }) {
  const st = LEAD_STATUS[status];
  return (
    <Badge appearance="tint" color={st.color} shape="rounded">
      {st.label}
    </Badge>
  );
}

export const INTENT_LABEL: Record<ReplyIntent, string> = {
  meeting: "Wants to meet",
  question: "Question",
  not_interested: "Not interested",
  auto_reply: "Auto reply",
  bounce: "Bounced",
  other: "Reply",
};

/** Runs `load` once and again whenever leads, emails, mailboxes or cards change. */
export function useOutreachLoad(load: () => void) {
  useEffect(() => {
    load();
    return window.growmos.outreach.onChanged(() => load());
  }, [load]);
}
