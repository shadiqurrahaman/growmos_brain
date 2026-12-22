/** Anything that changes what waits for the owner (suggestions) pings this so the nav badge re-reads the count. */
export const WAITING_CHANGED = "growmos:waiting-changed";
export function pingWaiting(): void {
  window.dispatchEvent(new Event(WAITING_CHANGED));
}
