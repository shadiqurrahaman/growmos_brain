// Clicks through Home (master chat + plan card), Tasks, Approvals and the nav badges with the built-in test AI.
// Run after `npm run build`: node e2e/master-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-master-ui-"));
const app = await electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
    GROWMOS_FAKE_AI_DELAY_MS: "120",
    GROWMOS_DATA_DIR: join(tmp, "data"),
    GROWMOS_FILES_DIR: join(tmp, "files"),
    ...(process.argv[3] ? { GROWMOS_MODEL_DIR: resolve(process.argv[3]) } : {}),
  },
});
const page = await app.firstWindow();
page.on("console", (m) => m.type() === "error" && console.log("[renderer error]", m.text()));
await page.setViewportSize({ width: 1360, height: 860 }).catch(() => {});
const step = async (name, fn) => {
  process.stdout.write(`- ${name} … `);
  await fn();
  console.log("ok");
};
// Drawers slide in; wait until they stop moving before taking a picture.
const shot = async (name) => {
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};
const nav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name }).click();
const T = 30_000;
const ask = async (text) => {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByLabel("Message", { exact: true }).press("Enter");
};
const planCards = () => page.getByRole("region", { name: "Plan" });

try {
  await page.waitForFunction(() => Boolean(window.growmos));

  await step("home: empty master chat, status tiles", async () => {
    await page.evaluate(() => window.growmos.agents.create({ name: "Post Writer", card: { job: "Writes posts" } }));
    await nav("My agents");
    await nav("Home");
    await page.getByText("What should the team do?").waitFor();
    await page.getByRole("button", { name: "Plugins 0" }).waitFor();
    await page.getByRole("button", { name: "Waiting for you 0" }).waitFor();
    await page.getByPlaceholder("Ask your team…").waitFor();
    await shot("40-home-empty");
  });

  await step("asking for a plan shows a plan card to approve", async () => {
    await ask("Please make a plan to promote my new offer");
    await planCards().getByText("Needs approval").waitFor({ timeout: T });
    await page.getByRole("button", { name: "Waiting for you 1" }).waitFor();
    await page.getByRole("navigation", { name: "Main" }).getByLabel("1 waiting").waitFor();
    await shot("41-plan-pending");
  });

  await step("edit a task, create the suggested agent", async () => {
    const row = page.getByRole("group", { name: "Write the first draft" });
    await row.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Title", { exact: true }).fill("Write the launch post");
    await page.getByLabel("Due").fill("2026-12-30");
    await shot("42-plan-editing");
    await page.getByRole("button", { name: "Save task" }).click();
    await page.getByRole("group", { name: "Write the launch post" }).waitFor();
    await page.getByRole("button", { name: "Create Reel Planner" }).click();
    await page.getByText("Reel Planner created").first().waitFor();
    await page.getByRole("button", { name: "Create Reel Planner" }).waitFor({ state: "detached" });
  });

  await step("approve: tasks run with live status chips", async () => {
    await page.getByRole("button", { name: "Approve" }).click();
    await planCards().getByText("Approved", { exact: true }).waitFor();
    await planCards().getByText("Working").first().waitFor({ timeout: T });
    await shot("43-plan-approved-live");
    await planCards().getByText("Ready for review").first().waitFor({ timeout: T });
    await page.getByRole("button", { name: "Waiting for you 2" }).waitFor({ timeout: T });
    await page.getByRole("button", { name: "Ready for review 2" }).waitFor();
  });

  await step("task drawer: send back, then accept", async () => {
    await planCards().getByRole("button", { name: "Open task Write the launch post" }).click();
    await page.getByRole("button", { name: "Accept" }).waitFor();
    await page.getByText("Fake result for task \"Write the launch post\"").waitFor();
    await shot("44-drawer-review");
    await page.getByRole("button", { name: "Send back" }).click();
    await page.getByLabel("Feedback", { exact: true }).fill("Shorter please");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "Version 2" }).waitFor({ timeout: T });
    await page.getByText("Revised after feedback: Shorter please").waitFor();
    await shot("45-drawer-version2");
    await page.getByRole("button", { name: "Accept" }).click();
    await page.getByText("Accepted").first().waitFor();
    await page.getByRole("button", { name: "Accept" }).waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("tasks page: filter, drawer, accept the other result", async () => {
    await nav("Tasks");
    await page.getByRole("table", { name: "Tasks" }).waitFor();
    await shot("46-tasks-all");
    await page.getByRole("button", { name: "Ready for review" }).click();
    await page.getByRole("row", { name: /Design the follow-up reel/ }).click();
    await page.getByRole("button", { name: "Accept" }).waitFor();
    await shot("47-tasks-drawer-review");
    await page.getByRole("button", { name: "Accept" }).click();
    await page.getByText("Accepted").first().waitFor();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("row", { name: /Design the follow-up reel/ }).waitFor();
    await page.getByRole("row", { name: /Write the launch post/ }).waitFor();
  });

  await step("approvals: all clear", async () => {
    await nav("Approvals");
    await page.getByText("All clear").waitFor();
    await page.getByRole("navigation", { name: "Main" }).getByLabel(/waiting/).waitFor({ state: "detached" });
    await shot("48-approvals-clear");
  });

  await step("second plan shows in Approvals; approve there", async () => {
    await nav("Home");
    await ask("Another plan please");
    await planCards().getByText("Needs approval").waitFor({ timeout: T });
    // Its Reel Planner task is auto-assigned to the agent created earlier: no Create button.
    assert.equal(await page.getByRole("button", { name: "Create Reel Planner" }).count(), 0);
    await nav("Approvals");
    await page.getByRole("region", { name: "Plans" }).waitFor();
    await shot("49-approvals-plan");
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("region", { name: "Results to review" }).waitFor({ timeout: T });
    await shot("50-approvals-review");
    await nav("Tasks");
    await page.getByRole("row", { name: /Design the follow-up reel/ }).first().getByText("Reel Planner").first().waitFor();
    assert.equal(await page.evaluate(async () => (await window.growmos.tasks.list({ status: "needs_agent" })).length), 0);
    assert.equal(await page.evaluate(async () => (await window.growmos.agents.list()).filter((a) => a.name === "Reel Planner").length), 1);
  });

  await step("third plan asks for a new agent and is approved", async () => {
    await nav("Home");
    await ask("Another plan with a new agent please");
    await planCards().getByText("Needs approval").last().waitFor({ timeout: T });
    await nav("Approvals");
    await page.getByRole("region", { name: "Plans" }).waitFor();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByRole("region", { name: "Plans" }).waitFor({ state: "detached", timeout: T });
  });

  await step("needs agent: drawer offers Assign and Create agent", async () => {
    await nav("Tasks");
    await page.getByRole("button", { name: "Needs agent" }).click();
    await page.getByRole("row").nth(1).click();
    await page.getByRole("button", { name: "Assign", exact: true }).waitFor();
    await page.getByRole("button", { name: "Create Story Planner" }).waitFor();
    await shot("51-drawer-needs-agent");
    await page.getByLabel("Agent", { exact: true }).selectOption({ label: "Post Writer" });
    await page.getByRole("button", { name: "Assign", exact: true }).click();
    await page.getByText("Assigned").first().waitFor();
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("failed task: Retry works", async () => {
    await page.getByRole("button", { name: "Ready for review" }).click();
    await page.getByRole("row", { name: /Write the first draft/ }).waitFor({ timeout: T });
    // The test AI never fails, so mark the task failed in the throwaway database.
    const db = new DatabaseSync(join(tmp, "data", "growmos.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("UPDATE tasks SET status='failed', error='The AI could not answer. Please try again.' WHERE title='Write the first draft'").run();
    db.close();
    await nav("Home");
    await nav("Tasks");
    await page.getByRole("button", { name: "Failed" }).click();
    await page.getByRole("row", { name: /Write the first draft/ }).click();
    await page.getByText("The AI could not answer. Please try again.").waitFor();
    await shot("52-drawer-failed");
    await page.getByRole("button", { name: "Retry" }).click();
    await page.getByRole("button", { name: "Accept" }).waitFor({ timeout: T });
    await page.getByRole("button", { name: "Accept" }).click();
    await page.getByText("Accepted").first().waitFor();
    await page.getByRole("button", { name: "Close" }).click();
  });

  await step("a suggested fix also counts and clears the badge", async () => {
    const agents = await page.evaluate(() => window.growmos.agents.list());
    await page.evaluate(async (id) => {
      const chat = (await window.growmos.agents.get(id)).defaultChatId;
      const done = new Promise((r) => {
        const off = window.growmos.chats.onEvent((e) => e.type === "done" && (off(), r(e.message.id)));
      });
      await window.growmos.chats.send({ chatId: chat, text: "Write one line" });
      const mid = await done;
      await window.growmos.suggestions.submitFeedback({ messageId: mid, feedback: "Shorter" });
    }, agents[0].id);
    await nav("Approvals");
    await page.getByRole("region", { name: "Agent fixes" }).waitFor();
    await shot("53-approvals-mixed");
    await page.getByRole("button", { name: "Reject" }).click();
    await page.getByRole("region", { name: "Agent fixes" }).waitFor({ state: "detached" });
    // The other results (second and third plan) still wait: accept them from the list.
    await page.waitForFunction(async () => (await window.growmos.tasks.list({ status: ["working", "queued"] })).length === 0, null, { timeout: T });
    for (let n = 0; n < 6; n++) {
      if ((await page.evaluate(async () => (await window.growmos.tasks.waitingCount()).reviews)) === 0) break;
      const review = page.getByRole("button", { name: /^Review / });
      await review.first().waitFor({ timeout: T });
      await review.first().click();
      await page.getByRole("button", { name: "Accept" }).click();
      await page.getByText("Accepted").first().waitFor();
      await page.getByRole("button", { name: "Close" }).click();
    }
    await page.getByText("All clear").waitFor({ timeout: T });
  });

  console.log("\nAll steps passed. Screenshots:", shots);
} catch (err) {
  await shot("failure-master-ui").catch(() => {});
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
