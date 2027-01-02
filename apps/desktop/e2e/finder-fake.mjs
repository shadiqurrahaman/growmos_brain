// End-to-end check of the lead finder through the real IPC with the built-in test AI and a web in memory.
// No network, no key, no email leaves the PC. Run after `npm run build`: node e2e/finder-fake.mjs [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-finder-"));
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
const until = async (what, fn) => {
  const t0 = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - t0 > 20_000) throw new Error(`never: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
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
  let chatId, card, searchId, found;

  await step("enable outreach and connect a test mailbox", async () => {
    await g(() => window.growmos.plugins.enable("outreach"));
    chatId = (await g(() => window.growmos.agents.list())).find((a) => a.name === "Outreach").defaultChatId;
    await g(() => window.growmos.mail.connect({ provider: "gmail", email: "me@acme.test", password: "test", senderName: "Sam" }));
    const options = await g(() => window.growmos.finder.options());
    assert.deepEqual([options.available, options.usedToday, options.dailyLimit], [true, 0, 5]);
  });

  await step("the chat makes a card; nothing is searched before it is approved", async () => {
    const m = await ask(chatId, "Please search new leads: dental clinics in Bristol");
    assert.equal(m.status, "ok");
    [card] = await g((id) => window.growmos.actions.list({ messageId: id }), m.id);
    assert.equal(card.status, "proposed");
    assert.equal(card.approveLabel, "Start search");
    assert.equal((await g(() => window.growmos.finder.list())).length, 0);
  });

  await step("approving it searches once, and adds no lead", async () => {
    const done = await g((id) => window.growmos.actions.approve(id), card.id);
    assert.equal(done.status, "done", done.result);
    await assert.rejects(g((id) => window.growmos.actions.approve(id), card.id));
    const searches = await g(() => window.growmos.finder.list());
    assert.equal(searches.length, 1);
    searchId = searches[0].id;
    await until("search done", async () => (await g(() => window.growmos.finder.list()))[0].status === "done");
    assert.equal((await g(() => window.growmos.outreach.numbers())).newSearches, 1);
    found = await g((id) => window.growmos.finder.get(id), searchId);
    assert.deepEqual(found.candidates.map((c) => c.state), ["ready", "ready", "no_email"]);
    assert.equal(found.candidates[0].proofUrl, "https://bright-smile.example.test/team");
    assert.equal((await g(() => window.growmos.outreach.numbers())).newSearches, 0);
    assert.equal((await g(() => window.growmos.leads.list())).total, 0);
  });

  await step("the agent can read the results", async () => {
    const m = await ask(chatId, "Show me the lead search results");
    assert.match(m.content, /lead_search_results/);
  });

  await step("add two; nothing is written until Write email, then both wait for approval", async () => {
    const result = await g(
      ([id, ids]) => window.growmos.finder.add(id, ids),
      [searchId, found.candidates.map((c) => c.id)],
    );
    assert.equal(result.added, 2);
    assert.equal(result.skipped.length, 1);
    assert.equal((await g(() => window.growmos.leads.list())).total, 2);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await g(() => window.growmos.outreach.drafts({}))).length, 0);
    const ids = (await g(() => window.growmos.leads.list())).leads.map((l) => l.id);
    assert.equal(await g((list) => window.growmos.outreach.writeFirst(list), ids), 2);
    const drafts = await until("two drafts", async () => {
      const list = await g(() => window.growmos.outreach.drafts({}));
      return list.length === 2 && list;
    });
    assert.deepEqual(drafts.map((d) => [d.kind, d.status]), [["first", "pending"], ["first", "pending"]]);
    assert.equal((await g(() => window.growmos.mail.accounts()))[0].sentToday, 0);
  });
} finally {
  await app.close();
}
console.log("Lead finder: all steps passed");
