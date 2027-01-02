import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MEETING_LINK_MARKER, type MeetingChange } from "@growmos/shared";
import { ActionCards } from "../../actions";
import { AgentStore } from "../../agents";
import { AiService } from "../../ai";
import { FakeCalendars } from "./calendar/fake";
import { CalendarError } from "./calendar/types";
import { ChatService } from "../../chat";
import { openDb, type Db } from "../../db";
import { createFakeModel } from "../../fakeModel";
import { KnowledgeStore, UserError } from "../../knowledge";
import { SendError } from "./mail/types";
import { MasterService } from "../../master";
import { PluginService } from "../service";
import { SecretStore, type SecretCrypto } from "../../secrets";
import { TaskService } from "../../tasks";
import { FakeMailbox, fakeSignIns } from "./fakeMail";
import { formatTime, withLink } from "./meetingText";
import { OutreachService } from "./service";
import { outreachTools } from "./tools";

const fakeCrypto: SecretCrypto = {
  isEncryptionAvailable: async () => true,
  encryptString: async (s) => Buffer.from(`enc:${s}`),
  decryptString: async (b) => ({ result: b.toString().replace(/^enc:/, ""), shouldReEncrypt: false }),
};

const MINUTE = 60_000;
const DAY = 86_400_000;
const ME = "me@acme.test";
const ANN = "ann@example.test";
/** Friday 16 January 2026, local. The clock starts on Thursday 15 at 12:00. */
const FRI = "2026-01-16T11:00";
const MON = "2026-01-19T14:00";

let dir: string;
let db: Db;
let kb: KnowledgeStore;
let agents: AgentStore;
let ai: AiService;
let secrets: SecretStore;
let tasks: TaskService;
let chats: ChatService;
let plugins: PluginService;
let outreach: OutreachService;
let actions: ActionCards;
let box: FakeMailbox;
let cals: FakeCalendars;
let clock: Date;
let elapsed: number;
let changes: number;
const built: OutreachService[] = [];
/** What "Sign in with Google" was asked for. */
const asked: { calendar?: boolean; loginHint?: string }[] = [];
const signIns = () => {
  const real = fakeSignIns();
  return {
    google: {
      ...real.google!,
      signIn: async (options: { signal: AbortSignal; calendar?: boolean; loginHint?: string }) => {
        asked.push({ calendar: options.calendar, loginHint: options.loginHint });
        return real.google!.signIn(options);
      },
    },
  };
};

/** The services as index.ts wires them. Called again on the same database for a restart. */
function build() {
  kb = new KnowledgeStore(db);
  kb.ensureStarterTables();
  agents = new AgentStore(db, kb);
  chats = new ChatService(db, kb, agents, ai);
  tasks = new TaskService(db, agents, kb, ai);
  const master = new MasterService(db, agents, kb, ai, tasks, chats);
  plugins = new PluginService(db, kb, agents, tasks);
  plugins.wire(chats, tasks, master);
  outreach = new OutreachService({
    db,
    agents,
    store: kb,
    ai,
    secrets,
    signIns: signIns(),
    filesFolder: join(dir, "files"),
    mail: box.factory,
    calendar: cals.factory,
    now: () => clock,
    elapsed: () => elapsed,
  });
  tasks.pluginWaiting = () => ({ outreach: outreach.waiting() });
  outreach.onChanged = () => changes++;
  plugins.wireWriter(outreach.writer);
  actions = new ActionCards(db, agents, { onPropose: () => {}, onNewRun: () => {}, find: (name: string) => tools().find((t) => t.name === name) } as never);
  plugins.start();
  built.push(outreach);
}
const tools = () => outreachTools(outreach, () => clock);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "growmos-meetings-"));
  mkdirSync(join(dir, "files"));
  clock = new Date(2026, 0, 15, 12, 0);
  elapsed = 0;
  changes = 0;
  box = new FakeMailbox();
  box.now = () => clock;
  box.signedInAs = ME;
  cals = new FakeCalendars();
  db = openDb(":memory:");
  secrets = new SecretStore(join(dir, "secrets"), fakeCrypto);
  await secrets.load();
  const model = createFakeModel(0);
  ai = new AiService(db, secrets, { fake: true, modelFactory: () => model });
  build();
});
afterEach(async () => {
  cals.gate = box.gate = null;
  for (const service of built.splice(0)) await service.stop();
  rmSync(dir, { recursive: true, force: true });
});

const meetings = () => outreach.meetings;
const enable = () => plugins.enable("outreach").agents[0].id;
/** Signed in with Google, with calendar permission, and the calendar chosen. */
async function ready(mode: "calendar" | "ask" = "calendar") {
  const agentId = enable();
  const account = await outreach.accounts.signIn({ provider: "gmail", calendar: true, senderName: "Sam" }, () => {});
  if (mode === "calendar") meetings().setSettings({ mode: "calendar", calendarAccountId: account.id });
  return { account, agentId };
}
const addLead = (email = ANN) => outreach.leads.add({ email, name: "Ann Baker", description: "Runs a bakery", createdBy: "you" });
const propose = (leadId: string, start = FRI, extra: object = {}) => meetings().propose({ leadId, start, ...extra });
const approve = (c: MeetingChange) => meetings().approve(c.id, meetings().get(c.id)!.revision);
const send = () => outreach.sender.tick();
const change = (id: string) => meetings().get(id)!;
const lead = (id: string) => outreach.leads.get(id)!;
const sentTo = (to: string) => box.sent.filter((m) => m.to === to);
/** One email each, and no more after another round. */
async function expectOneEach(to = ANN) {
  await send();
  await meetings().tick();
  await send();
  expect([sentTo(to).length, sentTo(ME).length]).toEqual([1, 1]);
}
async function booked(start = FRI) {
  const l = addLead();
  const c = await propose(l.id, start);
  await approve(c);
  await send();
  return { l, c: change(c.id), meeting: meetings().list({ leadId: l.id }).meetings[0] };
}
/** "Try again" as the screens call it: with the email's revision and mailbox as they are shown. */
const retry = (id: string, part: "lead" | "owner") => {
  const seen = change(id).parts[part];
  return meetings().retry(id, part, seen.revision ?? undefined, seen.accountId);
};
const later = (ms: number) => {
  elapsed += ms;
  clock = new Date(clock.getTime() + ms);
};
const gate = () => {
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  return { open, release };
};
const until = async (check: () => boolean) => {
  for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(check()).toBe(true);
};
const writes = () => cals.calls.filter((c) => c === "create" || c === "move");
const unclear = () => new CalendarError("no answer", "unknown");
const refused = () => new CalendarError("The calendar refused it.", "not_done");

describe("booking", () => {
  it("makes one event and sends exactly one email to each, with the link where the marker stood", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    expect(c).toMatchObject({ kind: "book", calendar: true, linkExpected: true, warnings: [], status: "proposed" });
    expect(c.body).toContain(MEETING_LINK_MARKER);
    expect(c.body).toContain(formatTime(new Date(FRI)));
    expect(tasks.waitingCount().plugins.outreach ?? 0).toBe(1);
    // Nothing leaves before the approval.
    await send();
    expect([writes(), box.sent]).toEqual([[], []]);

    const done = await approve(c);
    expect(done.parts.calendar.state).toBe("done");
    await expectOneEach();
    expect(cals.events).toHaveLength(1);
    expect(cals.events[0]).toMatchObject({ attendee: ANN, invites: 1 });
    const [mail] = sentTo(ANN);
    expect(mail.body).toBe(c.body.replace(MEETING_LINK_MARKER, cals.link));
    expect(mail.subject).toBe(c.subject);
    expect(sentTo(ME)[0].body).toBe(c.noticeBody.replace(MEETING_LINK_MARKER, cals.link));
    expect(change(c.id).parts).toMatchObject({ calendar: { state: "done" }, lead: { state: "done" }, owner: { state: "done" } });
    expect(lead(l.id)).toMatchObject({ status: "meeting_booked", meetingLink: cals.link, meetingAt: new Date(FRI).toISOString() });
    // The notice is not part of the conversation, but counts as mail sent.
    expect(outreach.lead(l.id)!.messages).toHaveLength(1);
    expect(outreach.accounts.list()[0].sentToday).toBe(2);
    expect(meetings().list().changes).toEqual([]);
  });

  it("cancels open follow-ups and answers", async () => {
    await ready();
    const l = addLead();
    const first = outreach.drafts.create({ leadId: l.id, subject: "Hello", body: "Hi" });
    outreach.drafts.approve(first.id, first.revision, first.accountId);
    outreach.drafts.reschedule([{ id: first.id, revision: first.revision }], "2026-02-01T10:00");
    await approve(await propose(l.id));
    expect(outreach.drafts.get(first.id)!.status).toBe("cancelled");
  });

  it("happens once when approved twice", async () => {
    await ready();
    const c = await propose(addLead().id);
    const g = gate();
    cals.gate = g.open;
    const one = approve(c);
    await expect(meetings().approve(c.id, c.revision)).rejects.toThrow("already handled");
    g.release();
    await one;
    await Promise.all([meetings().run(c.id), meetings().run(c.id), meetings().tick()]);
    expect(writes()).toEqual(["create"]);
    await expectOneEach();
  });

  it("needs the revision the owner saw", async () => {
    await ready();
    const c = await propose(addLead().id);
    await meetings().update({ id: c.id, revision: c.revision, body: `Changed ${MEETING_LINK_MARKER}` });
    await expect(meetings().approve(c.id, c.revision)).rejects.toThrow("changed since you saw it");
    expect(writes()).toEqual([]);
  });

  it("puts a new time into the texts where the old one stood", async () => {
    await ready();
    const c = await propose(addLead().id);
    const moved = await meetings().update({ id: c.id, revision: c.revision, start: MON, body: c.body });
    expect(moved.revision).toBe(c.revision + 1);
    for (const text of [moved.body, moved.noticeBody]) {
      expect(text).toContain(formatTime(new Date(MON)));
      expect(text).not.toContain(formatTime(new Date(FRI)));
    }
  });

  it("leaves the link line out when there is no link, and says so before", async () => {
    await ready("ask");
    const c = await propose(addLead().id);
    expect(c).toMatchObject({ calendar: false, linkExpected: false, parts: { calendar: { state: "none" } } });
    expect(c.warnings).toContain("No meeting link: the emails go out without one.");
    await approve(c);
    await expectOneEach();
    expect(sentTo(ANN)[0].body).not.toContain("Meeting link");
    expect(sentTo(ANN)[0].body).toBe(withLink(c.body, ""));
    expect([cals.calls, cals.events]).toEqual([[], []]);
  });

  it("works without a calendar with a typed time and link, also for a move", async () => {
    await ready("ask");
    const l = addLead();
    await approve(await propose(l.id, FRI, { link: "https://zoom.example/room" }));
    await expectOneEach();
    expect(sentTo(ANN)[0].body).toContain("https://zoom.example/room");
    const meeting = meetings().list({ leadId: l.id }).meetings[0];
    expect(meeting.inCalendar).toBe(false);
    const move = await meetings().move({ meetingId: meeting.id, start: MON });
    expect(move).toMatchObject({ kind: "move", calendar: false, linkExpected: true });
    await approve(move);
    await send();
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([2, 2]);
    expect(sentTo(ANN)[1].body).toContain("https://zoom.example/room");
    expect(cals.calls).toEqual([]);
  });

  it("refuses links that aren't https", async () => {
    await ready("ask");
    const l = addLead();
    for (const link of ["http://zoom.example/x", "javascript:alert(1)", "https://a b"]) {
      await expect(propose(l.id, FRI, { link })).rejects.toThrow("https://");
    }
  });

  it("waits with both emails when no online link could be made, and knows it next time", async () => {
    await ready();
    cals.noOnline = true;
    const c = await propose(addLead().id);
    await approve(c);
    await send();
    expect(box.sent).toEqual([]);
    for (const part of ["lead", "owner"] as const) {
      expect(change(c.id).parts[part]).toMatchObject({ state: "needs_approval", error: expect.stringContaining("No meeting link") });
      const draft = outreach.drafts.get(change(c.id).parts[part].draftId!)!;
      outreach.drafts.approve(draft.id, draft.revision, draft.accountId);
    }
    await expectOneEach();
    expect((await propose(addLead("bo@example.test").id, MON)).linkExpected).toBe(false);
  });

  it("does not take a late link for an account without online meetings, and forgets that once a link comes", async () => {
    const { account } = await ready();
    cals.link = "";
    await approve(await propose(addLead().id));
    expect((await propose(addLead("bo@example.test").id, MON)).linkExpected).toBe(true);
    db.prepare("INSERT INTO meta (key, value) VALUES (?, '1')").run(`outreach_no_online:${account.id}`);
    cals.link = "https://meet.example.test/again";
    await approve(await propose(addLead("cy@example.test").id, "2026-01-20T11:00"));
    expect((await propose(addLead("di@example.test").id, "2026-01-21T11:00")).linkExpected).toBe(true);
  });
});

describe("moving", () => {
  it("changes the same event and sends one email to each, with both times", async () => {
    await ready();
    const { l, meeting } = await booked();
    const id = cals.events[0].id;
    const c = await propose(l.id, MON);
    expect(c).toMatchObject({ kind: "move", meetingId: meeting.id, oldStart: new Date(FRI).toISOString() });
    await approve(c);
    await send();
    await meetings().tick();
    await send();
    expect(writes()).toEqual(["create", "move"]);
    expect(cals.events).toHaveLength(1);
    expect(cals.events[0]).toMatchObject({ id, start: new Date(MON), invites: 2 });
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([2, 2]);
    for (const mail of [sentTo(ANN)[1], sentTo(ME)[1]]) {
      expect(mail.body).toContain(formatTime(new Date(FRI)));
      expect(mail.body).toContain(formatTime(new Date(MON)));
      expect(mail.body).toContain(cals.link);
    }
    expect(meetings().list({ leadId: l.id }).changes.map((x) => x.kind)).toEqual(["move", "book"]);
    expect(lead(l.id).meetingAt).toBe(new Date(MON).toISOString());
  });

  it("takes the calendar as the truth when the time was changed there", async () => {
    await ready();
    const { l } = await booked();
    const c = await propose(l.id, MON);
    const dragged = new Date("2026-01-16T15:00");
    cals.events[0].start = dragged;
    cals.events[0].end = new Date(dragged.getTime() + 30 * MINUTE);
    await expect(approve(c)).rejects.toThrow("changed in your calendar");
    expect(writes()).toEqual(["create"]);
    const again = change(c.id);
    expect(again).toMatchObject({ status: "proposed", oldStart: dragged.toISOString() });
    expect(again.body).toContain(formatTime(dragged));
    expect(lead(l.id).meetingAt).toBe(dragged.toISOString());
    await approve(again);
    expect(writes()).toEqual(["create", "move"]);
  });

  it("says when the event was deleted and offers to book again", async () => {
    await ready();
    const { l } = await booked();
    const c = await propose(l.id, MON);
    cals.events[0].deleted = true;
    await expect(approve(c)).rejects.toThrow("deleted in your calendar");
    expect(writes()).toEqual(["create"]);
    expect(change(c.id)).toMatchObject({ kind: "book", status: "proposed", oldStart: null });
    expect(change(c.id).body).not.toContain("Old time");
    expect(meetings().list({ leadId: l.id }).meetings[0].status).toBe("gone");
    await approve(change(c.id));
    expect(writes()).toEqual(["create", "create"]);
  });

  it("refuses a move of a deleted event before preparing it", async () => {
    await ready();
    const { l } = await booked();
    cals.events[0].deleted = true;
    await expect(propose(l.id, MON)).rejects.toThrow("deleted in your calendar");
    expect((await propose(l.id, MON)).kind).toBe("book");
  });

  it("waits until the emails of the booking are gone", async () => {
    await ready();
    const l = addLead();
    await approve(await propose(l.id));
    await expect(approve(await propose(l.id, MON))).rejects.toThrow("haven't gone yet");
  });
});

describe("one part fails", () => {
  it("retries only the calendar", async () => {
    await ready();
    cals.failNext = { error: refused() };
    const c = await propose(addLead().id);
    const failed = await approve(c);
    expect(failed.parts.calendar).toMatchObject({ state: "failed", error: "The calendar refused it." });
    expect(failed.parts.lead.state).toBe("waiting");
    await send();
    await meetings().tick();
    expect([box.sent.length, writes().length]).toEqual([0, 1]);
    expect(tasks.waitingCount()).toMatchObject({ plugins: { outreach: 1 }, total: 1 });
    await Promise.all([meetings().retry(c.id, "calendar"), meetings().retry(c.id, "calendar")]);
    expect(writes()).toEqual(["create", "create"]);
    expect(cals.events).toHaveLength(1);
    expect(tasks.waitingCount().total).toBe(0);
    await expectOneEach();
  });

  for (const [part, order] of [
    ["lead", 0],
    ["owner", 1],
  ] as const) {
    it(`retries only the email to the ${part}`, async () => {
      await ready();
      const c = await propose(addLead().id);
      await approve(c);
      // The lead's email goes first, then the notice.
      const fail = { error: new SendError("The server said no.", "not_sent") };
      if (order === 0) box.failNext = fail;
      else {
        const original = box.sent.push.bind(box.sent);
        box.sent.push = (...items) => {
          box.sent.push = original;
          const n = original(...items);
          box.failNext = fail;
          return n;
        };
      }
      await send();
      expect(change(c.id).parts[part]).toMatchObject({ state: "failed", error: "The server said no." });
      expect(change(c.id).parts[part === "lead" ? "owner" : "lead"].state).toBe("done");
      expect(tasks.waitingCount()).toMatchObject({ plugins: { outreach: 1 }, total: 1 });
      await retry(c.id, part);
      await expect(retry(c.id, part)).rejects.toThrow("nothing to retry");
      await expectOneEach();
      expect(writes()).toEqual(["create"]);
      expect(tasks.waitingCount().total).toBe(0);
    });
  }

  it("never repeats an email that may have left, and tells the screens", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    box.failNext = { error: new SendError("The connection dropped.", "unknown"), left: true };
    const before = changes;
    await send();
    expect(changes).toBeGreaterThan(before);
    expect(change(c.id).parts.lead.state).toBe("unknown");
    expect(tasks.waitingCount()).toMatchObject({ plugins: { outreach: 1 } });
    await expect(retry(c.id, "lead")).rejects.toThrow("Check the mailbox");
    await meetings().checkUnknown(c.id, "lead");
    expect(change(c.id).parts.lead.state).toBe("done");
    expect(tasks.waitingCount().total).toBe(0);
    await expectOneEach();
  });

  it("sends a skipped email after all when asked, once", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    const draft = outreach.drafts.get(change(c.id).parts.owner.draftId!)!;
    outreach.drafts.skip(draft.id, draft.revision);
    expect(change(c.id).parts.owner.state).toBe("not_sent");
    await retry(c.id, "owner");
    await expectOneEach();
  });
});

describe("unclear calendar outcome", () => {
  it("looks it up instead of making a second event", async () => {
    await ready();
    cals.failNext = { error: unclear(), done: true };
    const done = await approve(await propose(addLead().id));
    expect(done.parts.calendar.state).toBe("done");
    expect([writes(), cals.events.length]).toEqual([["create"], 1]);
    await expectOneEach();
  });

  it("stays unknown until the owner acts, then looks before it repeats", async () => {
    await ready();
    cals.failNext = { error: unclear() };
    const c = await propose(addLead().id);
    expect((await approve(c)).parts.calendar.state).toBe("unknown");
    later(20 * MINUTE);
    await meetings().tick();
    await meetings().checkUnknown(c.id, "calendar");
    expect(writes()).toEqual(["create"]);
    expect(tasks.waitingCount().plugins.outreach ?? 0).toBe(1);
    cals.calls = [];
    await meetings().retry(c.id, "calendar");
    expect(cals.calls[0]).toBe("find");
    expect([writes(), cals.events.length]).toEqual([["create"], 1]);
    await expectOneEach();
  });

  it("makes no second Outlook event when the first one can only be seen later", async () => {
    await ready();
    const account = outreach.accounts.rows()[0];
    db.prepare("UPDATE mail_accounts SET auth = 'microsoft' WHERE id = ?").run(account.id);
    await secrets.set(`mail-${account.id}`, JSON.stringify({ accessToken: "a", refreshToken: "r", expiresAt: 0, scope: "Calendars.ReadWrite" }));
    cals.failNext = { error: unclear(), done: true };
    const c = await propose(addLead().id);
    const reading = new UserError("Couldn't reach Outlook Calendar.");
    // The write got through, but nothing can be read right after.
    const g = gate();
    cals.gate = g.open;
    const approving = approve(c);
    await until(() => writes().length === 1);
    cals.readError = reading;
    g.release();
    expect((await approving).parts.calendar.state).toBe("unknown");
    await meetings().retry(c.id, "calendar");
    expect(change(c.id).parts.calendar.state).toBe("unknown");
    cals.readError = null;
    await meetings().retry(c.id, "calendar");
    expect([writes(), cals.events.length]).toEqual([["create"], 1]);
    await expectOneEach();
  });

  it("does the same for a move", async () => {
    await ready();
    const { l } = await booked();
    cals.failNext = { error: unclear(), done: true };
    const moved = await approve(await propose(l.id, MON));
    expect(moved.parts.calendar.state).toBe("done");
    expect(writes()).toEqual(["create", "move"]);
  });

  it("can be dropped only when nothing is in the calendar", async () => {
    await ready();
    cals.failNext = { error: unclear(), done: true };
    cals.readError = null;
    const c = await propose(addLead().id);
    const g = gate();
    cals.gate = g.open;
    const approving = approve(c);
    await until(() => writes().length === 1);
    await expect(meetings().reject(c.id)).rejects.toThrow("being booked");
    cals.readError = new UserError("Offline.");
    g.release();
    await approving;
    await expect(meetings().reject(c.id)).rejects.toThrow("Offline");
    cals.readError = null;
    await expect(meetings().reject(c.id)).rejects.toThrow("in your calendar after all");
    await expectOneEach();
  });
});

describe("restart", () => {
  const restart = async () => {
    await outreach.stop();
    cals.gate = box.gate = null;
    build();
    outreach.meetings.start();
    outreach.sender.start();
  };
  /** The rounds of the timers, run by hand. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await outreach.meetings.tick();
      await send();
    }
    expect(box.sent).toHaveLength(2);
  };

  it("during the calendar call: looks it up and goes on", async () => {
    await ready();
    const c = await propose(addLead().id);
    const g = gate();
    cals.gate = g.open;
    void approve(c).catch(() => {});
    await until(() => writes().length === 1);
    // The old call got through just before the app closed.
    g.release();
    cals.events.push({
      id: "x",
      owner: ME,
      ref: (db.prepare("SELECT event_ref FROM meeting_changes").get() as { event_ref: string }).event_ref,
      title: "",
      attendee: ANN,
      start: new Date(FRI),
      end: new Date(new Date(FRI).getTime() + 30 * MINUTE),
      link: cals.link,
      invites: 1,
    });
    db.prepare("UPDATE meeting_changes SET cal_state = 'doing'").run();
    cals.gate = new Promise(() => {});
    await restart();
    await settle();
    expect(change(c.id).parts.calendar.state).toBe("done");
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([1, 1]);
  });

  it("during the calendar call that did nothing: stays unknown and is not repeated", async () => {
    await ready();
    const c = await propose(addLead().id);
    cals.gate = new Promise(() => {});
    void approve(c).catch(() => {});
    await until(() => writes().length === 1);
    await restart();
    await until(() => change(c.id).parts.calendar.state === "unknown");
    await meetings().tick();
    expect([writes().length, cals.events.length, box.sent.length]).toEqual([1, 0, 0]);
  });

  it("after the approval, before the calendar: goes on", async () => {
    await ready();
    const c = await propose(addLead().id);
    meetings().accept(c.id, c.revision);
    await restart();
    await settle();
    expect(writes()).toEqual(["create"]);
  });

  it("after the calendar, before the emails were queued: queues them once", async () => {
    await ready();
    const c = await propose(addLead().id);
    meetings().accept(c.id, c.revision);
    db.prepare("UPDATE meeting_changes SET cal_state = 'done', attempted = 1, event_id = 'e', event_link = 'https://meet.example.test/room'").run();
    await restart();
    await settle();
    await meetings().tick();
    expect(writes()).toEqual([]);
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([1, 1]);
  });

  it("with both emails queued: each goes once", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    await restart();
    await settle();
    await restart();
    await expectOneEach();
  });

  it("while the first email was being sent: that one waits for the owner, the other goes", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    const hanging = gate();
    box.gate = hanging.open;
    const old = send();
    await until(() => change(c.id).parts.lead.state === "working");
    outreach.sender.stop(1).catch(() => {});
    box.gate = null;
    build();
    outreach.sender.start();
    await until(() => sentTo(ME).length === 1 && !outreach.sender.isBusy());
    expect(change(c.id).parts.lead.state).toBe("unknown");
    expect(sentTo(ANN)).toHaveLength(0);
    hanging.release();
    await old;
  });
});

describe("refused at approval, nothing done", () => {
  const nothing = () => expect([writes(), box.sent, db.prepare("SELECT count(*) AS n FROM email_drafts").get()]).toEqual([[], [], { n: 0 }]);

  it("when the time has passed", async () => {
    await ready();
    const c = await propose(addLead().id);
    later(2 * DAY);
    await expect(approve(c)).rejects.toThrow("already passed");
    nothing();
  });

  it("when the time was taken meanwhile, until the owner has seen that", async () => {
    await ready();
    const c = await propose(addLead().id);
    cals.otherBusy.push({ start: new Date(FRI), end: new Date("2026-01-16T12:00") });
    await expect(approve(c)).rejects.toThrow("taken in the meantime");
    nothing();
    expect(change(c.id)).toMatchObject({ status: "proposed", clash: true });
    await approve(change(c.id));
    expect(writes()).toEqual(["create"]);
  });

  it("when GrowMos booked someone else for that time", async () => {
    await ready("ask");
    const one = await propose(addLead().id);
    const two = await propose(addLead("bo@example.test").id);
    await approve(one);
    await expect(approve(two)).rejects.toThrow("taken in the meantime");
    // Not twice on the same screen, but "approve again" means what it says.
    await expect(meetings().approve(two.id, two.revision)).rejects.toThrow("changed since you saw it");
    expect(change(two.id)).toMatchObject({ status: "proposed", clash: true });
    expect((await approve(change(two.id))).status).toBe("approved");
  });

  it("shows a clash in a proposal and allows it", async () => {
    await ready();
    cals.otherBusy.push({ start: new Date(FRI), end: new Date("2026-01-16T12:00") });
    const c = await propose(addLead().id);
    expect(c.warnings).toContain("That time is already taken.");
    await approve(c);
    expect(writes()).toEqual(["create"]);
  });

  it("when the lead was stopped or blocked", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    outreach.leads.stop([l.id]);
    await expect(approve(c)).rejects.toThrow(/do-not-contact/);
    nothing();
    await expect(propose(l.id)).rejects.toThrow(/do-not-contact/);
  });

  it("when the lead is stopped while the calendar is read", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    const calls = cals.calls;
    calls.push = (...items: string[]) => {
      if (items.includes("busy")) outreach.leads.stop([l.id]);
      return Array.prototype.push.apply(calls, items);
    };
    await expect(approve(c)).rejects.toThrow(/do-not-contact/);
    nothing();
  });

  it("when the mailbox is gone", async () => {
    const { account } = await ready();
    const c = await propose(addLead().id);
    await outreach.accounts.remove(account.id);
    await expect(approve(c)).rejects.toThrow("mailbox isn't connected");
    nothing();
  });

  it("when the plugin is off", async () => {
    await ready();
    const c = await propose(addLead().id);
    plugins.disable("outreach");
    await expect(approve(c)).rejects.toThrow("Turn on the Outreach plugin");
    nothing();
    expect(tasks.waitingCount().total).toBe(0);
  });

  it("when the calendar can't be read", async () => {
    await ready();
    const c = await propose(addLead().id);
    cals.readError = new UserError("Couldn't reach Google Calendar.");
    await expect(propose(addLead("bo@example.test").id)).rejects.toThrow("Couldn't reach");
    await approve(c);
    expect(change(c.id).parts.calendar).toMatchObject({ state: "failed" });
    nothing();
    cals.readError = null;
    await meetings().retry(c.id, "calendar");
    await expectOneEach();
  });
});

describe("the emails after booking", () => {
  it("keeps the rules for the lead: stopped before sending, the lead gets nothing and the owner sees it", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    await approve(c);
    outreach.leads.stop([l.id]);
    await send();
    // The notice to the owner is not subject to the list.
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([0, 1]);
    expect(change(c.id).parts.lead.state).toBe("not_sent");
    await expect(retry(c.id, "lead")).rejects.toThrow(/do-not-contact/);
  });

  it("checks the list again when sending, also if nothing cancelled the email", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    await approve(c);
    db.prepare("UPDATE leads SET status = 'stopped' WHERE id = ?").run(l.id);
    await send();
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([0, 1]);
  });

  it("waits when the sender name changed between the approval and the calendar", async () => {
    const { account } = await ready();
    const c = await propose(addLead().id);
    meetings().accept(c.id, c.revision);
    outreach.accounts.setSenderName(account.id, "Alex");
    await meetings().run(c.id);
    await send();
    expect(box.sent).toEqual([]);
    expect(change(c.id).parts).toMatchObject({ lead: { state: "needs_approval" }, owner: { state: "needs_approval" } });
  });

  it("holds the lead's email while their inbox is unread, not the notice", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    outreach.sender.mustWait = () => "Waiting until your inbox is read.";
    await send();
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([0, 1]);
    expect(change(c.id).parts.lead).toMatchObject({ state: "waiting", error: "Waiting until your inbox is read." });
  });

  it("obeys the daily limit", async () => {
    const { account } = await ready();
    outreach.accounts.setDailyLimit(account.id, 1);
    await approve(await propose(addLead().id));
    await send();
    await send();
    expect(box.sent).toHaveLength(1);
  });

  it("waits again after a changed sender name", async () => {
    const { account } = await ready();
    const c = await propose(addLead().id);
    await approve(c);
    outreach.accounts.setSenderName(account.id, "Alex");
    await send();
    expect(box.sent).toEqual([]);
    expect(change(c.id).parts).toMatchObject({ lead: { state: "needs_approval" }, owner: { state: "needs_approval" } });
  });

  it("never reads the notice in the inbox as a reply", async () => {
    await ready();
    const { l } = await booked();
    const notice = sentTo(ME)[0];
    // It arrives in the mailbox it was sent from; the owner answering it changes nothing either.
    box.incoming.push({
      id: "n1", threadKey: notice.threadKey, replyToIds: [], to: ME, messageId: notice.messageId, fromEmail: ME, fromName: "Sam",
      subject: notice.subject, body: notice.body, receivedAt: clock.toISOString(),
    });
    box.incoming.push({
      id: "n2", threadKey: notice.threadKey, replyToIds: [notice.messageId], to: ME, messageId: "<n2@x>", fromEmail: ME, fromName: "Sam",
      subject: "Re: note", body: "ok", receivedAt: clock.toISOString(),
    });
    // Even inside the lead's own conversation, an email of the owner is no reply.
    const thread = (db.prepare("SELECT thread_key FROM lead_messages WHERE lead_id = ? AND direction = 'out'").get(l.id) as { thread_key: string }).thread_key;
    box.incoming.push({
      id: "n3", threadKey: thread, replyToIds: [], to: ME, messageId: "<n3@x>", fromEmail: ME, fromName: "Sam",
      subject: "Re: Our call", body: "note to self", receivedAt: clock.toISOString(),
    });
    await outreach.checkNow();
    expect(outreach.lead(l.id)!.messages.filter((m) => m.direction === "in")).toEqual([]);
    expect(lead(l.id).status).toBe("meeting_booked");
  });

  it("goes to the mailbox used, also after the owner changes it", async () => {
    await ready("ask");
    const c = await propose(addLead().id);
    const other = await outreach.accounts.connect({ provider: "gmail", email: "two@acme.test", password: "x" });
    await approve(await meetings().update({ id: c.id, revision: c.revision, accountId: other.id }));
    await send();
    expect(box.sent.map((m) => [m.from, m.to])).toEqual([
      ["two@acme.test", ANN],
      ["two@acme.test", "two@acme.test"],
    ]);
  });
});

describe("a reply that asks for a meeting", () => {
  /** A lead with a sent first email who then writes. */
  async function writes_(body: string, mode: "calendar" | "ask" | "link" = "calendar") {
    await ready(mode === "calendar" ? "calendar" : "ask");
    if (mode === "link") meetings().setSettings({ mode: "link", bookingLink: "https://cal.example/sam" });
    const l = addLead();
    outreach.writer.writeFirst([l.id]);
    await outreach.writer.tick();
    const first = outreach.drafts.list({ leadId: l.id })[0];
    outreach.drafts.approve(first.id, first.revision, first.accountId);
    await send();
    later(MINUTE);
    box.reply(ANN, body);
    await outreach.checkNow();
    await outreach.writer.tick();
    return l;
  }
  const open = (leadId: string) => outreach.drafts.list({ leadId, status: ["pending"] });
  const proposals = () => meetings().list().changes;

  it("proposes their time when it is free", async () => {
    const l = await writes_("Can we have a call 2026-01-19 14:00?");
    expect(proposals()).toMatchObject([{ kind: "book", createdBy: "reply", start: new Date(MON).toISOString(), subjectFixed: true }]);
    expect(proposals()[0].options).toHaveLength(3);
    expect(open(l.id)).toEqual([]);
    expect([writes(), sentTo(ANN).length]).toEqual([[], 1]);
    // The answer goes into the same conversation.
    await approve(proposals()[0]);
    await send();
    expect(sentTo(ANN)[1]).toMatchObject({ subject: "Re: A quick question", replyTo: { messageId: expect.any(String) } });
  });

  it("proposes the nearest free time otherwise, and says so", async () => {
    cals.otherBusy.push({ start: new Date(MON), end: new Date("2026-01-19T15:00") });
    await writes_("Can we have a call 2026-01-19 14:00?");
    expect(proposals()[0].start).toBe(new Date("2026-01-19T13:30").toISOString());
    expect(proposals()[0].warnings.join(" ")).toContain("isn't free");
  });

  it("writes an answer with a note when the calendar can't be read", async () => {
    cals.readError = new UserError("Couldn't reach Google Calendar.");
    const l = await writes_("Can we have a call?");
    expect(proposals()).toEqual([]);
    expect(open(l.id)).toMatchObject([{ kind: "reply", error: expect.stringContaining("calendar couldn't be checked") }]);
  });

  it("answers as usual in ask mode", async () => {
    const l = await writes_("Can we have a call?", "ask");
    expect(proposals()).toEqual([]);
    expect(open(l.id)).toMatchObject([{ kind: "reply", error: null }]);
  });

  it("offers the booking link in link mode, for approval", async () => {
    const l = await writes_("Can we have a call?", "link");
    expect(proposals()).toEqual([]);
    expect(open(l.id)[0].body).toContain("https://cal.example/sam");
    expect(sentTo(ANN)).toHaveLength(1);
  });

  it("proposes a move for a booked lead, and nothing moves before approval", async () => {
    const l = await writes_("Can we have a call 2026-01-19 14:00?");
    await approve(proposals()[0]);
    await send();
    later(MINUTE);
    box.reply(ANN, "Can we have the call 2026-01-20 15:00 instead?");
    await outreach.checkNow();
    await outreach.writer.tick();
    expect(proposals()).toMatchObject([{ kind: "move", leadId: l.id, start: new Date("2026-01-20T15:00").toISOString() }]);
    expect(writes()).toEqual(["create"]);
    // A real reply after booking is otherwise handled as usual.
    await meetings().reject(proposals()[0].id);
    later(MINUTE);
    box.reply(ANN, "What should I bring?");
    await outreach.checkNow();
    await outreach.writer.tick();
    expect(open(l.id)).toMatchObject([{ kind: "reply" }]);
    expect(lead(l.id).status).toBe("meeting_booked");
  });
});

describe("cards", () => {
  const card = async (agentId: string, name: string, args: Record<string, unknown>) => {
    const tool = tools().find((t) => t.name === name)!;
    if (tool.kind !== "propose") throw new Error("not a propose tool");
    await tool.prepare?.(args);
    return actions.create(agentId, { taskId: "t" }, name, tool.plan(args));
  };
  const value = (c: { fields: { name: string; value: unknown }[] }, name: string) => c.fields.find((f) => f.name === name)!.value as string;

  it("shows everything, and approving it books once", async () => {
    const { agentId } = await ready();
    const l = addLead();
    const c = await card(agentId, "propose_meeting", { lead_id: l.id, start: null, link: null, body: "injected" });
    expect(c.blocked).toBe("");
    expect(value(c, "start")).toBe("2026-01-16T10:00");
    expect(value(c, "body")).toContain(MEETING_LINK_MARKER);
    expect([writes(), meetings().list().changes]).toEqual([[], []]);
    expect(actions.approve(c.id).status).toBe("done");
    expect(() => actions.approve(c.id)).toThrow("already handled");
    await until(() => Boolean(meetings().list({ leadId: l.id }).changes[0]?.parts.lead.draftId));
    expect(writes()).toEqual(["create"]);
    await expectOneEach();
  });

  it("keeps a refused time as given, and never books it as something else", async () => {
    const { agentId } = await ready();
    const l = addLead();
    for (const start of ["tomorrow", "2020-01-01 10:00"]) {
      const c = await card(agentId, "propose_meeting", { lead_id: l.id, start, link: null });
      expect(c.blocked).not.toBe("");
      expect(value(c, "start")).toContain(start === "tomorrow" ? "tomorrow" : "2020-01-01");
      expect(() => actions.approve(c.id)).toThrow(UserError);
      expect(value(actions.get(c.id)!, "start")).toContain(start === "tomorrow" ? "tomorrow" : "2020-01-01");
    }
    const bad = await card(agentId, "propose_meeting", { lead_id: l.id, start: FRI, link: "http://x.example" });
    expect([bad.blocked, value(bad, "link")]).toEqual(["Enter a link that starts with https://", "http://x.example"]);
    expect(writes()).toEqual([]);
  });

  it("shows the texts again after the time was changed on the card", async () => {
    const { agentId } = await ready();
    const c = await card(agentId, "propose_meeting", { lead_id: addLead().id, start: FRI, link: null });
    expect(() => actions.approve(c.id, { start: MON })).toThrow("show the new time");
    const shown = actions.get(c.id)!;
    expect(shown.status).toBe("proposed");
    expect(value(shown, "body")).toContain(formatTime(new Date(MON)));
    expect(meetings().list().changes).toEqual([]);
    expect(actions.approve(c.id).status).toBe("done");
  });

  it("stays open when the booking is refused", async () => {
    const { agentId } = await ready();
    const one = addLead();
    await approve(await propose(one.id));
    const c = await card(agentId, "propose_meeting", { lead_id: one.id, start: MON, link: null });
    expect(c.blocked).not.toBe("");
    const two = addLead("bo@example.test");
    const other = await card(agentId, "propose_meeting", { lead_id: two.id, start: MON, link: null });
    await approve(await propose(addLead("cy@example.test").id, MON));
    expect(() => actions.approve(other.id)).toThrow("taken");
    expect(actions.get(other.id)!.status).toBe("proposed");
    expect(meetings().list({ leadId: two.id }).changes).toEqual([]);
  });

  it("moves through a card", async () => {
    const { agentId } = await ready();
    const { meeting } = await booked();
    const c = await card(agentId, "propose_move_meeting", { meeting_id: meeting.id, start: MON, link: null });
    expect(c.blocked).toBe("");
    actions.approve(c.id);
    await until(() => writes().length === 2);
  });

  it("stays open when nothing could be done, and says when a time has passed", async () => {
    const { agentId } = await ready();
    const add = await card(agentId, "propose_add_leads", { leads: [{ email: "new@example.test", description: "x" }], send_at: "2026-01-01 10:00" });
    expect(() => actions.approve(add.id, { leads: [{ key: "0", include: true, cells: { email: "typo@" } }] })).toThrow(/No leads were added.*valid email/);
    expect(actions.get(add.id)!.status).toBe("proposed");
    const done = actions.approve(add.id, { leads: [{ key: "0", include: true, cells: { email: "new@example.test" } }] });
    expect(done).toMatchObject({ status: "done", result: expect.stringContaining("in the past") });

    const l = outreach.leads.list({ query: "new@" }).leads[0];
    outreach.leads.stop([l.id]);
    const stop = await card(agentId, "propose_stop_leads", { lead_ids: [addLead().id] });
    outreach.leads.stop([outreach.leads.list({ query: ANN }).leads[0].id]);
    expect(() => actions.approve(stop.id)).toThrow();
    expect(actions.get(stop.id)!.status).toBe("proposed");
  });
});

describe("settings and sign-in", () => {
  it("checks every value", async () => {
    await ready("ask");
    expect(meetings().settings()).toMatchObject({ mode: "ask", minutes: 30, startHour: 10, endHour: 18, workDays: [1, 2, 3, 4, 5], noticeHours: 12, daysAhead: 14 });
    for (const bad of [
      { mode: "x" as never },
      { minutes: 5 },
      { minutes: 30.5 },
      { startHour: 24 },
      { endHour: 0 },
      { startHour: 17, endHour: 17 },
      { workDays: [] },
      { workDays: [7] },
      { noticeHours: -1 },
      { daysAhead: 0 },
      { bookingLink: "http://x.example" },
      { mode: "link" as const },
      { mode: "calendar" as const },
    ]) {
      expect(() => meetings().setSettings(bad), JSON.stringify(bad)).toThrow(UserError);
    }
    expect(meetings().settings().mode).toBe("ask");
  });

  it("needs calendar permission, and a later sign-in for mail keeps it", async () => {
    enable();
    const mailOnly = await outreach.accounts.signIn({ provider: "gmail" }, () => {});
    expect(mailOnly.calendar).toBe(false);
    expect(() => meetings().setSettings({ mode: "calendar", calendarAccountId: mailOnly.id })).toThrow("Sign in again to use the calendar.");
    expect((await outreach.accounts.signIn({ provider: "gmail", calendar: true }, () => {})).calendar).toBe(true);
    expect((await outreach.accounts.signIn({ provider: "gmail" }, () => {})).calendar).toBe(true);
  });

  it("shows what a password mailbox was connected with, never the password", async () => {
    enable();
    const account = await outreach.accounts.connect({
      provider: "imap", email: "own@acme.test", password: "secret-pass", username: "own", imapHost: "imap.acme.test", imapPort: 993,
      smtpHost: "smtp.acme.test", smtpPort: 465, smtpSecurity: "ssl",
    });
    expect(account.server).toEqual({ username: "own", imapHost: "imap.acme.test", imapPort: 993, smtpHost: "smtp.acme.test", smtpPort: 465, smtpSecurity: "ssl" });
    expect(JSON.stringify(account)).not.toContain("secret-pass");
    expect((await outreach.accounts.signIn({ provider: "gmail" }, () => {})).server).toBeNull();
    expect(outreach.teamRecord()).not.toContain("acme.test");
  });
});

describe("emails in the waiting count", () => {
  it("counts failed and unknown ones until they are skipped or settled, and tells the screens", async () => {
    await ready("ask");
    const count = () => tasks.waitingCount().plugins.outreach ?? 0;
    for (const [outcome, end] of [
      ["not_sent", "failed"],
      ["unknown", "unknown"],
    ] as const) {
      const draft = outreach.drafts.create({ leadId: addLead(`${end}@example.test`).id, subject: "Hello", body: "Hi" });
      expect(count()).toBe(1);
      outreach.drafts.approve(draft.id, draft.revision, draft.accountId);
      expect(count()).toBe(0);
      box.failNext = { error: new SendError("No.", outcome), left: false };
      const before = changes;
      await send();
      expect(outreach.drafts.get(draft.id)!.status).toBe(end);
      expect(changes).toBeGreaterThan(before);
      expect(tasks.waitingCount()).toMatchObject({ plugins: { outreach: 1 }, total: 1 });
      const now = outreach.drafts.get(draft.id)!;
      if (end === "failed") outreach.drafts.skip(draft.id, now.revision);
      else await outreach.sender.settleUnknown(draft.id, "sent", now.revision);
      expect(count()).toBe(0);
    }
  });
});

const incoming = (leadId: string, extra: object = {}) =>
  outreach.leads.recordIncoming(leadId, {
    providerMessageId: `p-${Math.random()}`, messageId: "", subject: "Re", body: "Wait, one thing", receivedAt: clock.toISOString(), ...extra,
  } as never);
const draftOfPart = (id: string, part: "lead" | "owner") => outreach.drafts.get(change(id).parts[part].draftId!)!;
/** A booking whose calendar part failed: approved, emails not queued yet. */
async function underWay(leadId: string, start = FRI) {
  cals.failNext = { error: refused() };
  const c = await propose(leadId, start);
  await approve(c);
  return c;
}
/** A first email that went, so later ones are answers and follow-ups. */
async function emailed(leadId: string) {
  const d = outreach.drafts.create({ leadId, subject: "Hello", body: "Hi" });
  outreach.drafts.approve(d.id, d.revision, d.accountId);
  await send();
}

describe("texts are never empty (R1)", () => {
  const card = async (agentId: string, args: Record<string, unknown>) => {
    const tool = tools().find((t) => t.name === "propose_meeting")!;
    if (tool.kind !== "propose") throw new Error("not a propose tool");
    return actions.create(agentId, { taskId: "t" }, "propose_meeting", tool.plan(args));
  };
  const value = (id: string, name: string) => actions.get(id)!.fields.find((f) => f.name === name)!.value as string;

  it("fills and shows the texts of a card made without a time, before anything happens", async () => {
    const { agentId } = await ready();
    const c = await card(agentId, { lead_id: addLead().id, start: "tomorrow", link: null });
    expect(value(c.id, "body")).toBe("");
    expect(() => actions.approve(c.id, { start: FRI })).toThrow("Check the texts");
    expect(value(c.id, "body")).toContain(MEETING_LINK_MARKER);
    expect(value(c.id, "notice_body")).toContain(ANN);
    expect(meetings().list().changes).toEqual([]);
    expect(actions.approve(c.id).status).toBe("done");
  });

  it("does the same when the owner cleared a text", async () => {
    const { agentId } = await ready();
    const c = await card(agentId, { lead_id: addLead().id, start: FRI, link: null });
    expect(() => actions.approve(c.id, { body: " " })).toThrow("Check the texts");
    expect(value(c.id, "body")).toContain("Hi Ann");
    expect(meetings().list().changes).toEqual([]);
  });

  it("never approves an email that would be empty", async () => {
    await ready("ask");
    const c = await propose(addLead().id);
    for (const edit of [{ body: MEETING_LINK_MARKER }, { noticeBody: MEETING_LINK_MARKER }]) {
      const now = await meetings().update({ id: c.id, revision: change(c.id).revision, ...edit });
      expect(() => meetings().accept(c.id, now.revision)).toThrow("need a subject and a text");
    }
    for (const column of ["subject", "body", "notice_subject", "notice_body"]) {
      db.prepare("UPDATE meeting_changes SET subject = 's', body = 'x', notice_subject = 'n', notice_body = 'x'").run();
      db.prepare(`UPDATE meeting_changes SET ${column} = ''`).run();
      expect(() => meetings().accept(c.id, change(c.id).revision), column).toThrow("need a subject and a text");
    }
  });
});

describe("sending a meeting email again (R2)", () => {
  async function skippedNotice() {
    const { account } = await ready();
    const l = addLead();
    const c = await propose(l.id);
    await approve(c);
    const notice = draftOfPart(c.id, "owner");
    outreach.drafts.skip(notice.id, notice.revision);
    await send();
    return { l, c, account };
  }

  it("needs the revision and mailbox the owner saw", async () => {
    const { c } = await skippedNotice();
    const seen = change(c.id).parts.owner;
    await expect(meetings().retry(c.id, "owner", seen.revision! - 1, seen.accountId)).rejects.toThrow("changed since you saw it");
    await expect(meetings().retry(c.id, "owner")).rejects.toThrow("changed since you saw it");
    await expect(meetings().retry(c.id, "owner", seen.revision!, "other")).rejects.toThrow("mailbox changed");
  });

  it("refuses what was seen before the sender name changed", async () => {
    const { c, account } = await skippedNotice();
    const seen = change(c.id).parts.owner;
    outreach.accounts.setSenderName(account.id, "Alex");
    await expect(meetings().retry(c.id, "owner", seen.revision!, seen.accountId)).rejects.toThrow("changed since you saw it");
  });

  it("refuses once the meeting moved or was deleted", async () => {
    const moved = await skippedNotice();
    await approve(await propose(moved.l.id, MON));
    await expect(retry(moved.c.id, "owner")).rejects.toThrow("changed since this email");
    db.prepare("UPDATE meetings SET status = 'gone'").run();
    await expect(retry(moved.c.id, "owner")).rejects.toThrow("not there any more");
  });

  it("refuses once the time has passed, also for the plain retry and an unsure email", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    box.failNext = { error: new SendError("No.", "not_sent") };
    await send();
    const lead = draftOfPart(c.id, "lead");
    expect(lead.status).toBe("failed");
    later(2 * DAY);
    await expect(retry(c.id, "lead")).rejects.toThrow("time has passed");
    expect(() => outreach.drafts.retry(lead.id, lead.revision, lead.accountId)).toThrow("time has passed");
    db.prepare("UPDATE email_drafts SET status = 'unknown', message_id = '<x@y>', unsure_message_id = '<x@y>' WHERE id = ?").run(lead.id);
    await expect(outreach.sender.settleUnknown(lead.id, "send_again", lead.revision)).rejects.toThrow("time has passed");
    expect((await outreach.sender.settleUnknown(lead.id, "sent", lead.revision)).status).toBe("sent");
  });

  it("refuses the plain retry and a new approval for a deleted meeting", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    box.failNext = { error: new SendError("No.", "not_sent") };
    await send();
    db.prepare("UPDATE meetings SET status = 'gone'").run();
    const lead = draftOfPart(c.id, "lead");
    expect(() => outreach.drafts.retry(lead.id, lead.revision, lead.accountId)).toThrow("not there any more");
    const edited = outreach.drafts.update({ id: lead.id, revision: lead.revision, body: "Again" });
    expect(() => outreach.drafts.approve(edited.id, edited.revision, edited.accountId)).toThrow("not there any more");
  });

  it("does not send an approved one for a deleted meeting", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    db.prepare("UPDATE meetings SET status = 'gone'").run();
    await send();
    expect(box.sent).toEqual([]);
    expect(change(c.id).parts).toMatchObject({ lead: { state: "needs_approval" }, owner: { state: "needs_approval" } });
  });

  it("keeps the Message-ID of an unclear try", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    const lead = draftOfPart(c.id, "lead");
    db.prepare("UPDATE email_drafts SET status = 'skipped', unsure_message_id = '<first@x>' WHERE id = ?").run(lead.id);
    await retry(c.id, "lead");
    expect(db.prepare("SELECT unsure_message_id AS u FROM email_drafts WHERE id = ?").get(change(c.id).parts.lead.draftId!)).toEqual({ u: "<first@x>" });
  });
});

describe("they write again (R3)", () => {
  it("takes back the email to them when it was stored after the approval, whatever its date says", async () => {
    await ready();
    const l = addLead();
    const c = await underWay(l.id);
    incoming(l.id, { receivedAt: "2020-01-01T00:00:00.000Z" });
    await meetings().retry(c.id, "calendar");
    await send();
    expect([sentTo(ANN).length, sentTo(ME).length]).toEqual([0, 1]);
    expect(change(c.id).parts.lead).toMatchObject({ state: "needs_approval", error: expect.stringContaining("They wrote again") });
  });

  it("ignores what was stored before the approval and automatic replies", async () => {
    await ready();
    const l = addLead();
    incoming(l.id, { receivedAt: "2030-01-01T00:00:00.000Z" });
    const c = await underWay(l.id);
    incoming(l.id, { intent: "auto_reply" });
    await meetings().retry(c.id, "calendar");
    await expectOneEach();
  });

  it("makes a proposal that is not approved yet a new revision with a note", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    incoming(l.id, { intent: "auto_reply" });
    expect(change(c.id).revision).toBe(c.revision);
    incoming(l.id);
    expect(change(c.id).warnings.join(" ")).toContain("They wrote again");
    await expect(meetings().approve(c.id, c.revision)).rejects.toThrow("changed since you saw it");
  });
});

describe("a meeting that has started (R4)", () => {
  it("sends both emails back for approval; approved after that they go", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    later(2 * DAY);
    await send();
    expect(box.sent).toEqual([]);
    for (const part of ["lead", "owner"] as const) {
      expect(change(c.id).parts[part]).toMatchObject({ state: "needs_approval", error: expect.stringContaining("time has passed") });
      const d = draftOfPart(c.id, part);
      outreach.drafts.approve(d.id, d.revision, d.accountId);
    }
    await expectOneEach();
  });

  it("queues them for approval when it passed before they could be queued", async () => {
    await ready();
    const c = await propose(addLead().id);
    meetings().accept(c.id, c.revision);
    db.prepare("UPDATE meeting_changes SET cal_state = 'done', event_link = 'https://m.example.test/r'").run();
    later(2 * DAY);
    await meetings().run(c.id);
    expect(change(c.id).parts).toMatchObject({ lead: { state: "needs_approval" }, owner: { state: "needs_approval" } });
  });
});

describe("the meeting's own time (R5)", () => {
  it("is never offered", async () => {
    await ready("ask");
    const { l, meeting } = await booked("2026-01-16T10:00");
    const slots = await meetings().slots(l.id);
    expect(slots.map((x) => x.start)).not.toContain(meeting.start);
    expect((await meetings().move({ meetingId: meeting.id })).start).not.toBe(meeting.start);
  });

  it("is not what a lead asking for another time gets", async () => {
    await ready();
    const { l, meeting } = await booked("2026-01-16T10:00");
    const plan = await meetings().forReply(l.id, null, "msg", outreach.accounts.rows()[0].id);
    expect(plan!.kind).toBe("proposal");
    (plan as { commit: () => void }).commit();
    const [p] = meetings().list().changes.filter((x) => x.status === "proposed");
    expect(p.start).not.toBe(meeting.start);
    expect(p.options.map((o) => o.start)).not.toContain(meeting.start);
  });

  it("ends in an answer with a note when no proposal can be made", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    db.prepare("UPDATE meeting_changes SET event_id = 'kept'").run();
    const plan = await meetings().forReply(l.id, null, "msg", c.accountId);
    expect(plan).toMatchObject({ kind: "answer", note: expect.stringContaining("already in your calendar") });
  });
});

describe("an unclear event that was then touched (R6)", () => {
  /** The write got through, the answer and the first look were lost. */
  async function lost() {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    cals.failNext = { error: unclear(), done: true };
    const g = gate();
    cals.gate = g.open;
    const approving = approve(c);
    await until(() => writes().length === 1);
    cals.readError = new UserError("Offline.");
    g.release();
    await approving;
    cals.readError = null;
    cals.gate = null;
    return { l, c };
  }
  const drag = () => {
    cals.events[0].start = new Date(MON);
    cals.events[0].end = new Date(new Date(MON).getTime() + 30 * MINUTE);
  };

  it("proposes the time it has now and keeps the event", async () => {
    const { l, c } = await lost();
    drag();
    await meetings().retry(c.id, "calendar");
    expect(change(c.id)).toMatchObject({ status: "proposed", start: new Date(MON).toISOString() });
    expect(change(c.id).body).toContain(formatTime(new Date(MON)));
    expect(change(c.id).error).toContain("Your calendar has this event");
    await expect(meetings().update({ id: c.id, revision: change(c.id).revision, start: FRI })).rejects.toThrow("already in your calendar");
    await expect(propose(l.id, FRI)).rejects.toThrow("already in your calendar");
    await approve(change(c.id));
    expect([writes(), cals.events.length]).toEqual([["create"], 1]);
    await expectOneEach();
  });

  it("can be dropped, saying that the event stays", async () => {
    const { c } = await lost();
    drag();
    await expect(meetings().reject(c.id)).rejects.toThrow("Your calendar has this event");
    expect(box.sent).toEqual([]);
    expect(await meetings().reject(c.id)).toMatchObject({ status: "rejected", error: "The event stays in your calendar." });
  });

  it("books a new event when the old one is certainly deleted", async () => {
    const { c } = await lost();
    cals.events[0].deleted = true;
    const ref = () => (db.prepare("SELECT event_ref AS r FROM meeting_changes").get() as { r: string }).r;
    const before = ref();
    await meetings().retry(c.id, "calendar");
    expect(change(c.id)).toMatchObject({ status: "proposed", error: expect.stringContaining("deleted in your calendar") });
    expect(ref()).not.toBe(before);
    await approve(change(c.id));
    expect(cals.events.filter((e) => !e.deleted)).toHaveLength(1);
    await expectOneEach();
  });
});

describe("sign in again (R8)", () => {
  const signIn = (extra: object = {}) => outreach.accounts.signIn({ provider: "gmail", ...extra }, () => {});

  it("asks for the calendar again, starts on that account and takes no other", async () => {
    const { account } = await ready();
    // Another Google account without it, so "all of this kind had it" is not true.
    const other = await outreach.accounts.connect({ provider: "gmail", email: "two@acme.test", password: "x" });
    db.prepare("UPDATE mail_accounts SET auth = 'google' WHERE id = ?").run(other.id);
    asked.length = 0;
    await signIn({ accountId: account.id });
    expect(asked).toEqual([{ calendar: true, loginHint: ME }]);
    box.signedInAs = "else@acme.test";
    await expect(signIn({ accountId: account.id })).rejects.toThrow(`Sign in as ${ME}`);
    expect(outreach.accounts.list().map((a) => a.email)).not.toContain("else@acme.test");
  });

  it("never lets a sign-in without it overwrite the calendar permission", async () => {
    await ready();
    // A second account without it, so a plain sign-in no longer asks for the calendar by itself.
    const second = await outreach.accounts.connect({ provider: "gmail", email: "two@acme.test", password: "x" });
    db.prepare("UPDATE mail_accounts SET auth = 'google' WHERE id = ?").run(second.id);
    box.signedInAs = ME;
    await expect(signIn()).rejects.toThrow("Use Reconnect");
    expect(outreach.accounts.list().find((a) => a.email === ME)!.calendar).toBe(true);
  });
});

describe("length, names, lists and removed calendars (R11 to R14)", () => {
  it("keeps the length the event has in the calendar", async () => {
    await ready();
    const { l } = await booked();
    const c = await propose(l.id, MON);
    cals.events[0].end = new Date(new Date(FRI).getTime() + 60 * MINUTE);
    await expect(approve(c)).rejects.toThrow("changed in your calendar");
    expect(Date.parse(change(c.id).end) - Date.parse(change(c.id).start)).toBe(60 * MINUTE);
    await approve(change(c.id));
    expect(cals.events[0].end.getTime() - cals.events[0].start.getTime()).toBe(60 * MINUTE);
  });

  it("takes a changed length into a new proposal", async () => {
    await ready();
    const { l } = await booked();
    cals.events[0].end = new Date(new Date(FRI).getTime() + 45 * MINUTE);
    const c = await propose(l.id, MON);
    expect(Date.parse(c.end) - Date.parse(c.start)).toBe(45 * MINUTE);
  });

  it("never lets a lead's own data put the link anywhere", async () => {
    await ready("ask");
    for (const [i, name] of ["[Meeting\nlink] Ann", "[Meeting [Meeting link]link]", "[Meeting  [Meeting link]link]"].entries()) {
      const l = outreach.leads.add({ email: `m${i}@example.test`, name, description: "x", createdBy: "you" });
      db.prepare("UPDATE leads SET subject = 'About [Meeting [Meeting link]link]', last_outbound_at = ? WHERE id = ?").run(clock.toISOString(), l.id);
      const c = await propose(l.id, `2026-01-2${i}T11:00`);
      for (const t of [c.subject, c.noticeSubject]) expect(t).not.toContain(MEETING_LINK_MARKER);
      expect(c.body.split(MEETING_LINK_MARKER)).toHaveLength(2);
      expect(c.noticeBody.split(MEETING_LINK_MARKER)).toHaveLength(2);
    }
  });

  it("leaves no error on the lead when the notice fails", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    await approve(c);
    // Only the notice is due, so no later send to them clears anything.
    db.prepare("UPDATE email_drafts SET send_at = '2099-01-01T00:00:00.000Z' WHERE to_owner = 0").run();
    box.failNext = { error: new SendError("No.", "not_sent") };
    await send();
    expect([change(c.id).parts.owner.state, lead(l.id).error]).toEqual(["failed", null]);
  });

  it("drops a change from the list once its emails are skipped or the meeting is over", async () => {
    await ready();
    const c = await propose(addLead().id);
    await approve(c);
    const two = await propose(addLead("bo@example.test").id, MON);
    await approve(two);
    for (const part of ["lead", "owner"] as const) {
      const d = draftOfPart(c.id, part);
      outreach.drafts.skip(d.id, d.revision);
    }
    expect(meetings().list().changes.map((x) => x.id)).toEqual([two.id]);
    later(10 * DAY);
    expect(meetings().list().changes).toEqual([]);
  });

  it("books and moves by hand when the calendar's mailbox was removed, and says so", async () => {
    const { account } = await ready();
    const { l, meeting } = await booked();
    await outreach.accounts.connect({ provider: "gmail", email: "two@acme.test", password: "x" });
    await outreach.accounts.remove(account.id);
    db.prepare("UPDATE leads SET account_id = NULL").run();
    const move = await meetings().move({ meetingId: meeting.id, start: MON });
    expect(move).toMatchObject({ kind: "move", calendar: false });
    expect(move.warnings.join(" ")).toContain("your calendar isn't changed");
    await approve(move);
    expect(meetings().list({ leadId: l.id }).meetings[0]).toMatchObject({ inCalendar: false, start: new Date(MON).toISOString() });
    const fresh = await propose(addLead("bo@example.test").id, "2026-01-21T11:00");
    expect([fresh.calendar, fresh.warnings.join(" ")]).toEqual([false, expect.stringContaining("calendar's mailbox was removed")]);
  });

  it("moves a booked lead's meeting in link mode instead of offering the link", async () => {
    await ready();
    const { l } = await booked();
    meetings().setSettings({ mode: "link", bookingLink: "https://cal.example/sam" });
    const plan = await meetings().forReply(l.id, null, "msg", outreach.accounts.rows()[0].id);
    expect(plan!.kind).toBe("proposal");
  });

  it("lets a later question replace the booking link draft", async () => {
    await ready("ask");
    meetings().setSettings({ mode: "link", bookingLink: "https://cal.example/sam" });
    const l = addLead();
    await emailed(l.id);
    const ask_ = async (body: string) => {
      later(MINUTE);
      box.reply(ANN, body);
      await outreach.checkNow();
      await outreach.writer.tick();
      return outreach.drafts.list({ leadId: l.id, status: ["pending"] });
    };
    expect((await ask_("Can we have a call?"))[0].body).toContain("https://cal.example/sam");
    const open = await ask_("What does it cost?");
    expect(open).toHaveLength(1);
    expect(open[0].body).not.toContain("https://cal.example/sam");
  });

  it("reads only around a wished time far ahead", async () => {
    await ready();
    const l = addLead();
    cals.spans = [];
    const plan = await meetings().forReply(l.id, new Date("2027-03-03T11:00").toISOString(), "msg", outreach.accounts.rows()[0].id);
    expect(plan!.kind).toBe("proposal");
    expect(cals.spans).toHaveLength(2);
    expect(cals.spans.every((x) => x.end.getTime() - x.start.getTime() < 20 * DAY)).toBe(true);
  });
});

describe("while a meeting is being booked", () => {
  it("lets an email to them that was already approved wait, and no new one be made", async () => {
    await ready();
    const l = addLead();
    await emailed(l.id);
    const answer = outreach.drafts.create({ leadId: l.id, kind: "reply", subject: "Re", body: "Sure" });
    outreach.drafts.approve(answer.id, answer.revision, answer.accountId);
    const c = await underWay(l.id);
    await send();
    expect(sentTo(ANN)).toHaveLength(1);
    expect(outreach.drafts.get(answer.id)!.status).toBe("approved");
    db.prepare("UPDATE email_drafts SET status = 'skipped' WHERE id = ?").run(answer.id);
    expect(() => outreach.drafts.create({ leadId: l.id, body: "x", subject: "y" })).toThrow("being booked");
    expect(change(c.id).parts.calendar.state).toBe("failed");
  });

  it("writes no answer for them until it is booked", async () => {
    await ready();
    const l = addLead();
    await emailed(l.id);
    incoming(l.id, { body: "What does it cost?" });
    await underWay(l.id);
    await outreach.writer.tick();
    await outreach.writer.tick();
    expect(outreach.drafts.list({ leadId: l.id, status: ["pending"] })).toEqual([]);
    // It was read, only the answer waits.
    expect(db.prepare("SELECT step FROM lead_messages WHERE direction = 'in'").get()).toEqual({ step: "answer" });
    // And not tried either: a try would cost, and fail.
    expect(db.prepare("SELECT write_tries, write_error FROM leads").get()).toEqual({ write_tries: 0, write_error: null });
  });

  it("is not approved, and not queued, while an email to them is being sent or unsure", async () => {
    await ready();
    const l = addLead();
    const first = outreach.drafts.create({ leadId: l.id, subject: "Hello", body: "Hi" });
    const c = await propose(l.id);
    for (const status of ["sending", "unknown"]) {
      db.prepare("UPDATE email_drafts SET status = ?, approved_revision = revision WHERE id = ?").run(status, first.id);
      await expect(approve(c)).rejects.toThrow("may be on its way");
    }
    db.prepare("UPDATE email_drafts SET status = 'pending' WHERE id = ?").run(first.id);
    meetings().accept(c.id, change(c.id).revision);
    db.prepare("UPDATE meeting_changes SET cal_state = 'done', event_link = 'https://m.example.test/r'").run();
    db.prepare("UPDATE email_drafts SET status = 'unknown' WHERE id = ?").run(first.id);
    await meetings().run(c.id);
    expect(change(c.id).parts.lead.draftId).toBeNull();
    expect(change(c.id).parts.calendar.state).toBe("done");
    db.prepare("UPDATE email_drafts SET status = 'skipped' WHERE id = ?").run(first.id);
    await meetings().tick();
    await expectOneEach();
  });

  it("is refused when the address changed since the proposal", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    db.prepare("UPDATE leads SET email = 'new@example.test' WHERE id = ?").run(l.id);
    await expect(approve(c)).rejects.toThrow("address changed");
    expect(writes()).toEqual([]);
  });

  it("sends the notice only to the mailbox that sends it, and it stays approved when they write again", async () => {
    await ready();
    const l = addLead();
    const c = await propose(l.id);
    await approve(c);
    incoming(l.id);
    expect([change(c.id).parts.lead.state, change(c.id).parts.owner.state]).toEqual(["needs_approval", "waiting"]);
    db.prepare("UPDATE email_drafts SET to_email = 'x@evil.test' WHERE to_owner = 1").run();
    await send();
    expect(box.sent).toEqual([]);
    expect(change(c.id).parts.owner.state).toBe("needs_approval");
  });

  it("sees a time GrowMos took while the calendar was last read", async () => {
    await ready();
    const c = await propose(addLead().id);
    const other = addLead("bo@example.test");
    const calls = cals.calls;
    calls.push = (...items: string[]) => {
      if (items.includes("busy")) {
        db.prepare(
          "INSERT INTO meetings (id, lead_id, status, start_at, end_at, link, created_at, updated_at) VALUES ('m', ?, 'booked', ?, ?, '', ?, ?)",
        ).run(other.id, new Date(FRI).toISOString(), new Date("2026-01-16T12:00").toISOString(), clock.toISOString(), clock.toISOString());
      }
      return Array.prototype.push.apply(calls, items);
    };
    await expect(approve(c)).rejects.toThrow("taken in the meantime");
    expect(writes()).toEqual([]);
  });
});

describe("what the screens are told", () => {
  it("names the chosen mailbox of an email, also when it is broken or removed (R15)", async () => {
    const { account } = await ready("ask");
    const two = await outreach.accounts.connect({ provider: "gmail", email: "two@acme.test", password: "x" });
    const own = outreach.drafts.create({ leadId: addLead().id, subject: "Hello", body: "Hi" });
    expect(own.chosenAccountId).toBeNull();
    outreach.drafts.update({ id: own.id, revision: own.revision, accountId: two.id });
    const viaLead = addLead("bo@example.test").id;
    db.prepare("UPDATE leads SET account_id = ? WHERE id = ?").run(two.id, viaLead);
    const theirs = outreach.drafts.create({ leadId: viaLead, subject: "Hello", body: "Hi" });
    const chosen = () => [own.id, theirs.id].map((id) => outreach.drafts.get(id)!.chosenAccountId);
    db.prepare("UPDATE mail_accounts SET status = 'error' WHERE id = ?").run(two.id);
    expect(chosen()).toEqual([two.id, two.id]);
    expect(outreach.drafts.get(own.id)!.accountId).toBeNull();
    await outreach.accounts.remove(two.id);
    expect(chosen()).toEqual([two.id, two.id]);
    // A new choice replaces it.
    const now = outreach.drafts.get(own.id)!;
    expect(outreach.drafts.update({ id: own.id, revision: now.revision, accountId: account.id }).chosenAccountId).toBe(account.id);
  });

  it("marks a card that left something out (R16)", async () => {
    const { agentId } = await ready("ask");
    const run = (name: string, args: Record<string, unknown>, edits?: Parameters<ActionCards["approve"]>[1]) => {
      const tool = tools().find((t) => t.name === name)!;
      if (tool.kind !== "propose") throw new Error("not a propose tool");
      return actions.approve(actions.create(agentId, { taskId: "t" }, name, tool.plan(args)).id, edits);
    };
    const leads = (...emails: string[]) => ({ leads: emails.map((email) => ({ email, description: "x" })), send_at: null });
    expect(run("propose_add_leads", leads("a@example.test")).partly).toBe(false);
    const some = run("propose_add_leads", leads("b@example.test", "c@example.test"), {
      leads: [
        { key: "0", include: true },
        { key: "1", include: true, cells: { email: "typo@" } },
      ],
    });
    expect(some).toMatchObject({ status: "done", partly: true });
    expect(actions.get(some.id)!.partly).toBe(true);

    const ids = outreach.leads.list().leads.map((l) => l.id);
    for (const [name, prepare] of [
      ["propose_stop_leads", () => {}],
      ["propose_resume_leads", () => {}],
    ] as const) {
      prepare();
      const tool = tools().find((t) => t.name === name)!;
      if (tool.kind !== "propose") throw new Error("not a propose tool");
      const card = actions.create(agentId, { taskId: "t" }, name, tool.plan({ lead_ids: ids }));
      // One of them changed since the card was made.
      db.prepare("UPDATE leads SET status = ? WHERE id = ?").run(name === "propose_stop_leads" ? "stopped" : "sent", ids[0]);
      expect(actions.approve(card.id), name).toMatchObject({ status: "done", partly: true });
      db.prepare("UPDATE leads SET status = 'stopped' WHERE id = ?").run(ids[0]);
    }

    const drafts = ids.slice(0, 2).map((id) => {
      db.prepare("UPDATE leads SET status = 'scheduled' WHERE id = ?").run(id);
      return outreach.drafts.create({ leadId: id, subject: "Hello", body: "Hi" });
    });
    const tool = tools().find((t) => t.name === "propose_reschedule")!;
    if (tool.kind !== "propose") throw new Error("not a propose tool");
    const card = actions.create(agentId, { taskId: "t" }, tool.name, tool.plan({ draft_ids: drafts.map((d) => d.id), send_at: "2026-02-01 10:00" }));
    outreach.drafts.skip(drafts[0].id, drafts[0].revision);
    expect(actions.approve(card.id)).toMatchObject({ status: "done", partly: true });
  });
});

describe("Leads > Needs you", () => {
  const ids = () => outreach.leads.list({ attention: true }).leads.map((l) => l.id);

  it("counts a meeting to approve, an unfinished calendar part and the notice to the owner", async () => {
    await ready();
    const l = addLead();
    expect(ids()).toEqual([]);

    const c = await propose(l.id);
    expect(ids()).toEqual([l.id]);

    cals.failNext = { error: refused() };
    await approve(c).catch(() => {});
    expect(change(c.id).parts.calendar.state).toBe("failed");
    expect(ids()).toEqual([l.id]);

    await meetings().retry(c.id, "calendar");
    await send();
    expect(ids()).toEqual([]);

    // Only the copy for the owner went wrong: it is an email that waits for them like any other.
    db.prepare("UPDATE email_drafts SET status = 'failed' WHERE lead_id = ? AND to_owner = 1").run(l.id);
    expect(ids()).toEqual([l.id]);
  });
});
