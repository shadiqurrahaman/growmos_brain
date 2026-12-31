import { useRef, useState } from "react";
import { errorText } from "./notify";

/** Typed but not saved. `base` is the answer version on screen when the typing started. */
export type Draft = { text: string; base: number | undefined };

/** What the question dialogs (profile interview, plugin setup) share: a draft per question, one save at a time. */
export function useDrafts(notify: (message: string, intent?: "success" | "error") => void) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);
  // A ref too: a second Enter or Esc can arrive before the next render.
  const saving = useRef(false);

  const type = (id: string, text: string, version: number | null | undefined) =>
    setDrafts((all) => ({ ...all, [id]: { text, base: id in all ? all[id].base : (version ?? undefined) } }));
  const drop = (id: string) => setDrafts(({ [id]: _, ...rest }) => rest);

  /** Runs one save and drops the draft. On failure shows why and returns false. */
  async function run(id: string, fn: () => Promise<unknown>, latestVersion: () => Promise<number | null | undefined>) {
    saving.current = true;
    setBusy(true);
    try {
      await fn();
      drop(id);
      return true;
    } catch (err) {
      notify(errorText(err), "error");
      // A stale edit: show the newer answer. Any other refusal keeps what was typed.
      if (drafts[id] && ((await latestVersion()) ?? undefined) !== drafts[id].base) drop(id);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return { drafts, type, drop, run, busy, saving };
}
