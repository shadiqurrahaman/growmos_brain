import type { InterviewBlockId, InterviewQuestionId } from "@growmos/shared";

/** The profile interview, in asking order. Wording lives only here so it can change later. */
export type QuestionDef = {
  id: InterviewQuestionId;
  block: InterviewBlockId;
  text: string;
  hint: string;
  /** Knowledge table the answer is saved in. */
  table: "profile" | "tones" | "offers";
  /** Title of the knowledge entry holding the answer. */
  title: string;
  /** Short label used in the owner summary of the prompts. */
  label: string;
};

export const BLOCK_NAMES: Record<InterviewBlockId, string> = {
  business: "You & your business",
  customers: "Your customers",
  voice: "Your voice",
};

export const QUESTIONS: QuestionDef[] = [
  { id: "about", block: "business", text: "Who are you and what is your business?", hint: "For example: I'm a yoga teacher running small online classes.", table: "profile", title: "About me", label: "About" },
  { id: "offer", block: "business", text: "What do you offer? Add prices if you like.", hint: "For example: 4-week beginner course, $120.", table: "offers", title: "What I offer", label: "Offer" },
  { id: "different", block: "business", text: "What makes you different?", hint: "What would customers say about you?", table: "profile", title: "What makes me different", label: "Different" },
  { id: "customers", block: "customers", text: "Who are your customers?", hint: "Who they are, where they are, what they care about.", table: "profile", title: "My customers", label: "Customers" },
  { id: "problems", block: "customers", text: "What problems do you solve for them?", hint: "What do they struggle with before they find you?", table: "profile", title: "Problems I solve", label: "Problems" },
  { id: "voice", block: "voice", text: "How do you like to sound?", hint: "For example: warm, simple, a little funny.", table: "tones", title: "My voice", label: "Voice" },
  { id: "avoid", block: "voice", text: "Anything to avoid (words, topics, styles)?", hint: "For example: no hype, no emojis.", table: "tones", title: "Avoid", label: "Avoid" },
  { id: "language", block: "voice", text: "Which language(s) do you write in?", hint: "For example: English, or Bangla and English.", table: "tones", title: "Language", label: "Language" },
];

export const QUESTION_IDS = QUESTIONS.map((q) => q.id) as [InterviewQuestionId, ...InterviewQuestionId[]];

export function questionDef(id: unknown): QuestionDef | undefined {
  return QUESTIONS.find((q) => q.id === id);
}
