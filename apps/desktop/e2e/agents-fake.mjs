// End-to-end check of the agents engine through the real IPC (window.growmos) with the built-in test AI.
// No network, no key. Run after `npm run build`: node e2e/agents-fake.mjs [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-agents-"));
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

try {
  await page.waitForFunction(() => Boolean(window.growmos));

  await step("AI status in test mode", async () => {
    const s = await g(() => window.growmos.ai.status());
    assert.equal(s.fake, true);
    assert.equal(s.hasKey, true);
    assert.deepEqual(Object.keys(s).sort(), ["canStoreKey", "defaultModel", "defaultModelAuto", "fake", "hasKey", "keyUnreadable", "providers"]);
    assert.equal((await g(() => window.growmos.ai.testConnection())).limitRemaining, null);
    assert.ok((await g(() => window.growmos.ai.listModels())).length > 0);
  });

  await step("templates and draft from a description", async () => {
    const t = await g(() => window.growmos.agents.templates());
    assert.deepEqual(t.map((x) => x.id), ["content-writer", "video-script", "outreach"]);
    const d = await g(() => window.growmos.agents.draftFromDescription("Answer customer emails kindly"));
    assert.match(d.card.job, /customer emails/);
    assert.equal((await g(() => window.growmos.agents.list())).length, 0);
  });

  let agent;
  await step("create an agent from a template", async () => {
    await g(async () => {
      const tables = await window.growmos.kb.listTables();
      await window.growmos.kb.saveEntry({ tableId: tables.find((x) => x.name === "tones").id, title: "My voice", content: "Warm, casual and short." });
    });
    agent = await g(() => window.growmos.agents.create({ name: "Post Writer", template: "content-writer" }));
    assert.equal(agent.version, 1);
    assert.ok(agent.card.knowledgeTables.includes("post_writer"));
  });

  await step("chat streams events and stores the answer", async () => {
    const result = await g(async (a) => {
      const events = [];
      const off = window.growmos.chats.onEvent((e) => events.push(e));
      const sent = await window.growmos.chats.send({ chatId: a.defaultChatId, text: "Write a casual post about my voice" });
      await new Promise((resolve) => {
        const t = setInterval(() => events.some((e) => e.type === "done" || e.type === "error") && (clearInterval(t), resolve()), 25);
      });
      off();
      return { sent, events, messages: await window.growmos.chats.messages(a.defaultChatId) };
    }, agent);
    const deltas = result.events.filter((e) => e.type === "delta");
    assert.ok(deltas.length > 2, "several streamed deltas");
    assert.ok(deltas.every((e) => e.messageId === result.sent.assistantMessage.id && e.chatId === agent.defaultChatId));
    assert.equal(result.events.at(-1).type, "done");
    const reply = result.messages[1];
    assert.equal(reply.status, "ok");
    assert.equal(reply.content, deltas.map((e) => e.text).join(""));
    assert.deepEqual(reply.sources.map((s) => s.title), ["My voice"]);
    assert.ok(reply.tokensOut > 0);
    agent.replyId = reply.id;
  });

  await step("stop keeps the partial answer", async () => {
    const m = await g(async (a) => {
      let first;
      const gotDelta = new Promise((r) => (first = r));
      const off = window.growmos.chats.onEvent((e) => e.type === "delta" && first());
      await window.growmos.chats.send({ chatId: a.defaultChatId, text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen" });
      await gotDelta;
      await window.growmos.chats.stop(a.defaultChatId);
      off();
      await new Promise((r) => setTimeout(r, 300));
      return (await window.growmos.chats.messages(a.defaultChatId)).at(-1);
    }, agent);
    assert.equal(m.status, "stopped");
    assert.ok(m.content.length > 0);
  });

  await step("feedback suggestion approve creates version 2; rollback creates version 3", async () => {
    const s = await g((id) => window.growmos.suggestions.submitFeedback({ messageId: id, feedback: "Too long" }), agent.replyId);
    assert.equal(s.status, "pending");
    const updated = await g((id) => window.growmos.suggestions.approve(id), s.id);
    assert.equal(updated.version, 2);
    const back = await g((id) => window.growmos.agents.rollback(id, 1), agent.id);
    assert.equal(back.version, 3);
    assert.equal(back.card.instructions, agent.card.instructions);
  });

  await step("errors reach the screen as plain sentences", async () => {
    const msg = await g(() => window.growmos.agents.create({ name: "", template: "outreach" }).then(() => "no error", (e) => e.message));
    assert.equal(msg, "The name can't be empty.");
  });

  console.log("agents e2e passed");
} catch (err) {
  console.error("\nFAILED:", err);
  process.exitCode = 1;
} finally {
  await app.close();
}
