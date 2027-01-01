import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Api } from "../mail/api";
import { GoogleCalendar, googleEventId } from "./google";
import { MicrosoftCalendar } from "./microsoft";
import { freeSlots, without, type WorkingHours } from "./slots";
import { CalendarError, hasCalendarScope } from "./types";

type Request = { method: string; url: string; body: any };

/** A server that answers from a list, and remembers what it was asked. */
function server(answer: (r: Request, n: number) => { status?: number; body?: unknown } | Error) {
  const asked: Request[] = [];
  const api = new Api({
    tokens: { accessToken: async () => "token" },
    sleep: async () => {},
    fetch: async (url, init) => {
      const request = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(init.body as string) : null };
      asked.push(request);
      const out = answer(request, asked.length);
      if (out instanceof Error) throw out;
      return new Response(JSON.stringify(out.body ?? {}), { status: out.status ?? 200 });
    },
  });
  return { api, asked, writes: () => asked.filter((r) => r.method !== "GET") };
}

const start = new Date("2026-03-02T10:00:00Z");
const end = new Date("2026-03-02T10:30:00Z");
const event = { ref: "3f0c1a2e-9b7d-4c1e-8a2b-000000000001", start, end, title: "Ann / Sam", attendee: { email: "ann@example.test", name: "Ann" }, online: true };
const googleEvent = (extra: object = {}) => ({
  id: googleEventId(event.ref),
  status: "confirmed",
  start: { dateTime: start.toISOString() },
  end: { dateTime: end.toISOString() },
  htmlLink: "https://calendar.google.com/owner-page",
  hangoutLink: "https://meet.google.com/abc",
  ...extra,
});
const graphEvent = (extra: object = {}) => ({
  id: "m1",
  start: { dateTime: "2026-03-02T10:00:00.0000000" },
  end: { dateTime: "2026-03-02T10:30:00.0000000" },
  webLink: "https://outlook.office.com/owner-page",
  onlineMeeting: { joinUrl: "https://teams.microsoft.com/join" },
  ...extra,
});
const outcome = async (work: Promise<unknown>) => {
  const err = await work.then(() => null).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CalendarError);
  return (err as CalendarError).outcome;
};

describe("Google Calendar", () => {
  it("creates with our own id, sends invitations and asks for Meet", async () => {
    const s = server(() => ({ body: googleEvent() }));
    const made = await new GoogleCalendar(s.api).create(event);
    expect(made).toEqual({ id: googleEventId(event.ref), start, end, link: "https://meet.google.com/abc" });
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0].url).toContain("sendUpdates=all");
    expect(s.asked[0].body.id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(s.asked[0].body.conferenceData.createRequest.conferenceSolutionKey.type).toBe("hangoutsMeet");
  });

  it("never gives the owner's calendar page as the meeting link", async () => {
    const s = server(() => ({ body: googleEvent({ hangoutLink: undefined }) }));
    expect((await new GoogleCalendar(s.api).create({ ...event, online: false })).link).toBe("");
    const http = server(() => ({ body: googleEvent({ hangoutLink: "http://meet.example/x" }) }));
    expect((await new GoogleCalendar(http.api).get("x"))!.link).toBe("");
  });

  it("takes the existing event when its id is already used", async () => {
    const s = server((r) => (r.method === "POST" ? { status: 409 } : { body: googleEvent() }));
    expect((await new GoogleCalendar(s.api).create(event)).id).toBe(googleEventId(event.ref));
    expect(s.writes()).toHaveLength(1);
    const deleted = server((r) => (r.method === "POST" ? { status: 409 } : { body: googleEvent({ status: "cancelled" }) }));
    expect(await outcome(new GoogleCalendar(deleted.api).create(event))).toBe("not_done");
  });

  it("sends a write once and says whether it may have happened", async () => {
    for (const [answer, expected] of [
      [{ status: 500 }, "unknown"],
      [{ status: 400 }, "not_done"],
      [{ status: 401 }, "not_done"],
      [new Error("socket hang up"), "unknown"],
      [new Error("ENOTFOUND www.googleapis.com"), "not_done"],
    ] as const) {
      const s = server(() => answer);
      expect(await outcome(new GoogleCalendar(s.api).create(event))).toBe(expected);
      expect(await outcome(new GoogleCalendar(s.api).move("e", start, end))).toBe(expected);
      expect(s.writes()).toHaveLength(2);
    }
    const odd = server(() => ({ body: { nothing: true } }));
    expect(await outcome(new GoogleCalendar(odd.api).create(event))).toBe("unknown");
  });

  it("reads busy times, and never takes an error for free time", async () => {
    const s = server(() => ({ body: { calendars: { primary: { busy: [{ start: start.toISOString(), end: end.toISOString() }] } } } }));
    expect(await new GoogleCalendar(s.api).busy(start, end)).toEqual([{ start, end }]);
    const bad = server(() => ({ body: { calendars: { primary: { busy: [], errors: [{ reason: "notFound" }] } } } }));
    await expect(new GoogleCalendar(bad.api).busy(start, end)).rejects.toThrow("didn't say which times");
    const none = server(() => ({ status: 403 }));
    await expect(new GoogleCalendar(none.api).busy(start, end)).rejects.toThrow("Sign in again to use the calendar.");
  });

  it("knows a deleted event", async () => {
    for (const answer of [{ status: 404 }, { status: 410 }, { body: googleEvent({ status: "cancelled" }) }]) {
      expect(await new GoogleCalendar(server(() => answer).api).get("x")).toBeNull();
    }
  });
});

describe("Outlook Calendar", () => {
  it("creates with a transaction id and takes only the Teams link", async () => {
    const s = server(() => ({ status: 201, body: graphEvent() }));
    const made = await new MicrosoftCalendar(s.api).create(event);
    expect(made).toEqual({ id: "m1", start, end, link: "https://teams.microsoft.com/join" });
    expect(s.asked[0].body).toMatchObject({ transactionId: event.ref, isOnlineMeeting: true, start: { dateTime: "2026-03-02T10:00:00", timeZone: "UTC" } });
  });

  it("books without Teams when the account has none, and never gives the calendar page", async () => {
    const s = server((r) => (r.body?.isOnlineMeeting ? { status: 400 } : { status: 201, body: graphEvent({ onlineMeeting: null }) }));
    const made = await new MicrosoftCalendar(s.api).create({ ...event, online: false });
    expect(made.link).toBe("");
    const personal = server((r) =>
      r.method === "GET" ? { body: graphEvent({ onlineMeeting: null }) } : r.body?.isOnlineMeeting ? { status: 400 } : { status: 201, body: graphEvent({ onlineMeeting: null }) },
    );
    expect((await new MicrosoftCalendar(personal.api).create(event)).link).toBe("");
    expect(personal.writes().map((r) => Boolean(r.body.isOnlineMeeting))).toEqual([true, false]);
    expect(personal.writes().every((r) => r.body.transactionId === event.ref)).toBe(true);
  });

  it("does not repeat a create whose outcome is unclear", async () => {
    const s = server(() => ({ status: 503 }));
    expect(await outcome(new MicrosoftCalendar(s.api).create(event))).toBe("unknown");
    expect(s.writes()).toHaveLength(1);
  });

  it("reads all pages of busy times, skips free ones and takes all-day events as whole local days", async () => {
    const next = "https://graph.microsoft.com/v1.0/me/calendarView?page=2";
    const s = server((r) =>
      r.url === next
        ? { body: { value: [{ isAllDay: true, showAs: "busy", start: { dateTime: "2026-03-05T00:00:00.0000000" }, end: { dateTime: "2026-03-06T00:00:00.0000000" } }] } }
        : { body: { "@odata.nextLink": next, value: [graphEvent(), graphEvent({ showAs: "free" }), graphEvent({ isCancelled: true })] } },
    );
    const busy = await new MicrosoftCalendar(s.api).busy(start, end);
    expect(busy).toEqual([
      { start, end },
      { start: new Date(2026, 2, 5), end: new Date(2026, 2, 6) },
    ]);
    expect(s.asked).toHaveLength(2);
  });

  it("sends its sign-in nowhere else", async () => {
    const s = server(() => ({ body: { value: [], "@odata.nextLink": "https://evil.example/next" } }));
    await expect(new MicrosoftCalendar(s.api).busy(start, end)).rejects.toThrow("couldn't read");
    expect(s.asked).toHaveLength(1);
  });

  it("finds its own event by the transaction id", async () => {
    const s = server(() => ({ body: { value: [graphEvent({ id: "other", transactionId: "x" }), graphEvent({ transactionId: event.ref })] } }));
    expect((await new MicrosoftCalendar(s.api).find(event.ref, start, end))!.id).toBe("m1");
    expect(await new MicrosoftCalendar(s.api).find("nothing", start, end)).toBeNull();
    expect(await new MicrosoftCalendar(server(() => ({ status: 404 })).api).get("x")).toBeNull();
  });
});

describe("after a write that was answered", () => {
  const unreadable = { start: { dateTime: "soon" }, id: "m1" };

  it("counts anything wrong with the answer as unclear", async () => {
    for (const body of [unreadable, { nothing: true }, googleEvent({ status: "cancelled" })]) {
      const google = new GoogleCalendar(server(() => ({ body })).api);
      expect(await outcome(google.create(event))).toBe("unknown");
      expect(await outcome(google.move("e", start, end))).toBe("unknown");
      const microsoft = new MicrosoftCalendar(server(() => ({ status: 201, body: { ...body, isCancelled: "status" in body } })).api);
      expect(await outcome(microsoft.create(event))).toBe("unknown");
      expect(await outcome(microsoft.move("e", start, end))).toBe("unknown");
    }
  });

  it("moves with the invitations and the conference left as they are", async () => {
    const s = server(() => ({ body: googleEvent() }));
    await new GoogleCalendar(s.api).move("e", start, end);
    expect(s.asked[0].method).toBe("PATCH");
    expect(s.asked[0].url).toContain("sendUpdates=all");
    expect(s.asked[0].url).toContain("conferenceDataVersion=1");
  });

  it("marks only a deleted event as one whose id is used up", async () => {
    const deleted = server((r) => (r.method === "POST" ? { status: 409 } : { status: 404 }));
    await expect(new GoogleCalendar(deleted.api).create(event)).rejects.toMatchObject({ deleted: true, outcome: "not_done" });
    await expect(new GoogleCalendar(server(() => ({ status: 400 })).api).create(event)).rejects.toMatchObject({ deleted: false });
  });
});

describe("a link that is made a moment later", () => {
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  const late = googleEvent({ hangoutLink: undefined });

  it("is looked for several times, about ten seconds in all", async () => {
    waits.length = 0;
    const soon = server((_r, n) => ({ body: n < 4 ? late : googleEvent() }));
    expect((await new GoogleCalendar(soon.api, wait).create(event)).link).toBe("https://meet.google.com/abc");
    expect(waits).toHaveLength(3);
    waits.length = 0;
    const never = server(() => ({ body: late }));
    const made = await new GoogleCalendar(never.api, wait).create(event);
    expect([made.link, made.noOnline]).toEqual(["", undefined]);
    expect(waits.reduce((a, b) => a + b, 0)).toBe(10_000);
    const taken = server((r, n) => (r.method === "POST" ? { status: 409 } : { body: n < 3 ? late : googleEvent() }));
    expect((await new GoogleCalendar(taken.api, wait).create(event)).link).toBe("https://meet.google.com/abc");
    waits.length = 0;
    const teams = server((r) => ({ status: r.method === "POST" ? 201 : 200, body: graphEvent(r.method === "POST" ? { onlineMeeting: null } : {}) }));
    expect((await new MicrosoftCalendar(teams.api, wait).create(event)).link).toBe("https://teams.microsoft.com/join");
    expect(waits).toHaveLength(1);
  });

  it("is only called impossible when the account has no online meetings", async () => {
    waits.length = 0;
    const refuses = server((r) => (r.body?.isOnlineMeeting ? { status: 400 } : { status: 201, body: graphEvent({ onlineMeeting: null }) }));
    expect((await new MicrosoftCalendar(refuses.api, wait).create(event)).noOnline).toBe(true);
    const ignores = server(() => ({ status: 201, body: graphEvent({ onlineMeeting: null, isOnlineMeeting: false }) }));
    expect((await new MicrosoftCalendar(ignores.api, wait).create(event)).noOnline).toBe(true);
    expect(waits).toEqual([]);
    const slow = server(() => ({ status: 200, body: graphEvent({ onlineMeeting: null, isOnlineMeeting: true }) }));
    expect((await new MicrosoftCalendar(slow.api, wait).create(event)).noOnline).toBeUndefined();
  });
});

describe("Outlook's edges", () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Pacific/Auckland"; // +13 in January
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("takes an all day event given as 00:00 as that date, far east too", async () => {
    const day = { isAllDay: true, start: { dateTime: "2026-01-15T00:00:00.0000000" }, end: { dateTime: "2026-01-16T00:00:00.0000000" } };
    const asMoment = { isAllDay: true, start: { dateTime: "2026-01-19T11:00:00.0000000" }, end: { dateTime: "2026-01-20T11:00:00.0000000" } };
    const s = server(() => ({ body: { value: [day, asMoment] } }));
    expect(await new MicrosoftCalendar(s.api).busy(start, end)).toEqual([
      { start: new Date(2026, 0, 15), end: new Date(2026, 0, 16) },
      { start: new Date(2026, 0, 20), end: new Date(2026, 0, 21) },
    ]);
  });

  it("gives up after too many pages rather than showing half a calendar", async () => {
    const s = server(() => ({ body: { value: [], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?p" } }));
    await expect(new MicrosoftCalendar(s.api).busy(start, end)).rejects.toThrow("too many events");
    expect(s.asked).toHaveLength(50);
  });
});

describe("free times", () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Europe/London";
  });
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  const hours: WorkingHours = { minutes: 30, startHour: 10, endHour: 18, workDays: [1, 2, 3, 4, 5], noticeHours: 12, daysAhead: 14 };
  const local = (d: Date) => `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;

  it("goes in half hours through working days, after the notice", () => {
    const slots = freeSlots(hours, [], new Date(2026, 0, 15, 23, 0)); // Thursday evening
    expect(local(slots[0].start)).toBe("16 11:00");
    expect(local(slots[1].start)).toBe("16 11:30");
    expect(slots.every((s) => ![0, 6].includes(s.start.getDay()))).toBe(true);
    expect(slots.at(-1)!.start.getTime()).toBeLessThanOrEqual(new Date(2026, 0, 15, 23, 0).getTime() + 14 * 86_400_000);
  });

  it("never runs over the end of the working day", () => {
    const long = freeSlots({ ...hours, minutes: 120 }, [], new Date(2026, 0, 15, 12, 0));
    const day = long.filter((s) => s.start.getDate() === 16);
    expect(local(day.at(-1)!.start)).toBe("16 16:00");
    expect(long.every((s) => s.end.getHours() * 60 + s.end.getMinutes() <= 18 * 60)).toBe(true);
  });

  it("leaves out taken times, also all day ones", () => {
    const now = new Date(2026, 0, 15, 12, 0);
    const busy = [
      { start: new Date(2026, 0, 16, 0, 0), end: new Date(2026, 0, 17, 0, 0) },
      { start: new Date(2026, 0, 19, 10, 15), end: new Date(2026, 0, 19, 11, 0) },
    ];
    expect(local(freeSlots(hours, busy, now)[0].start)).toBe("19 11:00");
  });

  it("keeps wall clock hours across the change to summer time", () => {
    // The clocks go forward on Sunday 29 March 2026.
    const slots = freeSlots({ ...hours, workDays: [0, 1, 6] }, [], new Date(2026, 2, 27, 12, 0));
    const first = (day: number) => slots.find((s) => s.start.getDate() === day)!.start;
    expect([28, 29, 30].map((day) => first(day).toISOString())).toEqual([
      "2026-03-28T10:00:00.000Z",
      "2026-03-29T09:00:00.000Z",
      "2026-03-30T09:00:00.000Z",
    ]);
    // The skipped hour is never offered.
    const night = freeSlots({ ...hours, startHour: 0, endHour: 4, workDays: [0], noticeHours: 0 }, [], new Date(2026, 2, 28, 12, 0));
    expect(night.filter((s) => s.start.getDate() === 29).map((s) => local(s.start))).not.toContain("29 1:00");
    expect(new Set(night.map((s) => s.start.getTime())).size).toBe(night.length);
  });

  it("cuts the meeting being moved out of the busy times", () => {
    const at = (h: number) => new Date(2026, 0, 16, h);
    expect(without([{ start: at(10), end: at(13) }], { start: at(11), end: at(12) })).toEqual([
      { start: at(10), end: at(11) },
      { start: at(12), end: at(13) },
    ]);
  });
});

describe("calendar permission", () => {
  it("is read from what the sign-in granted", () => {
    const google = "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events";
    expect(hasCalendarScope("google", google)).toBe(false);
    expect(hasCalendarScope("google", `${google} https://www.googleapis.com/auth/calendar.freebusy`)).toBe(true);
    expect(hasCalendarScope("microsoft", "Mail.Send https://graph.microsoft.com/Calendars.ReadWrite")).toBe(true);
    expect(hasCalendarScope("microsoft", "Mail.Send")).toBe(false);
  });
});
