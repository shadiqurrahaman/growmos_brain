import { useSyncExternalStore } from "react";

/**
 * Screen state that lives outside the components, by id: a live update that moves a card, closing a drawer or changing
 * page never throws away typed text or hides that an AI rewrite is still running.
 */
export function keyed<T>() {
  let state: Record<string, T> = {};
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  const get = () => state;
  return {
    get,
    set(id: string, value: T | undefined) {
      const { [id]: old, ...rest } = state;
      if (old === value) return;
      state = value === undefined ? rest : { ...rest, [id]: value };
      listeners.forEach((fn) => fn());
    },
    /** One entry: only its own changes draw the caller again. */
    useOne: (id: string): T | undefined => useSyncExternalStore(subscribe, () => state[id]),
    /** Something worked out from all entries; `select` must return a string, number or boolean. */
    useSelect: <R extends string | number | boolean>(select: (all: Record<string, T>) => R): R => useSyncExternalStore(subscribe, () => select(state)),
  };
}
