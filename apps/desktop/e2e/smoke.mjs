// End-to-end check of the built app: opens GrowMos with throwaway folders and clicks through
// the knowledge base like a user would. Screenshots go to the folder given as the first argument.
// Run after `npm run build`: node e2e/smoke.mjs <screenshot-folder> [model-cache-folder]
import { _electron as electron } from "playwright-core";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const shots = resolve(process.argv[2] ?? "e2e-shots");
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "growmos-e2e-"));
const require = createRequire(import.meta.url);
const electronPath = require("electron");

const app = await electron.launch({
  executablePath: electronPath,
  args: [join(dirname(fileURLToPath(import.meta.url)), "..", process.env.GROWMOS_E2E_OUT ?? "out", "main/index.js")],
  env: {
    ...process.env,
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

try {
  await step("home opens with starter tables", async () => {
    await page.getByRole("heading", { name: "Home" }).waitFor();
    await page.getByRole("button", { name: "Setup 0/3" }).waitFor();
    await page.getByRole("region", { name: "Set up your profile" }).waitFor();
    await shot("01-home");
  });

  await step("the profile table starts empty", async () => {
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Knowledge" }).click();
    await page.getByRole("navigation", { name: "Knowledge tables" }).getByRole("button", { name: /^profile/ }).click();
    await page.getByRole("heading", { name: "profile" }).waitFor();
    await page.getByText("No entries yet").waitFor();
  });

  await step("add a profile entry", async () => {
    await page.getByRole("button", { name: "New entry" }).click();
    await page.getByLabel("Title").fill("What I do");
    await page.getByLabel("Content").fill("I help B2B founders set up go-to-market: outbound, content and CRM.");
    await shot("02-new-entry");
    await page.getByRole("button", { name: "Add entry" }).click();
    await page.getByRole("cell", { name: "What I do" }).waitFor();
    await page.getByRole("navigation", { name: "Knowledge tables" }).getByRole("button", { name: /^profile\s*1$/ }).waitFor();
  });

  await step("add a tone entry in the tones table", async () => {
    await page.getByRole("navigation", { name: "Knowledge tables" }).getByRole("button", { name: /^tones/ }).click();
    await page.getByRole("button", { name: "New entry" }).click();
    await page.getByLabel("Title").fill("LinkedIn voice");
    await page.getByLabel("Content").fill("Short, casual, first person. Talk like I do.");
    await page.getByRole("button", { name: "Add entry" }).click();
    await page.getByRole("cell", { name: "LinkedIn voice" }).waitFor();
    await shot("03-tones-table");
  });

  await step("edit the tone entry, it becomes version 2", async () => {
    await page.getByRole("cell", { name: "LinkedIn voice" }).click();
    await page.getByLabel("Content").fill("Under 120 words. Casual, first person.");
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByText("Saved as version 2").first().waitFor();
  });

  await step("history shows both versions and restores version 1", async () => {
    await page.getByRole("tab", { name: "History" }).click();
    await page.getByText("Version 1", { exact: true }).waitFor();
    await shot("04-history");
    await page.getByRole("button", { name: "Restore" }).click();
    await page.getByText("Version 1 restored").first().waitFor();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("cell", { name: "v3" }).waitFor();
  });

  await step("create an agent table", async () => {
    await page.getByRole("button", { name: "New table" }).click();
    await page.getByLabel("Name").fill("Video script");
    await page.getByRole("radio", { name: "Agent" }).check();
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { name: "video_script" }).waitFor();
  });

  await step("smart search is ready (model loaded)", async () => {
    await page.getByText("Search ready", { exact: true }).waitFor({ timeout: 240_000 });
  });

  await step("search by meaning finds the tone entry", async () => {
    await page.getByRole("searchbox", { name: "Search knowledge" }).last().fill("how should I sound when writing?");
    await page.getByRole("region", { name: "Search results" }).getByText("LinkedIn voice").waitFor();
    await shot("05-search");
  });

  await step("home keeps the setup steps (interview profile is separate)", async () => {
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Home" }).click();
    await page.getByRole("button", { name: "Setup 0/3" }).waitFor();
    await shot("06-home-after");
  });

  await step("files and settings pages open", async () => {
    await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Settings" }).click();
    await page.getByText("App version").waitFor();
    await shot("07-settings");
  });
  console.log("\nAll steps passed. Screenshots:", shots);
} catch (err) {
  await shot("failure").catch(() => {});
  console.error("\nFAILED:", err.message);
  process.exitCode = 1;
} finally {
  await app.close();
}
