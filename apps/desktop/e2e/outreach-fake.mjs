// End-to-end check of outreach through the real IPC (window.growmos) with the built-in test AI and a mailbox in memory.
// No network, no key, no email leaves the PC. Run after `npm run build`: node e2e/outreach-fake.mjs [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-outreach-"));
const csv = join(tmp, "leads.csv");
writeFileSync(csv, "to,name,company,description\nimp@example.test,Imp,Co,Runs a shop\nbad,,,x\n");
// The fake mailbox reads replies from this file: each one answers the last email sent to that address.
const mailFile = join(tmp, "inbox.json");
const calendarFile = join(tmp, "calendar.json");
const electronPath = createRequire(import.meta.url)("electron");
const app = await electron.launch({
  executablePath: electronPath,
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
    GROWMOS_FAKE_IMPORT_FILE: csv,
    GROWMOS_FAKE_MAIL_FILE: mailFile,
    GROWMOS_FAKE_SIGN_IN: "1",
    GROWMOS_FAKE_CALENDAR_FILE: calendarFile,
    GROWMOS_DATA_DIR: join(tmp, "data"),
    GROWMOS_FILES_DIR: join(tmp, "files"),
    ...(process.argv[2] ? { GROWMOS_MODEL_DIR: resolve(process.argv[2]) } : {}),
  },
});
const page = await app.firstWindow();
const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `);
  await fn();
  console.log("ok");
};
const g = (fn, arg) => page.evaluate(fn, arg);
const ask = (chatId, text) =>
  g(
    async ([id, t]) => {
      const done = new Promise((resolve) => {
        const off = window.growmos.chats.onEvent((e) => (e.type === "done" || e.type === "error") && (off(), resolve(e)));
      });
      await window.growmos.chats.send({ chatId: id, text: t });
      return (await done).message;
    },
    [chatId, text],
  );
const waitDraft = (id, status) =>
  g(
    async ([draftId, st]) => {
      const t0 = Date.now();
      for (;;) {
        const d = (await window.growmos.outreach.drafts({ status: st })).find((x) => x.id === draftId);
        if (d) return d;
        if (Date.now() - t0 > 15000) throw new Error(`draft never became ${st}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    [id, status],
  );

/** The open email of a lead, once it has this kind and status. */
const draftOf = (leadId, kind, status) =>
  g(
    async ([id, k, st]) => {
      const t0 = Date.now();
      for (;;) {
        const d = (await window.growmos.outreach.drafts({ leadId: id })).find((x) => x.kind === k && x.status === st);
        if (d) return d;
        if (Date.now() - t0 > 15000) throw new Error(`no ${st} ${k} email`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    [leadId, kind, status],
  );

try {
  await page.waitForFunction(() => Boolean(window.growmos));
  let agent, chatId, leadId, draft;

  await step("enable outreach and connect a test mailbox", async () => {
    await g(() => window.growmos.plugins.enable("outreach"));
    agent = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach");
    chatId = agent.defaultChatId;
    const account = await g(() => window.growmos.mail.connect({ provider: "gmail", email: "me@acme.test", password: "test", senderName: "Sam" }));
    assert.equal(account.status, "ok");
    assert.equal(account.isDefault, true);
    assert.equal(account.senderName, "Sam");
    assert.deepEqual(await g(() => window.growmos.mail.signInOptions()), { google: true, microsoft: false });
    const list = await g((id) => window.growmos.agentTools.list(id), agent.id);
    assert.equal(list.length, 13);
  });

  await step("chat makes a card; approving it adds the lead", async () => {
    const m = await ask(chatId, "Please add lead ann@example.test");
    assert.equal(m.status, "ok");
    const [card] = await g((id) => window.growmos.actions.list({ messageId: id }), m.id);
    assert.equal(card.status, "proposed");
    assert.equal((await g(() => window.growmos.leads.list())).total, 0);
    assert.equal((await g(() => window.growmos.tasks.waitingCount())).actions, 1);
    const done = await g((id) => window.growmos.actions.approve(id), card.id);
    assert.equal(done.status, "done", done.result);
    leadId = (await g(() => window.growmos.leads.list())).leads[0].id;
  });

  await step("nothing is written by itself; Write email writes the first one, which waits for approval", async () => {
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await g((id) => window.growmos.outreach.drafts({ leadId: id }), leadId)).length, 0);
    assert.equal(await g((id) => window.growmos.outreach.writeFirst([id]), leadId), 1);
    draft = await draftOf(leadId, "first", "pending");
    assert.match(draft.body, /Sam$/);
    assert.equal((await g(() => window.growmos.tasks.waitingCount())).plugins.outreach, 1);
  });

  await step("edit, approve for later, move to now, fake send", async () => {
    const edited = await g(
      (d) => window.growmos.outreach.updateDraft({ id: d.id, revision: d.revision, body: "Edited by me" }),
      draft,
    );
    assert.equal(edited.revision, 2);
    await g((d) => window.growmos.outreach.reschedule([{ id: d.id, revision: d.revision }], "2099-01-01T10:00"), edited);
    const results = await g((d) => window.growmos.outreach.approve([{ id: d.id, revision: d.revision, accountId: d.accountId }]), edited);
    assert.equal(results[0].ok, true, results[0].error);
    await waitDraft(draft.id, "approved");
    await g((d) => window.growmos.outreach.reschedule([{ id: d.id, revision: d.revision }], ""), edited);
    await waitDraft(draft.id, "sent");
    const detail = await g((id) => window.growmos.leads.get(id), leadId);
    assert.equal(detail.status, "sent");
    assert.equal(detail.messages.at(-1).body, "Edited by me");
    assert.equal((await g(() => window.growmos.mail.accounts()))[0].sentToday, 1);
  });

  await step("a reply arrives: an answer is drafted, approved and sent", async () => {
    writeFileSync(mailFile, JSON.stringify([{ id: "r1", from: "ann@example.test", body: "What does it cost?" }]));
    await g(() => window.growmos.outreach.checkNow());
    const answer = await draftOf(leadId, "reply", "pending");
    assert.match(answer.body, /What does it cost/);
    assert.equal(answer.incoming.body, "What does it cost?");
    const lead = await g((id) => window.growmos.leads.get(id), leadId);
    assert.deepEqual([lead.status, lead.intent, lead.summary], ["replied", "question", "Fake summary: question."]);
    const [result] = await g((d) => window.growmos.outreach.approve([{ id: d.id, revision: d.revision, accountId: d.accountId }]), answer);
    assert.equal(result.ok, true, result.error);
    await waitDraft(answer.id, "sent");
    const detail = await g((id) => window.growmos.leads.get(id), leadId);
    assert.deepEqual(detail.messages.map((m) => m.direction), ["out", "in", "out"]);
    assert.ok((await g(() => window.growmos.mail.accounts()))[0].checkedAt);
  });

  await step("chat drafts an email; it waits for its own approval", async () => {
    const later = await g(() =>
      window.growmos.leads.add({ email: "later@example.test", description: "Next year", sendAt: "2099-01-01 10:00" }),
    );
    const m = await ask(chatId, "Please draft email to later@example.test");
    const [card] = await g((id) => window.growmos.actions.list({ messageId: id }), m.id);
    assert.equal(card.tool, "propose_email");
    assert.equal((await g((id) => window.growmos.actions.approve(id), card.id)).status, "done");
    const own = await draftOf(later.id, "first", "pending");
    const rewritten = await g((d) => window.growmos.outreach.rewrite(d.id, d.revision, "Make it shorter"), own);
    assert.equal(rewritten.revision, own.revision + 1);
    assert.match(rewritten.body, /Make it shorter/);
  });

  await step("settings, sender name and removing the mailbox", async () => {
    const settings = await g(() => window.growmos.outreach.setSettings({ secondWaitDays: 4 }));
    assert.deepEqual(settings, { followups: true, firstWaitDays: 3, secondWaitDays: 4 });
    const [account] = await g(() => window.growmos.mail.accounts());
    const [renamed] = await g((id) => window.growmos.mail.setSenderName(id, "Alex"), account.id);
    assert.equal(renamed.senderName, "Alex");
    assert.deepEqual(await g((id) => window.growmos.mail.remove(id), account.id), []);
    assert.equal((await g((id) => window.growmos.leads.get(id), leadId)).messages.length, 3);
  });

  await step("import a file with a preview", async () => {
    const preview = await g(() => window.growmos.leads.importPreview());
    assert.deepEqual(preview.rows.map((r) => Boolean(r.problem)), [false, true]);
    const result = await g((t) => window.growmos.leads.importCommit(t, [2]), preview.token);
    assert.equal(result.added, 1);
    assert.equal((await g(() => window.growmos.outreach.numbers())).leads, 3);
  });

  /** A weekday at least three days ahead, inside the default working hours, as the owner would write it. */
  const weekday = (skip, hour) => {
    const d = new Date();
    let left = 3 + skip;
    while (left > 0) {
      d.setDate(d.getDate() + 1);
      if (d.getDay() !== 0 && d.getDay() !== 6) left--;
    }
    d.setHours(hour, 0, 0, 0);
    const two = (n) => String(n).padStart(2, "0");
    return { at: d.toISOString(), text: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(hour)}:00` };
  };
  const proposal = () =>
    g(async () => {
      const t0 = Date.now();
      for (;;) {
        const c = (await window.growmos.meetings.list()).changes.find((x) => x.status === "proposed");
        if (c) return c;
        if (Date.now() - t0 > 15000) throw new Error("no meeting was proposed");
        await new Promise((r) => setTimeout(r, 50));
      }
    });
  const bothSent = (changeId) =>
    g(async (id) => {
      const t0 = Date.now();
      for (;;) {
        const c = (await window.growmos.meetings.list()).meetings.length && (await window.growmos.meetings.get(id));
        if (c && c.parts.calendar.state === "done" && c.parts.lead.state === "done" && c.parts.owner.state === "done") return c;
        if (Date.now() - t0 > 15000) throw new Error(`the meeting never finished: ${JSON.stringify(c && c.parts)}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    }, changeId);
  const events = () => JSON.parse(readFileSync(calendarFile, "utf8"));
  const meetingMails = async (id) =>
    (await g((leadId) => window.growmos.outreach.drafts({ leadId }), id)).filter((d) => d.meetingId && d.status === "sent");
  let meetLead;
  const first = weekday(0, 14);
  const second = weekday(1, 15);

  await step("sign in with a calendar and set up meetings", async () => {
    const account = await g(() => window.growmos.mail.signIn({ provider: "gmail", calendar: true, senderName: "Sam" }));
    assert.equal(account.calendar, true);
    const settings = await g((id) => window.growmos.meetings.setSettings({ mode: "calendar", calendarAccountId: id }), account.id);
    assert.deepEqual([settings.mode, settings.calendarProblem], ["calendar", null]);
    meetLead = (await g(() => window.growmos.leads.add({ email: "meet@example.test", name: "Mia", description: "Wants to talk" }))).id;
    await g((id) => window.growmos.outreach.writeFirst([id]), meetLead);
    const hello = await draftOf(meetLead, "first", "pending");
    await g((d) => window.growmos.outreach.approve([{ id: d.id, revision: d.revision, accountId: d.accountId }]), hello);
    await waitDraft(hello.id, "sent");
  });

  await step("they ask for a time: proposal, one approval, event and two emails", async () => {
    const waiting = (await g(() => window.growmos.tasks.waitingCount())).plugins.outreach; // the email to later@
    writeFileSync(mailFile, JSON.stringify([{ id: "m1", from: "meet@example.test", body: `Can we have a call ${first.text}?` }]));
    await g(() => window.growmos.outreach.checkNow());
    const change = await proposal();
    assert.deepEqual([change.kind, change.start, change.leadId], ["book", first.at, meetLead]);
    assert.match(change.body, /\[Meeting link\]/);
    assert.equal((await g(() => window.growmos.tasks.waitingCount())).plugins.outreach, waiting + 1);
    assert.equal((await meetingMails(meetLead)).length, 0);
    await g((c) => window.growmos.meetings.approve(c.id, c.revision), change);
    const done = await bothSent(change.id);
    assert.equal(events().length, 1);
    const mails = await meetingMails(meetLead);
    assert.deepEqual(mails.map((d) => d.toOwner).sort(), [false, true]);
    assert.ok(mails.every((d) => d.body.includes(done.link) && !d.body.includes("[Meeting link]")));
    assert.equal((await g((id) => window.growmos.leads.get(id), meetLead)).status, "meeting_booked");
    assert.equal((await g(() => window.growmos.tasks.waitingCount())).plugins.outreach, waiting);
  });

  await step("they ask to move: the same event moves, two more emails", async () => {
    const [before] = events();
    writeFileSync(mailFile, JSON.stringify([{ id: "m2", from: "meet@example.test", body: `Can we have the call ${second.text} instead?` }]));
    await g(() => window.growmos.outreach.checkNow());
    const change = await proposal();
    assert.deepEqual([change.kind, change.oldStart, change.start], ["move", first.at, second.at]);
    assert.equal(events()[0].start, before.start);
    await g((c) => window.growmos.meetings.approve(c.id, c.revision), change);
    await bothSent(change.id);
    const after = events();
    assert.equal(after.length, 1);
    assert.deepEqual([after[0].id, after[0].start], [before.id, second.at]);
    assert.equal((await meetingMails(meetLead)).length, 4);
    const { meetings } = await g(() => window.growmos.meetings.list());
    assert.deepEqual(meetings.map((m) => m.start), [second.at]);
  });

  await step("disable stops outreach", async () => {
    await g(() => window.growmos.plugins.disable("outreach"));
    assert.equal((await g(() => window.growmos.outreach.numbers())).active, false);
  });
} finally {
  await app.close();
}
console.log("Outreach: all steps passed");
