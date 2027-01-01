/** The signed-in Google account's primary calendar. */
import { UserError } from "../../../knowledge";
import type { Api } from "../mail/api";
import { ApiError } from "../mail/errors";
import { answered, awaitLink, instant, meetingLink, object, read, sleep, writeError, writeOnce, type Wait } from "./common";
import { CalendarError, type Busy, type Calendar, type CalendarEvent, type NewEvent } from "./types";

const BASE = "https://www.googleapis.com/calendar/v3";
const EVENTS = `${BASE}/calendars/primary/events`;
const SERVICE = "Google Calendar";
const JSON_HEADERS = { "content-type": "application/json" };

/** Our event id: Google accepts lower case a to v and digits, 5 to 1024 long. A UUID without dashes fits. */
export const googleEventId = (ref: string) => ref.toLowerCase().replace(/[^a-v0-9]/g, "");

export class GoogleCalendar implements Calendar {
  constructor(
    private api: Api,
    private wait: Wait = sleep,
  ) {}

  async busy(from: Date, to: Date): Promise<Busy[]> {
    return read(SERVICE, async () => {
      const data = await this.api.json<unknown>(`${BASE}/freeBusy`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: "primary" }] }),
      });
      const primary = object(object(object(data).calendars).primary);
      // An error here must never read as "free".
      if (!Array.isArray(primary.busy) || (Array.isArray(primary.errors) && primary.errors.length)) {
        throw new UserError(`${SERVICE} didn't say which times are taken. Try again later.`);
      }
      return primary.busy.map((b) => ({ start: instant(object(b).start, SERVICE), end: instant(object(b).end, SERVICE) }));
    });
  }

  async create(event: NewEvent): Promise<CalendarEvent> {
    const id = googleEventId(event.ref);
    const body = {
      id,
      summary: event.title,
      start: { dateTime: event.start.toISOString() },
      end: { dateTime: event.end.toISOString() },
      attendees: [{ email: event.attendee.email, ...(event.attendee.name ? { displayName: event.attendee.name } : {}) }],
      ...(event.online ? { conferenceData: { createRequest: { requestId: id, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
    };
    let made: CalendarEvent;
    try {
      const data = await writeOnce(this.api, `${EVENTS}?sendUpdates=all&conferenceDataVersion=1`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      made = answered(() => this.event(data));
    } catch (err) {
      // This id is taken: an earlier try got through.
      if (!(err instanceof ApiError && err.status === 409)) throw writeError(SERVICE, err);
      made = await this.existing(id);
    }
    return event.online ? awaitLink(made, (made) => this.get(made), this.wait) : made;
  }

  private async existing(id: string): Promise<CalendarEvent> {
    let found: CalendarEvent | null;
    try {
      found = await this.get(id);
    } catch {
      throw new CalendarError("The event may already be in your calendar. It is checked before anything is tried again.", "unknown");
    }
    if (!found) throw new CalendarError("The event was deleted in your calendar.", "not_done", true);
    return found;
  }

  async move(id: string, start: Date, end: Date): Promise<CalendarEvent> {
    try {
      const data = await writeOnce(this.api, `${EVENTS}/${encodeURIComponent(id)}?sendUpdates=all&conferenceDataVersion=1`, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({ start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } }),
      });
      return answered(() => this.event(data));
    } catch (err) {
      throw writeError(SERVICE, err);
    }
  }

  async get(id: string): Promise<CalendarEvent | null> {
    return read(SERVICE, async () => {
      try {
        return this.event(await this.api.json<unknown>(`${EVENTS}/${encodeURIComponent(id)}`));
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 410)) return null;
        throw err;
      }
    });
  }

  find(ref: string): Promise<CalendarEvent | null> {
    return this.get(googleEventId(ref));
  }

  private event(data: unknown): CalendarEvent | null {
    const e = object(data);
    if (e.status === "cancelled") return null;
    if (typeof e.id !== "string" || !e.id) throw new CalendarError(`${SERVICE} sent an answer GrowMos couldn't read.`, "unknown");
    const entries = object(e.conferenceData).entryPoints;
    const video = Array.isArray(entries) ? entries.map(object).find((p) => p.entryPointType === "video") : undefined;
    return {
      id: e.id,
      start: instant(object(e.start).dateTime ?? object(e.start).date, SERVICE),
      end: instant(object(e.end).dateTime ?? object(e.end).date, SERVICE),
      link: meetingLink(e.hangoutLink) || meetingLink(video?.uri),
    };
  }
}
