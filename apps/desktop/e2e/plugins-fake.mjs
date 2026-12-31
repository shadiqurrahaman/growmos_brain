// End-to-end check of plugins through the real IPC (window.growmos) with the built-in test AI.
// No network, no key. Run after `npm run build`: node e2e/plugins-fake.mjs [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-plugins-"));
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

// Waits until a task has the wanted status.
const waitTask = (taskId, status) =>
  g(
    async ([id, st]) => {
      const t0 = Date.now();
      for (;;) {
        const t = (await window.growmos.tasks.get(id)).status;
        if (t === st) return t;
        if (Date.now() - t0 > 15000) throw new Error(`task ${id} is ${t}, wanted ${st}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    [taskId, status],
  );
const plugin = async (id) => (await g(() => window.growmos.plugins.list())).find((p) => p.id === id);

try {
  await page.waitForFunction(() => Boolean(window.growmos));
  let master, agent, taskId;

  await step("three plugins are available, WhatsApp is coming soon", async () => {
    const list = await g(() => window.growmos.plugins.list());
    assert.deepEqual(list.map((p) => `${p.id}:${p.state}`), ["content-writer:available", "video-script:available", "outreach:available", "whatsapp:coming_soon"]);
    assert.equal(await g(() => window.growmos.plugins.enable("whatsapp").then(() => "none", (e) => e.message)), "WhatsApp isn't available yet.");
    master = await g(() => window.growmos.master.info());
  });

  await step("the master offers a plugin and nothing is turned on", async () => {
    const m = await ask(master.chatId, "Can you enable outreach for me?");
    assert.equal(m.status, "ok");
    assert.equal(m.pluginOffer, "outreach");
    assert.equal(m.planId, null);
    assert.equal((await plugin("outreach")).state, "available");
    assert.equal((await g(() => window.growmos.agents.list())).length, 0);
    const stored = await g((id) => window.growmos.chats.messages(id), master.chatId);
    assert.equal(stored.at(-1).pluginOffer, "outreach");
    const soon = await ask(master.chatId, "Please enable whatsapp");
    assert.equal(soon.pluginOffer, null);
    assert.match(soon.content, /WhatsApp isn't available yet\./);
  });

  await step("enable creates the agent once and pushes plugins:changed", async () => {
    const out = await g(async () => {
      const events = [];
      const off = window.growmos.plugins.onChanged((l) => events.push(l));
      await window.growmos.plugins.enable("outreach");
      const second = await window.growmos.plugins.enable("outreach");
      await new Promise((r) => setTimeout(r, 200));
      off();
      return { second, events: events.length, agents: await window.growmos.agents.list() };
    });
    assert.equal(out.second.state, "enabled");
    assert.equal(out.second.setupPending, 3);
    assert.equal(out.events, 1);
    assert.deepEqual(out.agents.map((a) => a.name), ["Outreach"]);
    agent = out.agents[0];
  });

  await step("setup answers are saved and reach the agent's chat and task runs", async () => {
    await g(() => window.growmos.plugins.answer("outreach", "audience", "Bakery owners in Dhaka"));
    const p = await g(() => window.growmos.plugins.skip("outreach", "goal"));
    assert.deepEqual(p.setup.map((q) => q.status), ["answered", "skipped", "pending"]);
    const entry = await g((id) => window.growmos.kb.getEntry(id), p.setup[0].entryId);
    assert.equal(entry.title, "Who I want to reach");
    const reply = await ask(agent.defaultChatId, "Hello there");
    assert.match(reply.content, /I know the setup: Who I want to reach\./);
    const planned = await ask(master.chatId, "Please make a plan for a first message");
    const plan = await g((id) => window.growmos.plans.approve(id), planned.planId);
    taskId = plan.tasks[0].id;
    await waitTask(taskId, "review");
    const task = await g((id) => window.growmos.tasks.get(id), taskId);
    assert.match(task.results[0].content, /I know the setup: Who I want to reach\./);
  });

  await step("disable archives the agent and keeps chats and knowledge; send back is a plain message", async () => {
    const p = await g(() => window.growmos.plugins.disable("outreach"));
    assert.equal(p.state, "disabled");
    assert.equal(p.setup[0].answer, "Bakery owners in Dhaka");
    assert.equal((await g(() => window.growmos.agents.list())).length, 0);
    assert.equal((await g((id) => window.growmos.chats.messages(id), agent.defaultChatId)).length, 2);
    assert.equal(
      await g((id) => window.growmos.tasks.sendBack(id, "Shorter").then(() => "none", (e) => e.message), taskId),
      "This agent is turned off. Turn it on or restore it, then send the task back.",
    );
  });

  await step("enable brings the same agent back; archiving it by hand shows disabled", async () => {
    const p = await g(() => window.growmos.plugins.enable("outreach"));
    assert.deepEqual(p.agents.map((a) => a.id), [agent.id]);
    assert.equal(p.state, "enabled");
    await g((id) => window.growmos.agents.setStatus(id, "archived"), agent.id);
    assert.equal((await plugin("outreach")).state, "disabled");
  });

  await step("an agent created from a template becomes that plugin's agent", async () => {
    const a = await g(() => window.growmos.agents.create({ name: "Post Writer", template: "content-writer" }));
    const p = await plugin("content-writer");
    assert.equal(p.state, "enabled");
    assert.deepEqual(p.agents.map((x) => x.id), [a.id]);
  });

  console.log("plugins e2e passed");
} catch (err) {
  console.error("\nFAILED:", err);
  process.exitCode = 1;
} finally {
  await app.close();
}
