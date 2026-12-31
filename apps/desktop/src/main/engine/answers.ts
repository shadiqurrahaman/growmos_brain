import type { KbEntry } from "@growmos/shared";
import { ENTRY_CONTENT_MAX, UserError, type KnowledgeStore } from "./knowledge";

/**
 * Owner answers that live only in a knowledge entry (profile interview, plugin setup): the rules shared by both.
 */

/** An answer is a knowledge entry, so it may be as long as one. */
export const MAX_ANSWER_CHARS = ENTRY_CONTENT_MAX;

export function cleanAnswer(text: unknown): string {
  const answer = typeof text === "string" ? text.trim() : "";
  if (!answer) throw new UserError("Write your answer first, or skip this question.");
  if (answer.length > MAX_ANSWER_CHARS) throw new UserError(`That answer is too long (max ${MAX_ANSWER_CHARS.toLocaleString()} characters).`);
  return answer;
}

/**
 * A new version of the linked entry, or a new entry when there is none. `link` runs in the same transaction,
 * so a failure can never leave a duplicate behind.
 */
export function saveAnswer(
  store: KnowledgeStore,
  a: {
    current: KbEntry | null;
    /** Where a new entry goes (only asked for when there is no current one). */
    target: () => { tableId: string; title: string };
    answer: string;
    baseVersion?: number;
    reason: string;
    link: (entryId: string) => void;
  },
): KbEntry {
  const { current } = a;
  const entry = current
    ? { id: current.id, tableId: current.tableId, title: current.title, baseVersion: a.baseVersion ?? current.version }
    : a.target();
  return store.saveEntry({ ...entry, content: a.answer, reason: a.reason, by: "you" }, a.link);
}
