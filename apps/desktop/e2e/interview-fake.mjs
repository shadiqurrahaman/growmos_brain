// End-to-end check of the profile interview through the real IPC (window.growmos) with the built-in test AI.
// No network, no key. Run after `npm run build`: node e2e/interview-fake.mjs [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-interview-"));
const electronPath = createRequire(import.meta.url)("electron");
const app = await electron.launch({
  executablePath: electronPath,
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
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
// Sends a chat message and returns the finished assistant message.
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

try {
  await page.waitForFunction(() => Boolean(window.growmos));
  let pushed;

  await step("8 questions in 3 blocks, all pending, nothing saved", async () => {
    const s = await g(() => window.growmos.interview.status());
    assert.equal(s.total, 8);
    assert.deepEqual([s.answered, s.skipped, s.pending, s.done], [0, 0, 8, false]);
    assert.deepEqual([...new Set(s.questions.map((q) => q.blockName))], ["You & your business", "Your customers", "Your voice"]);
    assert.ok(s.questions.every((q) => q.text && q.hint && q.entryId === null && q.answer === null));
    const tables = await g(() => window.growmos.kb.listTables());
    assert.ok(tables.every((t) => t.entryCount === 0));
  });

  await step("answering saves a knowledge entry and pushes interview:changed", async () => {
    const out = await g(async () => {
      const events = [];
      const off = window.growmos.interview.onChanged((s) => events.push(s));
      await window.growmos.interview.answer("about", "I teach yoga online");
      const s = await window.growmos.interview.answer("language", "Bangla and English");
      await new Promise((r) => setTimeout(r, 200));
      off();
      return { s, events: events.length };
    });
    assert.equal(out.s.answered, 2);
    assert.ok(out.events >= 2);
    const about = out.s.questions.find((q) => q.id === "about");
    assert.equal(about.status, "answered");
    const entry = await g((id) => window.growmos.kb.getEntry(id), about.entryId);
    assert.equal(entry.title, "About me");
    assert.equal(entry.content, "I teach yoga online");
  });

  await step("an edit in Knowledge shows in the interview and is pushed", async () => {
    const s0 = await g(() => window.growmos.interview.status());
    const about = s0.questions.find((q) => q.id === "about");
    const entry = await g((id) => window.growmos.kb.getEntry(id), about.entryId);
    pushed = await g(async (e) => {
      const events = [];
      const off = window.growmos.interview.onChanged((s) => events.push(s));
      await window.growmos.kb.saveEntry({ id: e.id, tableId: e.tableId, title: e.title, content: "I teach yoga and breathwork", baseVersion: e.version });
      await new Promise((r) => setTimeout(r, 200));
      off();
      return events;
    }, entry);
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].questions.find((q) => q.id === "about").answer, "I teach yoga and breathwork");
  });

  await step("the owner summary reaches an agent chat and the master chat", async () => {
    const agent = await g(() => window.growmos.agents.create({ name: "Post Writer", template: "content-writer" }));
    const chat = (await g((id) => window.growmos.chats.list(id), agent.id))[0];
    const reply = await ask(chat.id, "Hello there");
    assert.equal(reply.status, "ok");
    assert.match(reply.content, /I know the owner: About, Language\./);
    const master = await g(() => window.growmos.master.info());
    const mreply = await ask(master.chatId, "Hello master");
    assert.match(mreply.content, /I know the owner: About, Language\./);
  });

  await step("skip, hide the reminder, and a deleted entry makes the question pending again", async () => {
    let s = await g(() => window.growmos.interview.skip("problems"));
    assert.equal(s.skipped, 1);
    s = await g(() => window.growmos.interview.hideReminder());
    assert.ok(s.reminderHiddenUntil && new Date(s.reminderHiddenUntil).getTime() > Date.now());
    const about = s.questions.find((q) => q.id === "about");
    const events = await g(async (id) => {
      const ev = [];
      const off = window.growmos.interview.onChanged((x) => ev.push(x));
      await window.growmos.kb.deleteEntry(id);
      await new Promise((r) => setTimeout(r, 200));
      off();
      return ev;
    }, about.entryId);
    assert.equal(events.length, 1);
    s = await g(() => window.growmos.interview.status());
    assert.equal(s.questions.find((q) => q.id === "about").status, "pending");
    assert.equal(s.answered, 1);
  });

  await step("pasted text becomes drafts that are not saved", async () => {
    const before = await g(() => window.growmos.interview.status());
    const drafts = await g(() => window.growmos.interview.extract("I run Zen Yoga. My beginner course costs $120."));
    assert.deepEqual(drafts.map((d) => d.questionId), ["about", "offer"]);
    const after = await g(() => window.growmos.interview.status());
    assert.equal(after.answered, before.answered);
    // The owner edits a draft and confirms it with answer().
    const s = await g((d) => window.growmos.interview.answer(d.questionId, d.text + " (edited)"), drafts[1]);
    assert.equal(s.questions.find((q) => q.id === "offer").answer, "My beginner course costs $120. (edited)");
  });

  await step("an older entry is suggested and can be adopted without a duplicate", async () => {
    const offers = (await g(() => window.growmos.kb.listTables())).find((t) => t.name === "tones");
    const old = await g((id) => window.growmos.kb.saveEntry({ tableId: id, title: "linkedin ton", content: "plain" }), offers.id);
    const s = await g(() => window.growmos.interview.status());
    const offer = s.questions.find((x) => x.id === "voice");
    assert.equal(offer.suggestion.entryId, old.id);
    assert.equal(offer.suggestion.title, "linkedin ton");
    const after = await g((a) => window.growmos.interview.answer("voice", a.text, a.version, a.id), { text: "plain", version: old.version, id: old.id });
    const o2 = after.questions.find((x) => x.id === "voice");
    assert.equal(o2.entryId, old.id);
    assert.equal(o2.suggestion, null);
    assert.equal((await g((id) => window.growmos.kb.listEntries(id), offers.id)).length, 2); // the Language answer + the adopted entry, no duplicate
  });

  await step("errors are plain sentences", async () => {
    assert.equal(await g(() => window.growmos.interview.answer("voice", "  ").then(() => "none", (e) => e.message)), "Write your answer first, or skip this question.");
    assert.equal(await g(() => window.growmos.interview.extract("").then(() => "none", (e) => e.message)), "Paste some text first.");
    // A stale baseVersion is refused (the entry is at version 1 after the first answer below).
    await g(() => window.growmos.interview.answer("voice", "Warm"));
    const stale = await g(() => window.growmos.interview.answer("voice", "Warm and calm", 99).then(() => "none", (e) => e.message));
    assert.match(stale, /changed while you were editing/);
    const same = await g(() => window.growmos.interview.answer("voice", "Warm"));
    assert.equal(same.questions.find((q) => q.id === "voice").version, 2);
  });

  console.log("interview e2e passed");
} catch (err) {
  console.error("\nFAILED:", err);
  process.exitCode = 1;
} finally {
  await app.close();
}
