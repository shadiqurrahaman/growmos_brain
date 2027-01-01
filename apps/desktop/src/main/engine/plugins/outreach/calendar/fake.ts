/**
 * Calendars in memory for tests and test runs: no network. As limited as the real ones: busy times carry no ids, a
 * deleted event is only "not there", Google refuses a second event with the same id (the connector then returns the
 * first), and Outlook is not trusted to notice a repeat.
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { googleEventId } from "./google";
import { CalendarError, type Busy, type Calendar, type CalendarAccount, type CalendarEvent, type CalendarFactory, type NewEvent } from "./types";

export type FakeEvent = CalendarEvent & {
  owner: string;
  ref: string;
  title: string;
  attendee: string;
  deleted?: boolean;
  /** Invitations and updates the calendar sent to the attendee. */
  invites: number;
};

export class FakeCalendars {
  events: FakeEvent[] = [];
  /** Other things in the calendar. */
  otherBusy: Busy[] = [];
  /** What was asked, in order: "busy", "create", "move", "get", "find". */
  calls: string[] = [];
  /** The spans asked for by "busy". */
  spans: Busy[] = [];
  /** Set by tests: thrown by the next create or move, after doing it when `done` is true. */
  failNext: { error: Error; done?: boolean } | null = null;
  /** Set by tests: thrown by every read. */
  readError: Error | null = null;
  /** Set by tests: writes wait for it. */
  gate: Promise<void> | null = null;
  /** Set by tests: what online meetings get ("" = an account that can't make them). */
  link = "https://meet.example.test/room";
  /** Set by tests: the account has no online meetings at all. */
  noOnline = false;

  /** Test runs: the events are written here after every change. */
  constructor(private file?: string) {}

  readonly factory: CalendarFactory = (account) => new FakeCalendar(this, account);

  save() {
    if (this.file) writeFileSync(this.file, JSON.stringify(this.events));
  }
}

class FakeCalendar implements Calendar {
  constructor(
    private all: FakeCalendars,
    private account: CalendarAccount,
  ) {}

  private asked(what: string) {
    this.all.calls.push(what);
  }

  private reading(what: string) {
    this.asked(what);
    if (this.all.readError) throw this.all.readError;
  }

  private mine() {
    return this.all.events.filter((e) => e.owner === this.account.email);
  }

  private view = (e: FakeEvent): CalendarEvent => ({ id: e.id, start: new Date(e.start), end: new Date(e.end), link: e.link });

  async busy(from: Date, to: Date): Promise<Busy[]> {
    this.reading("busy");
    this.all.spans.push({ start: from, end: to });
    return [...this.mine().filter((e) => !e.deleted), ...this.all.otherBusy]
      .filter((e) => e.start < to && e.end > from)
      .map((e) => ({ start: new Date(e.start), end: new Date(e.end) }));
  }

  private async writing<T>(what: string, work: () => T): Promise<T> {
    this.asked(what);
    if (this.all.gate) await this.all.gate;
    const fail = this.all.failNext;
    this.all.failNext = null;
    if (fail && !fail.done) throw fail.error;
    const out = work();
    this.all.save();
    if (fail) throw fail.error;
    return out;
  }

  async create(event: NewEvent): Promise<CalendarEvent> {
    return this.writing("create", () => {
      const id = this.account.auth === "google" ? googleEventId(event.ref) : randomUUID();
      const same = this.account.auth === "google" ? this.mine().find((e) => e.id === id) : undefined;
      if (same) {
        if (same.deleted) throw new CalendarError("The event was deleted in your calendar.", "not_done", true);
        return this.view(same);
      }
      const made: FakeEvent = {
        id,
        owner: this.account.email,
        ref: event.ref,
        title: event.title,
        attendee: event.attendee.email,
        start: event.start,
        end: event.end,
        link: event.online && !this.all.noOnline ? this.all.link : "",
        invites: 1,
      };
      this.all.events.push(made);
      return { ...this.view(made), ...(event.online && this.all.noOnline ? { noOnline: true } : {}) };
    });
  }

  async move(id: string, start: Date, end: Date): Promise<CalendarEvent> {
    return this.writing("move", () => {
      const event = this.mine().find((e) => e.id === id && !e.deleted);
      if (!event) throw new CalendarError("The event was deleted in your calendar.", "not_done");
      Object.assign(event, { start, end });
      event.invites++;
      return this.view(event);
    });
  }

  async get(id: string): Promise<CalendarEvent | null> {
    this.reading("get");
    const event = this.mine().find((e) => e.id === id && !e.deleted);
    return event ? this.view(event) : null;
  }

  async find(ref: string): Promise<CalendarEvent | null> {
    this.reading("find");
    const event = this.mine().find((e) => e.ref === ref && !e.deleted);
    return event ? this.view(event) : null;
  }
}

