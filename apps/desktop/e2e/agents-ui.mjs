// Clicks through the agent screens with the built-in test AI (no key, no network).
// Run after `npm run build`: node e2e/agents-ui.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-ui-"));
const app = await electron.launch({
  executablePath: createRequire(import.meta.url)("electron"),
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
    GROWMOS_FAKE_AI: "1",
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
const shot = (name) => page.screenshot({ path: join(shots, `${name}.png`) });
const nav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("button", { name }).click();

try {
  await step("My agents starts empty", async () => {
    await nav("My agents");
    await page.getByText("No agents yet").waitFor();
    await shot("20-agents-empty");
  });

  await step("settings shows AI section in fake mode", async () => {
    await nav("Settings");
    await page.getByText("Fake mode", { exact: true }).waitFor();
    await page.locator("button[aria-pressed=true]").first().waitFor();
    await page.getByLabel("Claude key").fill("sk-ant-test-key-1234");
    await page.getByRole("listitem", { name: "Claude" }).getByRole("button", { name: "Save key" }).click();
    await page.getByText("Key saved").first().waitFor();
    await page.getByRole("listitem", { name: "Claude" }).getByText("\u2022\u2022\u2022\u20221234").waitFor();
    await page.getByRole("listitem", { name: "Claude" }).getByRole("button", { name: "Test" }).waitFor();
    await shot("21-settings-ai");
  });

  await step("an agent from a template becomes its plugin's agent and opens there", async () => {
    await nav("My agents");
    await page.getByRole("button", { name: "New agent" }).click();
    await page.locator("[role=dialog] button", { hasText: "Content writer" }).click();
    await page.getByLabel("Name", { exact: true }).waitFor();
    await shot("22-new-agent-form");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { name: "Content writer" }).waitFor();
    await page.getByRole("tab", { name: "Chat" }).waitFor();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Content writer" }).waitFor();
    await nav("My agents");
    await page.getByText("No agents yet").waitFor();
  });

  await step("describe the job drafts an agent of my own", async () => {
    await nav("My agents");
    await page.getByRole("button", { name: "New agent" }).click();
    // CSS locators inside a freshly opened dialog: role queries can miss it while Fluent updates aria-hidden.
    await page.locator("[role=dialog] button", { hasText: "Describe the job" }).click();
    const desc = page.locator("[role=dialog] textarea");
    await desc.fill("Writes my weekly newsletter in a friendly voice");
    await shot("23-describe");
    // CSS locator: Fluent briefly marks a re-opened dialog aria-hidden when it follows another dialog closing.
    const draft = page.locator("button", { hasText: /^Draft$/ });
    await draft.waitFor();
    await draft.click();
    await page.locator("[role=dialog] textarea").nth(1).waitFor();
    await page.locator("[role=dialog] input").first().fill("Newsletter");
    await page.locator("[role=dialog] button", { hasText: /^Create$/ }).click();
    await page.locator("[role=dialog]").waitFor({ state: "detached" });
    await page.getByRole("heading", { name: "Newsletter" }).waitFor();
  });

  await step("chat streams an answer", async () => {
    await page.getByLabel("Message", { exact: true }).fill("Write **bold** about coffee");
    await page.getByLabel("Message", { exact: true }).press("Enter");
    await page.getByRole("button", { name: "Stop" }).waitFor({ timeout: 5000 }).catch(() => {});
    await page.getByRole("button", { name: "Send" }).waitFor({ timeout: 30_000 });
    await page.locator("strong", { hasText: "bold" }).first().waitFor();
    if ((await page.locator("strong", { hasText: "bold" }).count()) < 1) throw new Error("markdown not rendered");
    await page.getByRole("button", { name: "Copy" }).first().click();
    await page.getByText("Copied").first().waitFor();
    await shot("24-chat-answer");
  });

  await step("feedback makes a suggestion; approve saves version 2", async () => {
    await page.getByRole("button", { name: "Needs a fix" }).first().click();
    await page.getByLabel("What should change?").fill("Too long, keep it under 50 words");
    await page.getByRole("button", { name: "Suggest fix" }).click();
    await page.getByRole("region", { name: "Suggested change" }).waitFor();
    await shot("25-suggestion-compact");
    await page.getByRole("button", { name: "Changes" }).click();
    await shot("25b-suggestion-expanded");
    await page.getByRole("button", { name: "Changes" }).click();
    await nav("Approvals");
    await page.getByRole("region", { name: "Suggested change" }).waitFor();
    await shot("26-approvals");
    await nav("My agents");
    await page.getByRole("main").getByRole("button", { name: /Newsletter/ }).click();
    await page.getByRole("button", { name: "Approve" }).click();
    await page.getByText("Saved as version 2").first().waitFor();
  });

  await step("role card and history", async () => {
    await page.getByRole("tab", { name: "Role card" }).click();
    await page.getByLabel("Job").waitFor();
    const profile = page.getByRole("checkbox", { name: "profile" });
    const before = await profile.isChecked();
    await page.getByText("profile", { exact: true }).click();
    if ((await profile.isChecked()) === before) throw new Error("clicking a table name did not toggle it");
    await page.getByText("profile", { exact: true }).click();
    await page.getByRole("combobox", { name: "Model" }).click();
    await page.getByRole("option", { name: /Balanced/ }).first().waitFor();
    await shot("27b-role-card-model");
    await page.keyboard.press("Escape");
    await shot("27-role-card");
    await page.getByRole("tab", { name: "History" }).click();
    await page.getByRole("button", { name: "Restore" }).first().click();
    await page.getByText(/Version 1 restored/).first().waitFor();
    await shot("28-history");
  });

  await step("agents list shows the agent, home the plugin", async () => {
    await nav("My agents");
    await page.getByRole("main").getByRole("button", { name: /Newsletter/ }).waitFor();
    await shot("29-agents-list");
    await nav("Home");
    await page.getByRole("button", { name: "Plugins 1" }).waitFor();
    await shot("30-home");
  });
  console.log("\nAll steps passed. Screenshots:", shots);
} catch (err) {
  await shot("failure-ui").catch(() => {});
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
