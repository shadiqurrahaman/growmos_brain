import { useSyncExternalStore } from "react";

/** What the Leads page shows of the lead finder: nothing (the leads), the list of searches, or one search. */
export type FinderView = null | { searchId: string | null };

let view: FinderView = null;
const listeners = new Set<(v: FinderView) => void>();
const subscribe = (fn: (v: FinderView) => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function showFinder(next: FinderView) {
  view = next;
  listeners.forEach((fn) => fn(next));
}

/** For the shell: a screen asked to see search results (from a proposal card, anywhere). */
export const onShowFinder = (open: () => void) => subscribe((v) => v && open());

export const useFinderView = () => useSyncExternalStore(subscribe, () => view);
