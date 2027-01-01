import { Button } from "@fluentui/react-components";
import type { ActionCard, LeadSearchOptions } from "@growmos/shared";
import { useEffect, useState } from "react";
import { useCardStyles } from "../../components/cardStyles";
import { openPlugin } from "../../components/plugins";
import { localDate } from "../../time";
import type { CardExtra } from "../types";
import { usedLine } from "./FindLeadsDialog";
import { showFinder } from "./finderNav";
import { MeetingPreview, whenText } from "./meetingViews";

/** A meeting is shown as it will go out. */
function Meeting({ given }: { card: ActionCard; given: (name: string) => string }) {
  const meetingId = given("meeting_id");
  const [oldStart, setOldStart] = useState<string | null>(null);
  useEffect(() => {
    if (!meetingId) return;
    window.growmos.meetings.list().then(
      (l) => setOldStart(l.meetings.find((m) => m.id === meetingId)?.start ?? null),
      () => {},
    );
  }, [meetingId]);
  const start = localDate(given("start"));
  return (
    <MeetingPreview
      // A time the engine could not read stays as it was written.
      when={!given("start") ? "First free time" : start ? whenText(start.toISOString(), oldStart) : given("start")}
      from={given("from_account")}
      to={given("to")}
      link={given("link")}
      subject={given("subject")}
      body={given("body")}
      noticeSubject={given("notice_subject")}
      noticeBody={given("notice_body")}
    />
  );
}

/** A web search says what it may use before it is approved. */
function SearchCost({ card }: { card: ActionCard }) {
  const s = useCardStyles();
  const [options, setOptions] = useState<LeadSearchOptions | null>(null);
  useEffect(() => {
    // Kept live: another search ending, or a new day, changes what stands in the way.
    const read = () => window.growmos.finder.options().then(setOptions, () => {});
    void read();
    return window.growmos.outreach.onChanged(() => void read());
  }, [card.updatedAt]);
  if (!options) return null;
  return (
    <>
      <span className={s.muted}>{`At most ${options.maxAiCalls} AI calls · ${usedLine(options)}`}</span>
      {!options.available && options.reason !== card.blocked && <span className={s.warn}>{options.reason}</span>}
    </>
  );
}

/** The search an approved card started: the newest one with its words that began before the card was settled. */
async function openSearchOf(card: ActionCard) {
  const word = (name: string) => {
    const v = card.fields.find((f) => f.name === name)?.value;
    return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  };
  const list = await window.growmos.finder.list().catch(() => []);
  const match = list.find((x) => x.who === word("who") && x.where === word("where") && Date.parse(x.createdAt) <= Date.parse(card.updatedAt) + 5_000);
  showFinder({ searchId: match?.id ?? null });
  openPlugin("outreach", "leads");
}

function SeeResults({ card }: { card: ActionCard }) {
  const s = useCardStyles();
  return (
    <div className={s.row}>
      <Button size="small" onClick={() => void openSearchOf(card)}>
        See results
      </Button>
    </div>
  );
}

const meeting: CardExtra = { Preview: Meeting, hidden: ["time_in_text"] };

export const cards: Record<string, CardExtra> = {
  propose_meeting: meeting,
  propose_move_meeting: meeting,
  search_new_leads: { Notes: SearchCost, Done: SeeResults },
};
