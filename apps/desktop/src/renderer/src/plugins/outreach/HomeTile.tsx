import { CalendarClock24Regular } from "@fluentui/react-icons";
import type { Meeting } from "@growmos/shared";
import { useCallback, useState } from "react";
import { openPlugin } from "../../components/plugins";
import { Tile } from "../../components/Tile";
import { formatWhen } from "../../time";
import { showFinder } from "./finderNav";
import { useOutreachLoad } from "./ui";

/** The next meeting; opens Leads. */
export function NextMeeting() {
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const load = useCallback(() => {
    window.growmos.meetings.list().then(
      (l) => setMeeting(l.meetings[0] ?? null),
      (err: unknown) => console.error("Could not read meetings:", err),
    );
  }, []);
  useOutreachLoad(load);
  if (!meeting) return null;
  return (
    <Tile
      icon={<CalendarClock24Regular />}
      label={`Next meeting: ${meeting.leadName || meeting.leadEmail}`}
      value={formatWhen(meeting.start)}
      onClick={() => {
        showFinder(null);
        openPlugin("outreach", "leads");
      }}
    />
  );
}
