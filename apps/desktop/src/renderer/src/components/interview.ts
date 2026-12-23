import type { InterviewQuestionId, InterviewStatus } from "@growmos/shared";
import { useEffect, useState } from "react";

const OPEN_INTERVIEW = "growmos:open-interview";

/** Opens the interview dialog (App listens). Without an id it resumes at the first open question. */
export function openInterview(at?: InterviewQuestionId | "paste") {
  window.dispatchEvent(new CustomEvent(OPEN_INTERVIEW, { detail: at ?? null }));
}

export function onOpenInterview(fn: (at: InterviewQuestionId | "paste" | null) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<InterviewQuestionId | "paste" | null>).detail);
  window.addEventListener(OPEN_INTERVIEW, h);
  return () => window.removeEventListener(OPEN_INTERVIEW, h);
}

/** Live interview status: null until the first read; follows `interview:changed`. */
export function useInterview(): InterviewStatus | null {
  const [status, setStatus] = useState<InterviewStatus | null>(null);
  useEffect(() => {
    let live = true;
    window.growmos.interview
      .status()
      .then((s) => live && setStatus(s))
      .catch((err: unknown) => console.error("Could not read the interview:", err));
    const off = window.growmos.interview.onChanged((s) => live && setStatus(s));
    return () => {
      live = false;
      off();
    };
  }, []);
  // Backstop: when "hide for today" runs out, read again so the reminder returns even if the app sat in the tray.
  const until = status?.reminderHiddenUntil ?? null;
  useEffect(() => {
    if (!until) return;
    const ms = Math.min(new Date(until).getTime() - Date.now() + 1000, 2_000_000_000);
    const t = setTimeout(() => {
      window.growmos.interview
        .status()
        .then(setStatus)
        .catch((err: unknown) => console.error("Could not read the interview:", err));
    }, Math.max(ms, 0));
    return () => clearTimeout(t);
  }, [until]);
  return status;
}

/** The reminder is shown until the interview is finished, unless hidden for today. */
export function reminderVisible(s: InterviewStatus | null): s is InterviewStatus {
  return s !== null && !s.done && s.reminderHiddenUntil === null;
}
