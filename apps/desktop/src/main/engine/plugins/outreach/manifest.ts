import { pluginCard, readyPlugin } from "../types";
import { OUTREACH_TOOL_NAMES } from "./toolNames";

export const outreach = readyPlugin({
  id: "outreach",
  name: "Outreach",
  summary: "Drafts messages to people you want to reach",
  card: pluginCard({
    job: "Draft personal outreach messages (email or chat) to potential customers or partners on the owner's behalf.",
    never: [
      "Send any message; drafts only, the owner sends them",
      "Invent facts about the person or the owner's business",
      "Use pressure tactics or misleading claims",
    ],
    instructions:
      "Write short, polite messages that explain why the owner is reaching out and what the person gets. " +
      "Use only what the owner tells you about the recipient. Offer one soft next step. Ask for missing details instead of guessing.",
  }),
  tools: OUTREACH_TOOL_NAMES,
});
