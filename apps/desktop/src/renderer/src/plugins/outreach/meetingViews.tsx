import { Button, makeStyles, Tag, tokens } from "@fluentui/react-components";
import { ChevronDown16Regular, ChevronRight16Regular, Link16Regular } from "@fluentui/react-icons";
import { MEETING_LINK_MARKER } from "@growmos/shared";
import { Fragment, useState, type ReactNode } from "react";
import { formatWhen } from "../../time";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  meta: { display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", columnGap: "12px", rowGap: "2px", fontSize: "13px" },
  key: { color: tokens.colorNeutralForeground3 },
  val: { overflowWrap: "anywhere" },
  strong: { fontWeight: 600, overflowWrap: "anywhere" },
  first: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: "1" },
  toggle: { flex: "none" },
});

/** Mail text as plain text, with the place of the meeting link drawn as a chip. */
export function Marked({ text }: { text: string }) {
  return text.split(MEETING_LINK_MARKER).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <Tag size="extra-small" appearance="brand" icon={<Link16Regular />}>
          Meeting link
        </Tag>
      )}
      {part}
    </Fragment>
  ));
}

/** "3 Jan 10:00", or "3 Jan 10:00 → 5 Jan 11:00" for a move. */
export const whenText = (start: string, oldStart?: string | null) =>
  oldStart ? `${formatWhen(oldStart)} → ${formatWhen(start)}` : formatWhen(start);

/** Opens in the browser, and only an https address. */
export const openLink = (link: string) => {
  if (link.startsWith("https://")) window.open(link, "_blank");
};

/** Everything a meeting approval covers: the time, the mailbox and both emails. The notice starts folded. */
export function MeetingPreview({
  when,
  from,
  to,
  link,
  subject,
  body,
  noticeSubject,
  noticeBody,
}: {
  when: string;
  from: ReactNode;
  to: string;
  link?: string;
  subject: string;
  /** null = this email has its own card, so it is not repeated here. */
  body: string | null;
  noticeSubject: string;
  noticeBody: string | null;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const [notice, setNotice] = useState(false);
  const firstLine = (noticeBody ?? "").split("\n").find((l) => l.trim()) ?? "";
  return (
    <>
      <div className={c.meta}>
        <span className={c.key}>When</span>
        <span className={c.strong} aria-label="When">
          {when}
        </span>
        <span className={c.key}>To</span>
        <span className={c.val}>{to}</span>
        <span className={c.key}>From</span>
        <span className={c.val}>{from}</span>
        {link && (
          <>
            <span className={c.key}>Link</span>
            <span className={c.val}>{link}</span>
          </>
        )}
        {body !== null && (
          <>
            <span className={c.key}>Subject</span>
            <span className={c.strong}>{subject}</span>
          </>
        )}
      </div>
      {body !== null && (
        <div className={s.mail} tabIndex={0} role="group" aria-label="Email text">
          <Marked text={body} />
        </div>
      )}
      {noticeBody !== null && <div className={s.row} style={{ flexWrap: "nowrap" }}>
        <Button
          className={c.toggle}
          appearance="subtle"
          size="small"
          aria-expanded={notice}
          icon={notice ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
          onClick={() => setNotice(!notice)}
        >
          Your copy
        </Button>
        {!notice && <span className={`${s.muted} ${c.first}`}>{firstLine}</span>}
      </div>}
      {notice && noticeBody !== null && (
        <div className={s.mail} tabIndex={0} role="group" aria-label="Your copy">
          <strong>{noticeSubject}</strong>
          {"\n\n"}
          <Marked text={noticeBody} />
        </div>
      )}
    </>
  );
}
