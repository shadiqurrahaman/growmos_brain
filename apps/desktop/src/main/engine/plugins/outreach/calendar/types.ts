/** The four things GrowMos does with a calendar: see busy times, make an event, move it, read it. */
import { UserError } from "../../../knowledge";
import type { TokenSet } from "../mail/oauth";

export type Busy = { start: Date; end: Date };

/** `link` is the online meeting link ("" when the event has none), never the owner's own calendar page. */
export type CalendarEvent = {
  id: string;
  start: Date;
  end: Date;
  link: string;
  /** The account can't make online meetings at all (not merely a link that is late). */
  noOnline?: boolean;
};

export type NewEvent = {
  /** Our own id for this event, stored before the call, so a repeat can't make a second one. */
  ref: string;
  start: Date;
  end: Date;
  title: string;
  attendee: { email: string; name: string };
  /** Ask for an online meeting link (Google Meet or Teams). */
  online: boolean;
};

export interface Calendar {
  busy(from: Date, to: Date): Promise<Busy[]>;
  /** Invites the attendee. Throws CalendarError. */
  create(event: NewEvent): Promise<CalendarEvent>;
  /** Moves the same event and tells the attendee. Throws CalendarError. */
  move(id: string, start: Date, end: Date): Promise<CalendarEvent>;
  /** Null when it was deleted or cancelled. */
  get(id: string): Promise<CalendarEvent | null>;
  /** The event made with this ref, around the time it was made for; null when there is none. */
  find(ref: string, start: Date, end: Date): Promise<CalendarEvent | null>;
}

/**
 * A change that did not go through. `not_done`: the calendar certainly did not change. `unknown`: it may have, so it is
 * looked up before anything is tried again.
 */
export class CalendarError extends UserError {
  constructor(
    message: string,
    readonly outcome: "not_done" | "unknown",
    /** The event asked for certainly existed and was deleted: its id can't be used again. */
    readonly deleted = false,
  ) {
    super(message);
  }
}

export type CalendarAccount = {
  id: string;
  email: string;
  auth: "google" | "microsoft";
  tokens: TokenSet;
  saveTokens: (tokens: TokenSet) => Promise<void>;
};

export type CalendarFactory = (account: CalendarAccount) => Calendar;

const SCOPES = {
  google: ["calendar.events", "calendar.freebusy"],
  microsoft: ["calendars.readwrite"],
};

/** Whether a sign-in carries calendar permission. */
export function hasCalendarScope(auth: "google" | "microsoft", scope: string): boolean {
  const granted = scope.toLowerCase().split(/\s+/).map((s) => s.replace(/^https:\/\/(www\.googleapis\.com\/auth|graph\.microsoft\.com)\//, ""));
  return SCOPES[auth].every((s) => granted.includes(s));
}
