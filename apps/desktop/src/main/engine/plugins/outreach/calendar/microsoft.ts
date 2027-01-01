/** The signed-in Microsoft account's default calendar, over Graph. Outlook always sends its own invitation. */
import { UserError } from "../../../knowledge";
import type { Api } from "../mail/api";
import { ApiError } from "../mail/errors";
import { answered, awaitLink, instant, meetingLink, object, read, sleep, writeError, writeOnce, type Wait } from "./common";
import { CalendarError, type Busy, type Calendar, type CalendarEvent, type NewEvent } from "./types";

const BASE = "https://graph.microsoft.com/v1.0/me";
const SERVICE = "Outlook Calendar";
const UTC = { prefer: 'outlook.timezone="UTC"' };
const HEADERS = { ...UTC, "content-type": "application/json" };
const MAX_PAGES = 50;
const DAY_MS = 86_400_000;
const FIELDS = "id,start,end,showAs,isAllDay,isCancelled,onlineMeeting,transactionId";

/** Graph writes UTC times without a zone: "2026-01-15T08:00:00.0000000". */
const utc = (v: unknown) => instant(typeof object(v).dateTime === "string" ? `${String(object(v).dateTime).slice(0, 19)}Z` : null, SERVICE);
const graphTime = (d: Date) => ({ dateTime: d.toISOString().slice(0, 19), timeZone: "UTC" });
/**
 * An all-day event is whole local days. Graph may give it as 00:00 (then the date is meant) or as the UTC moment of local
 * midnight (then the nearest local midnight is).
 */
const midnight = (value: unknown) => {
  const given = /^(\d{4})-(\d\d)-(\d\d)T00:00(:00(\.0+)?)?$/.exec(String(object(value).dateTime));
  if (given) return new Date(Number(given[1]), Number(given[2]) - 1, Number(given[3]));
  const d = utc(value);
  const shifted = new Date(d.getTime() + DAY_MS / 2);
  return new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate());
};

export class MicrosoftCalendar implements Calendar {
  constructor(
    private api: Api,
    private wait: Wait = sleep,
  ) {}

  async busy(from: Date, to: Date): Promise<Busy[]> {
    const events = await this.view(from, to);
    return events
      .filter((e) => e.showAs !== "free" && e.isCancelled !== true)
      .map((e) => (e.isAllDay === true ? { start: midnight(e.start), end: midnight(e.end) } : { start: utc(e.start), end: utc(e.end) }));
  }

  async create(event: NewEvent): Promise<CalendarEvent> {
    const body = {
      subject: event.title,
      start: graphTime(event.start),
      end: graphTime(event.end),
      attendees: [{ emailAddress: { address: event.attendee.email, name: event.attendee.name || event.attendee.email }, type: "required" }],
      transactionId: event.ref,
    };
    const post = (extra: object) =>
      writeOnce(this.api, `${BASE}/events`, { method: "POST", headers: HEADERS, body: JSON.stringify({ ...body, ...extra }) });
    let data: unknown;
    let noTeams = false;
    try {
      try {
        data = await post(event.online ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" } : {});
      } catch (err) {
        // Personal Outlook has no Teams and refuses the request: nothing was made, so ask without it.
        if (!(event.online && err instanceof ApiError && err.status === 400)) throw err;
        noTeams = true;
        data = await post({});
      }
    } catch (err) {
      throw writeError(SERVICE, err);
    }
    const made = answered(() => this.event(data));
    if (!event.online || made.link) return made;
    // It may also take the request and make an ordinary event.
    if (noTeams || object(data).isOnlineMeeting === false) return { ...made, noOnline: true };
    return awaitLink(made, (id) => this.get(id), this.wait);
  }

  async move(id: string, start: Date, end: Date): Promise<CalendarEvent> {
    try {
      const data = await writeOnce(this.api, `${BASE}/events/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: HEADERS,
        body: JSON.stringify({ start: graphTime(start), end: graphTime(end) }),
      });
      return answered(() => this.event(data));
    } catch (err) {
      throw writeError(SERVICE, err);
    }
  }

  async get(id: string): Promise<CalendarEvent | null> {
    return read(SERVICE, async () => {
      try {
        return this.event(await this.api.json<unknown>(`${BASE}/events/${encodeURIComponent(id)}?$select=${FIELDS}`, { headers: UTC }));
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      }
    });
  }

  /** Looked for around its time: two weeks before to two months after, in case it was dragged. */
  async find(ref: string, start: Date, end: Date): Promise<CalendarEvent | null> {
    const events = await this.view(new Date(start.getTime() - 14 * DAY_MS), new Date(end.getTime() + 60 * DAY_MS));
    const found = events.find((e) => e.transactionId === ref && e.isCancelled !== true);
    return found ? this.event(found) : null;
  }

  private async view(from: Date, to: Date): Promise<Record<string, unknown>[]> {
    return read(SERVICE, async () => {
      let url: string | null =
        `${BASE}/calendarView?${new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: FIELDS, $top: "200" })}`;
      const events: Record<string, unknown>[] = [];
      for (let page = 0; url; page++) {
        // Half a calendar must never read as free time.
        if (page >= MAX_PAGES) throw new UserError("Your calendar has too many events to check.");
        const data = object(await this.api.json<unknown>(url, { headers: UTC }));
        if (!Array.isArray(data.value)) throw new UserError(`${SERVICE} sent an answer GrowMos couldn't read.`);
        events.push(...data.value.map(object));
        const next: unknown = data["@odata.nextLink"];
        // The token only ever goes to Microsoft.
        if (next !== undefined && !(typeof next === "string" && next.startsWith("https://graph.microsoft.com/"))) {
          throw new UserError(`${SERVICE} sent an answer GrowMos couldn't read.`);
        }
        url = (next as string | undefined) ?? null;
      }
      return events;
    });
  }

  private event(data: unknown): CalendarEvent | null {
    const e = object(data);
    if (e.isCancelled === true) return null;
    if (typeof e.id !== "string" || !e.id) throw new CalendarError(`${SERVICE} sent an answer GrowMos couldn't read.`, "unknown");
    return { id: e.id, start: utc(e.start), end: utc(e.end), link: meetingLink(object(e.onlineMeeting).joinUrl) };
  }
}
