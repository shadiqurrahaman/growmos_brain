/** What both calendars share: outside answers are checked, and writes are sent exactly once. */
import { UserError } from "../../../knowledge";
import type { Api, ApiRequest } from "../mail/api";
import { ApiError, apiUserError, LoginError } from "../mail/errors";
import { CalendarError, type CalendarEvent } from "./types";

export const UNSURE = "The calendar didn't answer clearly. It is checked before anything is tried again.";

export const object = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export function instant(value: unknown, service: string): Date {
  const d = new Date(typeof value === "string" ? value : NaN);
  if (Number.isNaN(d.getTime())) throw new UserError(`${service} sent an answer GrowMos couldn't read.`);
  return d;
}

export type Wait = (ms: number) => Promise<void>;
export const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The online meeting link is made a moment after the event: about 10 seconds in all. */
const LINK_WAITS_MS = [1_000, 1_000, 2_000, 2_000, 4_000];

export async function awaitLink(made: CalendarEvent, get: (id: string) => Promise<CalendarEvent | null>, wait: Wait): Promise<CalendarEvent> {
  for (const ms of LINK_WAITS_MS) {
    if (made.link) break;
    await wait(ms);
    made = (await get(made.id).catch(() => null)) ?? made;
  }
  return made;
}

/** Reads the answer to a write that succeeded. Whatever is wrong with it, the change may well have happened. */
export function answered(parse: () => CalendarEvent | null): CalendarEvent {
  let event: CalendarEvent | null = null;
  try {
    event = parse();
  } catch {
    /* unreadable */
  }
  if (!event) throw new CalendarError(UNSURE, "unknown");
  return event;
}

/** Only a plain https link is ever put in an email. */
export function meetingLink(value: unknown): string {
  if (typeof value !== "string" || value.length > 2_000 || !/^https:\/\/[^\s<>"'\\]+$/.test(value)) return "";
  return value;
}

export async function read<T>(service: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof UserError && !(err instanceof LoginError)) throw err;
    const why = apiUserError(service, err);
    throw why instanceof LoginError ? new LoginError("Sign in again to use the calendar.") : why;
  }
}

/** A failed write: did it certainly not happen? */
export function writeError(service: string, err: unknown): CalendarError {
  if (err instanceof CalendarError) return err;
  // Raised before the request left (the sign-in).
  if (err instanceof UserError) return new CalendarError(err instanceof LoginError ? "Sign in again to use the calendar." : err.message, "not_done");
  if (err instanceof ApiError) {
    const { status, notConnected } = err;
    if (status !== null ? status < 500 && status !== 408 && status >= 400 : notConnected) {
      const why = apiUserError(service, err);
      return new CalendarError(why instanceof LoginError ? "Sign in again to use the calendar." : why.message, "not_done");
    }
  }
  return new CalendarError(UNSURE, "unknown");
}

/** One request, never repeated. An unreadable answer to a 2xx counts as unknown. */
export async function writeOnce(api: Api, url: string, request: ApiRequest): Promise<unknown> {
  const response = await api.once(url, request);
  try {
    return await response.json();
  } catch {
    throw new CalendarError(UNSURE, "unknown");
  }
}
