/** Free times in working hours. Working hours are the PC's local wall clock, so summer time needs no special case. */
import type { Busy } from "./types";

export type WorkingHours = {
  minutes: number;
  startHour: number;
  endHour: number;
  workDays: number[];
  noticeHours: number;
  daysAhead: number;
};

const STEP_MINUTES = 30;
const HOUR_MS = 3_600_000;

export const overlaps = (start: Date, end: Date, busy: Busy[]) => busy.some((b) => start < b.end && end > b.start);

/** Busy times with one stretch cut out: the meeting that is being moved does not block itself. */
export function without(busy: Busy[], cut: Busy): Busy[] {
  return busy.flatMap((b) => {
    if (b.end <= cut.start || b.start >= cut.end) return [b];
    return [
      ...(b.start < cut.start ? [{ start: b.start, end: cut.start }] : []),
      ...(b.end > cut.end ? [{ start: cut.end, end: b.end }] : []),
    ];
  });
}

/** The span busy times are needed for. */
export const searchSpan = (hours: WorkingHours, now: Date): [Date, Date] => [
  now,
  new Date(now.getTime() + hours.daysAhead * 24 * HOUR_MS + hours.minutes * 60_000),
];

/** Every free start, in 30-minute steps, earliest first. */
export function freeSlots(hours: WorkingHours, busy: Busy[], now: Date): { start: Date; end: Date }[] {
  const earliest = now.getTime() + hours.noticeHours * HOUR_MS;
  const latest = now.getTime() + hours.daysAhead * 24 * HOUR_MS;
  const out: { start: Date; end: Date }[] = [];
  for (let day = 0; day <= hours.daysAhead; day++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    if (!hours.workDays.includes(date.getDay())) continue;
    for (let minute = hours.startHour * 60; minute + hours.minutes <= hours.endHour * 60; minute += STEP_MINUTES) {
      const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minute);
      // A time the clock skips in spring does not exist.
      if (start.getHours() * 60 + start.getMinutes() !== minute) continue;
      const end = new Date(start.getTime() + hours.minutes * 60_000);
      if (start.getTime() < earliest || start.getTime() > latest || overlaps(start, end, busy)) continue;
      out.push({ start, end });
    }
  }
  return out;
}
