/** "just now", "5 min ago", "2 hours ago", "yesterday", "3 days ago", then a date. */
export function timeAgo(iso: string, now = Date.now()): string {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

const two = (n: number) => String(n).padStart(2, "0");

/** "3 Jan 10:00" in the PC's local time (with the year when it is not this one). */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year })} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The value of a date-time field, local time. */
export const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** A local "YYYY-MM-DDTHH:MM" that is a real moment; anything else (words, 30 February) is null. */
export function localDate(value: string): Date | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return toLocalInput(d.toISOString()) === value ? d : null;
}

export const isFuture = (iso: string) => new Date(iso).getTime() > Date.now();
