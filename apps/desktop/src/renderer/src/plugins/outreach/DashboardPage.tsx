import { Badge, Button, Link, makeStyles, mergeClasses, Spinner, ToggleButton, tokens } from "@fluentui/react-components";
import {
  ArrowDown16Regular,
  ArrowReply20Regular,
  ArrowUp16Regular,
  ArrowUpload20Regular,
  CalendarLtr20Regular,
  CheckmarkCircle20Filled,
  Clock20Regular,
  Compose20Regular,
  Edit20Regular,
  Mail20Regular,
  Send20Regular,
  Warning20Regular,
} from "@fluentui/react-icons";
import type { DashboardComing, DashboardEvent, DashboardMetric, DashboardRange, LeadImportPreview, OutreachDashboard, ReplyIntent } from "@growmos/shared";
import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { useCardStyles } from "../../components/cardStyles";
import { errorText, useNotify } from "../../components/notify";
import { openApprovals, openPlugin } from "../../components/plugins";
import { useLatest } from "../../components/shared";
import { formatWhen, isFuture, timeAgo } from "../../time";
import { ActivityChart, FUNNEL, SERIES, TRACK, Trend } from "./charts";
import { ComposeDialog } from "./ComposeDialog";
import { openConnect } from "./connect";
import { showFinder } from "./finderNav";
import { ImportDialog } from "./ImportDialog";
import { LeadDrawer } from "./LeadDrawer";
import { StatusStrip } from "./StatusStrip";
import { INTENT_LABEL, useOutreachLoad } from "./ui";

const RANGES: { id: DashboardRange; label: string }[] = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "all", label: "All time" },
];
const TYPES: ReplyIntent[] = ["question", "meeting", "not_interested", "other", "auto_reply"];

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "1240px" },
  hidden: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)", margin: 0 },
  chipOn: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, ":hover": { background: "#ebf3fc", color: "#0f548c" } },
  old: { opacity: 0.6 },
  tiles: { display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: "16px", "@media (max-width: 1240px)": { gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" } },
  two: { display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: "16px", "@media (max-width: 1000px)": { gridTemplateColumns: "minmax(0, 1fr)" } },
  three: { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "16px", "@media (max-width: 1100px)": { gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" } },
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow2,
    padding: "16px 18px",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  tile: { gap: "4px" },
  attention: { background: "#d6e6fb", color: "#0c3b5e", border: "1px solid #d6e6fb", boxShadow: "none" },
  label: { display: "flex", alignItems: "center", gap: "8px", fontWeight: 600, color: tokens.colorNeutralForeground2, "& svg": { color: "#0f6cbd", flexShrink: 0 } },
  inherit: { color: "inherit", "& svg": { color: "inherit" } },
  value: { fontSize: "32px", lineHeight: "40px", fontWeight: 600 },
  of: { fontSize: "15px", fontWeight: 400, color: tokens.colorNeutralForeground3 },
  foot: { display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: "8px", minHeight: "36px", marginTop: "auto" },
  small: { fontSize: "12px", lineHeight: "16px", color: tokens.colorNeutralForeground3 },
  change: { display: "flex", alignItems: "center", gap: "2px", fontSize: "13px", fontWeight: 600, color: tokens.colorNeutralForeground3 },
  up: { color: "#0e700e" },
  head: { display: "flex", alignItems: "center", gap: "12px", minHeight: "24px" },
  title: { margin: 0, fontSize: "16px", fontWeight: 600 },
  legend: { display: "flex", alignItems: "center", gap: "6px", fontSize: "13px" },
  swatch: { width: "12px", height: "12px", borderRadius: "3px" },
  bars: { display: "grid", gridTemplateColumns: "max-content minmax(0, 1fr)", columnGap: "14px", rowGap: "12px", alignItems: "center" },
  name: { display: "flex", flexDirection: "column" },
  track: { display: "flex", alignItems: "center", gap: "8px", fontWeight: 600, fontVariantNumeric: "tabular-nums" },
  bar: { height: "20px", borderRadius: "0 4px 4px 0" },
  list: { display: "flex", flexDirection: "column", margin: 0, padding: 0, listStyle: "none" },
  item: { display: "flex", alignItems: "center", gap: "12px", padding: "10px 0", ":not(:first-child)": { borderTop: `1px solid ${tokens.colorNeutralStroke3}` } },
  round: { width: "36px", height: "36px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, background: "#edebe9", color: "#3b3a39" },
  blue: { background: "#d6e6fb", color: "#0c3b5e" },
  green: { background: "#d3f0d3", color: "#0b5a08" },
  purple: { background: "#e9e0f7", color: "#4b2a80" },
  red: { background: "#fbd9db", color: "#8a1013" },
  words: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "flex-start" },
  who: { fontWeight: 600, color: tokens.colorNeutralForeground1, textAlign: "left", overflowWrap: "anywhere" },
  cut: { maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "13px", color: tokens.colorNeutralForeground3 },
  box: { display: "flex", flexDirection: "column", gap: "6px" },
  mail: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 },
  meter: { height: "8px", borderRadius: "4px", background: TRACK, overflow: "hidden" },
  fill: { height: "100%", borderRadius: "4px", background: SERIES.sent },
  ok: { color: "#0e700e", flexShrink: 0 },
  bad: { color: "#a4262c", flexShrink: 0 },
  empty: { flex: 1, minHeight: "96px", display: "flex", alignItems: "center", justifyContent: "center", color: tokens.colorNeutralForeground3 },
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const percent = (part: number, whole: number) => `${whole ? Math.round((1000 * part) / whole) / 10 : 0}%`;

const EVENT: Record<DashboardEvent["kind"], { icon: ReactElement; tone: "blue" | "green" | "purple" | "red"; title: (who: string) => string }> = {
  received: { icon: <ArrowReply20Regular />, tone: "purple", title: (who) => `${who} replied` },
  bounce: { icon: <Warning20Regular />, tone: "red", title: (who) => `${who} can't be reached` },
  first: { icon: <Send20Regular />, tone: "blue", title: (who) => `First email to ${who}` },
  followup: { icon: <Send20Regular />, tone: "blue", title: (who) => `Follow-up to ${who}` },
  reply: { icon: <Send20Regular />, tone: "blue", title: (who) => `Reply to ${who}` },
  meeting: { icon: <CalendarLtr20Regular />, tone: "green", title: (who) => `Meeting booked with ${who}` },
  failed: { icon: <Warning20Regular />, tone: "red", title: (who) => `Not sent to ${who}` },
};

const COMING: Record<DashboardComing["kind"], { icon: ReactElement; tone: "blue" | "green" | ""; title: (c: DashboardComing) => string }> = {
  meeting: { icon: <CalendarLtr20Regular />, tone: "green", title: (c) => `Meeting with ${c.who}` },
  email: { icon: <Send20Regular />, tone: "blue", title: (c) => `${plural(c.count, "approved email")}` },
  followup: { icon: <Clock20Regular />, tone: "", title: (c) => plural(c.count, "follow-up") },
};

/** The plugin's start: five main numbers, then activity, pipeline, replies, what is next, mailboxes and the latest events. */
export function DashboardPage({ toasterId }: { toasterId: string }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const latest = useLatest();
  const [range, setRange] = useState<DashboardRange>("30");
  const [data, setData] = useState<OutreachDashboard | null>(null);
  const [failed, setFailed] = useState("");
  const [lead, setLead] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState<LeadImportPreview | null>(null);

  const load = useCallback(() => {
    const current = latest();
    window.growmos.outreach
      .dashboard(range)
      .then((d) => {
        if (!current()) return;
        setData(d);
        setFailed("");
      })
      .catch((err: unknown) => current() && setFailed(errorText(err)));
  }, [range]);
  useOutreachLoad(load);
  // "5 min ago" and today's bar go on by themselves.
  useEffect(() => {
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const importFile = async () => {
    try {
      const preview = await window.growmos.leads.importPreview();
      if (preview) setImporting(preview);
    } catch (err) {
      notify(errorText(err), "error");
    }
  };

  if (!data)
    return failed ? (
      <div className={s.row} role="alert">
        <span className={s.error}>{failed}</span>
        <Button size="small" onClick={load}>
          Try again
        </Button>
      </div>
    ) : (
      <Spinner size="small" />
    );

  const { waiting, pipeline: p } = data;
  const period = data.range === "all" ? "" : `vs ${data.range} days before`;
  const scope = RANGES.find((r) => r.id === data.range)!.label;

  const tile = (icon: ReactElement, label: string, m: DashboardMetric, value: string, more: { of?: string; sub?: string; points?: boolean } = {}) => (
    <section className={mergeClasses(c.card, c.tile)} aria-label={label}>
      <div className={c.label}>
        {icon}
        {label}
      </div>
      <div className={c.value}>
        {value} {more.of && <span className={c.of}>{more.of}</span>}
      </div>
      <div className={c.foot}>
        <div>
          {m.change !== null && (
            <div className={mergeClasses(c.change, m.change > 0 && c.up)} title={period}>
              {m.change > 0 ? <ArrowUp16Regular /> : m.change < 0 ? <ArrowDown16Regular /> : null}
              {m.change === 0 ? "No change" : `${m.change > 0 ? "+" : "−"}${Math.abs(m.change).toLocaleString("en")}${more.points ? " pts" : ""}`}
            </div>
          )}
          <div className={c.small}>{more.sub ?? period}</div>
        </div>
        <Trend values={m.trend} />
      </div>
    </section>
  );
  const card = (title: string, body: ReactNode, side?: ReactNode) => (
    <section className={c.card} aria-label={title}>
      <div className={c.head}>
        <h3 className={c.title}>{title}</h3>
        <span className={s.grow} />
        {side}
      </div>
      {body}
    </section>
  );
  const bars = (rows: { name: string; sub?: string; value: number; color: string }[], max: number) => (
    <div className={c.bars}>
      {rows.map((r) => (
        <div key={r.name} style={{ display: "contents" }}>
          <div className={c.name}>
            <span>{r.name}</span>
            {r.sub && <span className={c.small}>{r.sub}</span>}
          </div>
          <div className={c.track}>
            {r.value > 0 && <div className={c.bar} style={{ width: `${Math.max(1, (80 * r.value) / max)}%`, background: r.color }} />}
            {r.value.toLocaleString("en")}
          </div>
        </div>
      ))}
    </div>
  );
  const empty = (text: string) => <div className={c.empty}>{text}</div>;
  const replies = TYPES.reduce((n, t) => n + data.replyTypes[t], 0);
  const sent = data.activity.points.reduce((n, x) => n + x.sent, 0);
  const received = data.activity.points.reduce((n, x) => n + x.replies, 0);
  const rest = [p.notEmailed && `${p.notEmailed} not emailed`, p.failed && `${p.failed} failed`, p.stopped && `${p.stopped} stopped`].filter(Boolean).join(" · ");
  const waitingFor = [
    waiting.first && plural(waiting.first, "first email"),
    waiting.reply && plural(waiting.reply, "reply", "replies"),
    waiting.followup && plural(waiting.followup, "follow-up"),
    waiting.meeting && plural(waiting.meeting, "meeting"),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className={c.page}>
      <div className={s.row}>
        <h2 className={c.hidden}>Dashboard</h2>
        <div className={s.row} role="group" aria-label="Time">
          {RANGES.map((r) => (
            <ToggleButton key={r.id} size="small" shape="circular" className={range === r.id ? c.chipOn : undefined} checked={range === r.id} onClick={() => setRange(r.id)}>
              {r.label}
            </ToggleButton>
          ))}
        </div>
        <span className={s.grow} />
        <Button icon={<ArrowUpload20Regular />} onClick={() => void importFile()}>
          Import
        </Button>
        <Button appearance="primary" icon={<Compose20Regular />} onClick={() => setAdding(true)}>
          New email
        </Button>
      </div>

      <StatusStrip active={data.active} paused={data.paused} accounts={data.accounts} toasterId={toasterId} />

      <div className={mergeClasses(c.page, data.range !== range && c.old)}>
        <div className={c.tiles}>
          {tile(<Send20Regular />, "Leads contacted", data.contacted, data.contacted.value.toLocaleString("en"), { of: `of ${data.leads.toLocaleString("en")}` })}
          {tile(<Mail20Regular />, "Emails sent", data.sent, data.sent.value.toLocaleString("en"))}
          {tile(<ArrowReply20Regular />, "Reply rate", data.replyRate, `${data.replyRate.value}%`, { sub: `${data.replied} of ${data.contacted.value} replied`, points: true })}
          {tile(<CalendarLtr20Regular />, "Meetings booked", data.meetings, data.meetings.value.toLocaleString("en"))}
          <section className={mergeClasses(c.card, c.tile, c.attention)} aria-label="Waiting for you">
            <div className={mergeClasses(c.label, c.inherit)}>
              <Edit20Regular />
              Waiting for you
            </div>
            <div className={c.value}>{waiting.total.toLocaleString("en")}</div>
            <div className={c.foot}>
              <span className={mergeClasses(c.small, c.inherit)}>{waiting.total ? waitingFor : "All done"}</span>
              {waiting.total > 0 && (
                <Button size="small" appearance="primary" shape="circular" onClick={openApprovals}>
                  Review
                </Button>
              )}
            </div>
          </section>
        </div>

        <div className={c.two}>
          {card(
            "Email activity",
            sent + received === 0 ? empty("No emails yet") : <ActivityChart key={data.range} data={data.activity} />,
            <>
              <span className={c.legend}>
                <span className={c.swatch} style={{ background: SERIES.sent }} />
                {`Sent ${sent.toLocaleString("en")}`}
              </span>
              <span className={c.legend}>
                <span className={c.swatch} style={{ background: SERIES.replies }} />
                {`Replies ${received.toLocaleString("en")}`}
              </span>
            </>,
          )}
          {card(
            "Pipeline",
            p.leads === 0 ? (
              empty("No leads yet")
            ) : (
              <>
                {bars(
                  [
                    { name: "Leads", value: p.leads, color: FUNNEL[0] },
                    { name: "Contacted", sub: `${percent(p.contacted, p.leads)} of leads`, value: p.contacted, color: FUNNEL[1] },
                    { name: "Replied", sub: `${percent(p.replied, p.contacted)} of contacted`, value: p.replied, color: FUNNEL[2] },
                    { name: "Meeting", sub: `${percent(p.meeting, p.contacted)} of contacted`, value: p.meeting, color: FUNNEL[3] },
                  ],
                  p.leads,
                )}
                {rest && <span className={c.small}>{rest}</span>}
              </>
            ),
            <span className={c.small}>All time</span>,
          )}
        </div>

        <div className={c.three}>
          {card(
            "Reply types",
            replies === 0
              ? empty("No replies yet")
              : bars(
                  TYPES.map((t) => ({ name: INTENT_LABEL[t] === "Reply" ? "Other" : INTENT_LABEL[t], value: data.replyTypes[t], color: SERIES.sent })),
                  Math.max(...TYPES.map((t) => data.replyTypes[t])),
                ),
            <span className={c.small}>{scope}</span>,
          )}
          {card(
            "Coming up",
            data.coming.length === 0 ? (
              empty("Nothing planned")
            ) : (
              <ul className={c.list}>
                {data.coming.map((x) => {
                  const look = COMING[x.kind];
                  return (
                    <li key={`${x.kind}${x.leadId}${x.at}`} className={c.item}>
                      <span className={mergeClasses(c.round, look.tone && c[look.tone])}>{look.icon}</span>
                      <span className={c.words}>
                        <Link as="button" className={c.who} onClick={() => setLead(x.leadId)}>
                          {look.title(x)}
                        </Link>
                        <span className={c.cut}>{[x.kind !== "meeting" && x.who, isFuture(x.at) ? formatWhen(x.at) : "Now"].filter(Boolean).join(" · ")}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            ),
          )}
          {card(
            "Mailboxes",
            data.accounts.length === 0 ? (
              <div className={c.empty}>
                <Button onClick={() => openConnect()}>Connect mailbox</Button>
              </div>
            ) : (
              data.accounts.map((a) => (
                <div key={a.id} className={c.box}>
                  <div className={s.row} style={{ flexWrap: "nowrap" }}>
                    {a.status === "ok" ? <CheckmarkCircle20Filled className={c.ok} /> : <Warning20Regular className={c.bad} />}
                    <span className={c.mail} title={a.email}>
                      {a.email}
                    </span>
                    {a.status === "ok" ? (
                      <span className={s.muted}>{`${a.sentToday} / ${a.dailyLimit}`}</span>
                    ) : (
                      <Button size="small" onClick={() => openConnect(a)}>
                        Reconnect
                      </Button>
                    )}
                  </div>
                  {a.status === "ok" ? (
                    <div className={c.meter} role="meter" aria-label={`${a.email}, sent today`} aria-valuemin={0} aria-valuemax={a.dailyLimit} aria-valuenow={a.sentToday}>
                      <div className={c.fill} style={{ width: `${Math.min(100, (100 * a.sentToday) / Math.max(1, a.dailyLimit))}%`, background: a.sentToday >= 0.9 * a.dailyLimit ? "#d47500" : undefined }} />
                    </div>
                  ) : (
                    a.error && <span className={s.error}>{a.error}</span>
                  )}
                </div>
              ))
            ),
            <span className={c.small}>Today</span>,
          )}
        </div>

        {card(
          "Recent activity",
          data.recent.length === 0 ? (
            empty("No activity yet")
          ) : (
            <ul className={c.list}>
              {data.recent.map((e, i) => {
                const look = EVENT[e.kind];
                return (
                  <li key={`${e.kind}${e.leadId}${e.at}${i}`} className={c.item}>
                    <span className={mergeClasses(c.round, c[look.tone])}>{look.icon}</span>
                    <span className={c.words}>
                      <span className={s.row}>
                        <Link as="button" className={c.who} onClick={() => setLead(e.leadId)}>
                          {look.title(e.who)}
                        </Link>
                        {e.intent && e.kind === "received" && e.intent !== "other" && (
                          <Badge appearance="tint" color="brand" shape="rounded">
                            {INTENT_LABEL[e.intent]}
                          </Badge>
                        )}
                      </span>
                      {e.text && <span className={c.cut}>{e.kind === "meeting" ? formatWhen(e.text) : e.text}</span>}
                    </span>
                    {e.review && (
                      <Button size="small" shape="circular" onClick={openApprovals}>
                        Review
                      </Button>
                    )}
                    <span className={c.small}>{timeAgo(e.at)}</span>
                  </li>
                );
              })}
            </ul>
          ),
          <Link
            as="button"
            onClick={() => {
              showFinder(null);
              openPlugin("outreach", "leads");
            }}
          >
            All leads
          </Link>,
        )}
      </div>

      {adding && <ComposeDialog toasterId={toasterId} onClose={() => setAdding(false)} />}
      {importing && <ImportDialog key={importing.token} preview={importing} onClose={() => setImporting(null)} />}
      <LeadDrawer leadId={lead} toasterId={toasterId} onClose={() => setLead(null)} />
    </div>
  );
}
