// End-to-end check of the master agent, plans and tasks through the real IPC (window.growmos) with the built-in test AI.
// No network, no key. Run after `npm run build`: node e2e/master-fake.mjs [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-master-"));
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
// Waits (inside the window) until a push event matches.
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

try {
  await page.waitForFunction(() => Boolean(window.growmos));
  let master, writer, plan;

  await step("the master exists and is not in the agent list", async () => {
    master = await g(() => window.growmos.master.info());
    assert.equal(master.agent.kind, "master");
    assert.ok(master.chatId);
    writer = await g(() => window.growmos.agents.create({ name: "Post Writer", template: "content-writer" }));
    const list = await g(() => window.growmos.agents.list());
    assert.deepEqual(list.map((a) => a.name), ["Post Writer"]);
    const err = await g((id) => window.growmos.agents.setStatus(id, "archived").then(() => "none", (e) => e.message), master.agent.id);
    assert.equal(err, "The master agent can't be archived.");
  });

  await step("asking the master for a plan stores a pending plan on the message", async () => {
    const result = await g(async (chatId) => {
      const events = [];
      const off = window.growmos.chats.onEvent((e) => events.push(e));
      const sent = await window.growmos.chats.send({ chatId, text: "Please make a plan to promote my new offer" });
      await new Promise((resolve) => {
        const t = setInterval(() => events.some((e) => e.type === "done" || e.type === "error") && (clearInterval(t), resolve()), 25);
      });
      off();
      return { sent, last: events.at(-1) };
    }, master.chatId);
    assert.equal(result.last.type, "done");
    const planId = result.last.message.planId;
    assert.ok(planId, "the finished message carries planId");
    plan = await g((id) => window.growmos.plans.get(id), planId);
    assert.equal(plan.status, "pending");
    assert.equal(plan.messageId, result.sent.assistantMessage.id);
    assert.deepEqual(plan.tasks.map((t) => t.status), ["draft", "draft"]);
    assert.equal(plan.tasks[0].agentId, writer.id);
    assert.equal(plan.tasks[1].agentId, null);
    assert.equal(plan.tasks[1].suggestedAgent.name, "Reel Planner");
    assert.deepEqual(await g(() => window.growmos.tasks.waitingCount()), { plans: 1, reviews: 0, suggestions: 0, drafts: 0, actions: 0, meetings: 0, total: 1 });
    assert.equal((await g(() => window.growmos.tasks.list({ status: ["working", "queued"] }))).length, 0);
  });

  await step("edit and approve: the task with an agent runs and waits for review", async () => {
    plan = await g((a) => window.growmos.plans.update({ id: a.id, tasks: [{ id: a.taskId, title: "Write the launch post" }] }), { id: plan.id, taskId: plan.tasks[0].id });
    assert.equal(plan.tasks[0].title, "Write the launch post");
    const approved = await g((id) => window.growmos.plans.approve(id), plan.id);
    assert.equal(approved.status, "approved");
    assert.deepEqual(approved.tasks.map((t) => t.status), ["working", "needs_agent"]);
    await waitTask(plan.tasks[0].id, "review");
    const d = await g((id) => window.growmos.tasks.get(id), plan.tasks[0].id);
    assert.match(d.results[0].content, /Fake result for task "Write the launch post"/);
    assert.deepEqual(d.events.map((e) => e.kind), ["planned", "approved", "started", "ready"]);
    assert.equal((await g(() => window.growmos.tasks.waitingCount())).reviews, 1);
  });

  await step("send back makes version 2, then accept finishes it", async () => {
    const id = plan.tasks[0].id;
    await g((i) => window.growmos.tasks.sendBack(i, "Shorter please"), id);
    await g(async (i) => {
      const t0 = Date.now();
      while ((await window.growmos.tasks.get(i)).results.length < 2) {
        if (Date.now() - t0 > 15000) throw new Error("no version 2");
        await new Promise((r) => setTimeout(r, 50));
      }
    }, id);
    await waitTask(id, "review");
    const d = await g((i) => window.growmos.tasks.get(i), id);
    assert.equal(d.results[1].feedback, "Shorter please");
    assert.match(d.results[1].content, /Revised after feedback: Shorter please/);
    assert.equal((await g((i) => window.growmos.tasks.accept(i), id)).status, "done");
  });

  await step("the suggested agent is created in one click and its task runs", async () => {
    const id = plan.tasks[1].id;
    const agent = await g((i) => window.growmos.tasks.createSuggestedAgent(i), id);
    assert.equal(agent.name, "Reel Planner");
    await waitTask(id, "review");
    assert.equal((await g((i) => window.growmos.tasks.get(i), id)).agentId, agent.id);
    assert.deepEqual((await g(() => window.growmos.agents.list())).map((a) => a.name), ["Post Writer", "Reel Planner"]);
  });

  await step("a rejected plan cancels its tasks; events are pushed", async () => {
    const out = await g(async (chatId) => {
      const pushed = [];
      const off = window.growmos.tasks.onEvent((e) => pushed.push(e));
      const done = new Promise((resolve) => {
        const o = window.growmos.chats.onEvent((e) => e.type === "done" && (o(), resolve(e.message)));
      });
      await window.growmos.chats.send({ chatId, text: "Another plan please" });
      const msg = await done;
      const rejected = await window.growmos.plans.reject(msg.planId);
      await new Promise((r) => setTimeout(r, 300)); // pushed events can arrive just after the reply
      off();
      return { rejected, pushed };
    }, master.chatId);
    assert.equal(out.rejected.status, "rejected");
    assert.deepEqual(out.rejected.tasks.map((t) => t.status), ["cancelled", "cancelled"]);
    assert.ok(out.pushed.some((e) => e.type === "plan"));
    assert.ok(out.pushed.some((e) => e.type === "task" && e.task.status === "cancelled"));
    assert.equal((await g(() => window.growmos.plans.list({ status: "pending" }))).length, 0);
  });

  await step("errors are plain sentences", async () => {
    const msg = await g(() => window.growmos.tasks.accept("nope").then(() => "none", (e) => e.message));
    assert.equal(msg, "That task no longer exists.");
  });

  console.log("master e2e passed");
} catch (err) {
  console.error("\nFAILED:", err);
  process.exitCode = 1;
} finally {
  await app.close();
}
