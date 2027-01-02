import { Button } from "@fluentui/react-components";
import type { EmailTemplate } from "@growmos/shared";
import { ChatSide } from "../../components/ChatSide";
import { errorText } from "../../components/notify";
import { ComposeTemplates } from "./ComposeTemplates";
import { composing, type Compose, type ComposeLine } from "./store";

const STARTERS = ["Introduce my service", "Ask for a short call", "Make it shorter"].map((t) => ({ label: t, text: t }));

const patch = (change: (c: Compose) => Partial<Compose>) => {
  const now = composing.get().new;
  if (now) composing.set("new", { ...now, ...change(now) });
};

const same = (c: Compose, x: { subject: string; body: string }) => c.subject === x.subject && c.body === x.body;

/** Asks the AI. The answer lands in the window even when it was closed meanwhile, but not after Send or Discard. */
async function ask(form: Compose, accountId: string | null, picked?: EmailTemplate) {
  const typed = form.ask.trim();
  const text = picked ? `Write it with "${picked.name}". ${typed}`.trim() : typed;
  const template = picked ?? form.template;
  if (!text || form.writing) return;
  const { session } = form;
  const before = { subject: form.subject, body: form.body };
  const lines: ComposeLine[] = [...form.lines, { from: "you", text, note: picked && typed }];
  patch(() => ({ lines, ask: "", writing: true, chatError: "", template }));
  const current = () => {
    const now = composing.get().new;
    return now?.session === session ? now : null;
  };
  try {
    const answer = await window.growmos.outreach.composeHelp({
      to: form.to,
      subject: form.subject,
      body: form.body,
      accountId,
      template: template && { name: template.name, subject: template.subject, body: template.body },
      messages: lines.map(({ from, text }) => ({ from, text })),
    });
    const now = current();
    if (!now) return;
    const email = answer.email ?? undefined;
    // Typed over while it was writing: the owner's words stay, and the new text is only offered.
    const put = email && same(now, before);
    patch((c) => ({
      lines: [...c.lines, { from: "ai", text: answer.reply, email, before: put ? before : undefined }],
      writing: false,
      ...(put ? email : {}),
    }));
  } catch (err) {
    // The question goes back into its box, to be sent again.
    if (current()) patch((c) => ({ lines: c.lines.slice(0, -1), ask: c.ask || typed, writing: false, chatError: errorText(err), template: picked ? form.template : c.template }));
  }
}

/** The AI chat beside a new email: what it writes goes straight into Subject and the text. */
export function ComposeChat({ form, accountId, disabled }: { form: Compose; accountId: string | null; disabled: boolean }) {
  const use = (i: number) =>
    patch((now) => {
      const email = now.lines[i].email!;
      const before = { subject: now.subject, body: now.body };
      return { ...email, lines: now.lines.map((l, n) => (n === i ? { ...l, before } : l)) };
    });
  const undo = (i: number) =>
    patch((now) => ({ ...now.lines[i].before!, lines: now.lines.map((l, n) => (n === i ? { ...l, before: undefined } : l)) }));

  const lines = form.lines.map((l, i) => ({
    from: l.from,
    text: l.text,
    // Undo only while the text is still the AI's: it must not take the owner's later typing with it.
    extra: l.email && (
      <>
        {l.before && same(form, l.email) && (
          <Button size="small" disabled={disabled} onClick={() => undo(i)}>
            Undo
          </Button>
        )}
        {!l.before && !same(form, l.email) && (
          <Button size="small" disabled={disabled} onClick={() => use(i)}>
            Use this
          </Button>
        )}
      </>
    ),
  }));

  return (
    <ChatSide
      title="AI"
      hint="What should it say?"
      chips={STARTERS}
      lines={lines}
      working={form.writing ? "Writing..." : ""}
      error={form.chatError}
      value={form.ask}
      onChange={(value) => patch(() => ({ ask: value }))}
      onSend={() => void ask(form, accountId)}
      disabled={disabled}
      busy={form.writing}
      inputLabel="Ask AI"
      above={
        <ComposeTemplates
          chosen={form.template?.id}
          disabled={disabled || form.writing}
          onChoose={(t) => (t ? void ask(form, accountId, t) : patch(() => ({ template: undefined })))}
        />
      }
    />
  );
}
