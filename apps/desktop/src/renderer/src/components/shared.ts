import { useEffect, useRef, useState } from "react";

// Small helpers that the base and the plugins share.

/** Newest read wins: an older answer that arrives late is dropped. */
export function useLatest() {
  const seq = useRef(0);
  return () => {
    const mine = ++seq.current;
    return () => mine === seq.current;
  };
}

/** True when a date-time field holds a half-typed value (which reads as empty). */
export const halfTyped = (el: HTMLInputElement | null) => el?.validity.badInput === true;

/** How long a button that acts stays off after its card appeared or moved, and after what it shows changed. */
export const MOVED_MS = 700;
export const CHANGED_MS = 1500;

/** On for a moment whenever `value` changes while on screen; with `initial` also right after appearing. */
export function useLock(value: string, ms: number, initial = false): boolean {
  const [state, setState] = useState({ value, locked: initial, n: 0 });
  if (state.value !== value) setState({ value, locked: true, n: state.n + 1 });
  useEffect(() => {
    if (!state.locked) return;
    const t = setTimeout(() => setState((x) => ({ ...x, locked: false })), ms);
    return () => clearTimeout(t);
  }, [state.locked, state.n, ms]);
  return state.locked || state.value !== value;
}

/** A short stand-in for "everything above": it changes when that list does. */
export function hashOf(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return String(h);
}

/** The card after this one in the same list, else the heading: where the keyboard goes when a card is dealt with. */
export function nextFocus(card: HTMLElement | null): () => void {
  const scope = card?.closest("[data-focus-scope]");
  const cards = [...(scope?.querySelectorAll<HTMLElement>("[data-email-card]") ?? [])];
  const next = cards[cards.indexOf(card!) + 1];
  return () => {
    const at = document.activeElement;
    // Only when the owner has not gone somewhere else meanwhile.
    if (at && at !== document.body && !card?.contains(at)) return;
    (next?.isConnected ? next : scope?.querySelector<HTMLElement>("[data-focus-home]"))?.focus();
  };
}

/** A web page the engine gave: opens in the normal browser, and only http or https. */
export const openWeb = (url: string) => {
  if (/^https?:\/\//i.test(url)) window.open(url, "_blank");
};
