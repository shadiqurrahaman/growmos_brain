import type { EmailDraft, MeetingChange } from "@growmos/shared";
import { keyed } from "../../components/keyed";
import { toLocalInput } from "../../time";

/** What the owner typed into one email. `draft` is the email as it was when the typing started. */
export type Edit = {
  draft: EmailDraft;
  subject: string;
  body: string;
  toName: string;
  accountId: string | null;
  attachments: string[];
};

export type DraftUi = {
  edit?: Edit;
  busy?: "approve" | "save" | "rewrite" | "other";
  error?: string;
  /** The instruction for the AI; it stays typed while its field is closed. */
  rewrite?: string;
  rewriteOpen?: boolean;
};

export const drafts = keyed<DraftUi>();

export function setDraftUi(id: string, patch: Partial<DraftUi>) {
  drafts.set(id, { ...drafts.get()[id], ...patch });
}

/** Emails with typed changes, as one string that only changes when that list does. */
export const dirtyIds = (all: Record<string, DraftUi>) =>
  Object.keys(all)
    .filter((id) => all[id].edit && isDirty(all[id].edit!))
    .join();

/** The open "Edit details" form of a lead. `base` is what it showed when it was opened. */
export type LeadForm = {
  name: string;
  company: string;
  description: string;
  sendAt: string;
  base: { name: string; company: string; description: string; sendAt: string };
  halfTime?: boolean;
};
export const leadForms = keyed<LeadForm>();

export const startEdit = (draft: EmailDraft): Edit => ({
  draft,
  subject: draft.subject,
  body: draft.body,
  toName: draft.toName,
  accountId: draft.accountId,
  attachments: draft.attachments,
});

export const isDirty = (e: Edit) =>
  e.subject !== e.draft.subject ||
  e.body !== e.draft.body ||
  e.toName !== e.draft.toName ||
  e.accountId !== e.draft.accountId ||
  e.attachments.join("\n") !== e.draft.attachments.join("\n");

/** What an approval is for: a new revision or another mailbox is another email. */
export const versionOf = (d: Pick<EmailDraft, "revision" | "accountId">) => `${d.revision}|${d.accountId}`;

/** Versions the owner made by saving, so they are not flagged as a surprise ("id|version"). */
export const ownVersions = new Set<string>();

/** The last version of each email that was on screen. */
export const seenVersions = new Map<string, string>();

/** The open edit form of a meeting proposal. `base` is the proposal it was opened on. */
export type MeetingForm = {
  base: MeetingChange;
  start: string;
  link: string;
  accountId: string;
  subject: string;
  body: string;
  noticeSubject: string;
  noticeBody: string;
  half?: boolean;
};
export const meetingForms = keyed<MeetingForm>();

/** Meeting proposals with typed changes, as one string that only changes when that list does. */
export const dirtyMeetings = (all: Record<string, MeetingForm>) =>
  Object.keys(all)
    .filter((id) => isMeetingDirty(all[id]))
    .join();

/** Cancelled meeting emails the owner has put away (until GrowMos is closed). */
export const dismissedMeetings = keyed<boolean>();

/** Meeting settings typed and not saved yet. */
export const settingsForm = keyed<import("./MeetingSettings").SettingsForm>();

export const startMeetingEdit = (c: MeetingChange): MeetingForm => ({
  base: c,
  start: toLocalInput(c.start),
  link: c.link,
  accountId: c.accountId,
  subject: c.subject,
  body: c.body,
  noticeSubject: c.noticeSubject,
  noticeBody: c.noticeBody,
});

export const isMeetingDirty = (f: MeetingForm) => {
  const was = startMeetingEdit(f.base);
  return (["start", "link", "accountId", "subject", "body", "noticeSubject", "noticeBody"] as const).some((k) => f[k] !== was[k]);
};

/** What the owner typed into "Find leads"; kept until a search starts. */
export type FinderForm = { who: string; where: string; count: string; wishes: string };
export const finderForms = keyed<FinderForm>();

/** What adding from a search did, by search id, until the owner closes it. */
export const addResults = keyed<import("@growmos/shared").LeadAddResult>();

/** One line of the chat beside a new email. `email`: what the AI wrote; `before`: what it replaced, once put in. */
export type ComposeLine = import("@growmos/shared").ComposeMessage & {
  email?: { subject: string; body: string };
  before?: { subject: string; body: string };
  /** The owner's own words in it, when it is not all of them (choosing a template writes a line by itself). */
  note?: string;
};

/** The "New email" window: kept until Send, Save draft or Discard. `session` tells a late AI answer it is too old. */
export type Compose = {
  session: number;
  to: string;
  subject: string;
  body: string;
  attachments: string[];
  /** "" = the default mailbox. */
  accountId: string;
  /** "" = now. */
  sendAt: string;
  lines: ComposeLine[];
  ask: string;
  writing: boolean;
  chatError: string;
  /** The chosen template, as it was then. */
  template?: import("@growmos/shared").EmailTemplate;
};
export const composing = keyed<Compose>();

let sessions = 0;
export const newCompose = (): Compose => ({
  session: ++sessions,
  to: "",
  subject: "",
  body: "",
  attachments: [],
  accountId: "",
  sendAt: "",
  lines: [],
  ask: "",
  writing: false,
  chatError: "",
});
