import { Button, makeStyles, Spinner, Textarea, tokens, Tooltip } from "@fluentui/react-components";
import { Copy20Regular, ErrorCircle16Regular, Send20Filled, Sparkle20Filled, Sparkle24Regular, Stop20Filled } from "@fluentui/react-icons";
import type { Agent, ChatEvent, ChatMessage } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { SafeMarkdown } from "./Markdown";
import { ErrorBoundary } from "./ErrorBoundary";
import { InterviewStrip } from "./InterviewStrip";
import { errorText, useNotify } from "./notify";
import { PlanCard } from "./PlanCard";
import { PluginCard } from "./PluginCard";
import { usePlugins } from "./plugins";

const useStyles = makeStyles({
  wrap: {
    flex: "1",
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    overflow: "hidden",
  },
  messages: { flex: "1", overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: "14px" },
  empty: { margin: "auto", color: tokens.colorNeutralForeground3, display: "flex", flexDirection: "column", alignItems: "center", gap: "8px" },
  userRow: { display: "flex", justifyContent: "flex-end" },
  user: {
    maxWidth: "75%",
    background: "#ebf3fc",
    color: "#0c3b5e",
    borderRadius: "12px 12px 2px 12px",
    padding: "8px 12px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  botRow: { display: "flex", gap: "10px", alignItems: "flex-start" },
  avatar: {
    width: "28px",
    height: "28px",
    flex: "none",
    borderRadius: "8px",
    background: "linear-gradient(135deg, #0f6cbd, #5c2e91)",
    color: "#ffffff",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  botCol: { flex: "1", maxWidth: "90%", minWidth: 0, display: "flex", flexDirection: "column", gap: "8px" },
  bot: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: "12px 12px 12px 2px",
    padding: "8px 12px",
    overflowWrap: "anywhere",
    minHeight: "20px",
  },
  caret: {
    display: "inline-block",
    width: "7px",
    height: "14px",
    background: "#0f6cbd",
    marginLeft: "2px",
    verticalAlign: "text-bottom",
    animationName: { "0%": { opacity: 1 }, "50%": { opacity: 0 }, "100%": { opacity: 1 } },
    animationDuration: "1s",
    animationIterationCount: "infinite",
  },
  meta: { display: "flex", alignItems: "center", gap: "6px", minHeight: "24px" },
  error: { display: "flex", alignItems: "center", gap: "6px", color: "#a4262c", fontSize: "13px" },
  stopped: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  composer: {
    display: "flex",
    gap: "8px",
    alignItems: "flex-end",
    padding: "10px 16px 14px",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  input: { flex: "1" },
});

type Pending = { text: Map<string, string>; final: Map<string, ChatMessage> };

/** The one continuous chat with the master agent. Same streaming rules as ChatTab (match by messageId, buffer early events). */
export function MasterChat({
  chatId,
  agents,
  toasterId,
  openTask,
  onAgentsChanged,
}: {
  chatId: string;
  agents: Agent[];
  toasterId: string;
  openTask: (taskId: string) => void;
  onAgentsChanged: () => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef<ChatMessage[]>([]);
  const commit = useCallback((fn: (prev: ChatMessage[]) => ChatMessage[]) => {
    messagesRef.current = fn(messagesRef.current);
    setMessages(messagesRef.current);
  }, []);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const plugins = usePlugins();
  const pluginsLoaded = plugins !== null;
  const early = useRef<Pending>({ text: new Map(), final: new Map() });
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    early.current = { text: new Map(), final: new Map() };
    commit(() => []);
    window.growmos.chats
      .messages(chatId)
      .then((m) => {
        if (!live) return;
        const { text: t, final } = early.current;
        const merged = m.map((msg) => {
          const done = final.get(msg.id);
          if (done) return done;
          const extra = t.get(msg.id);
          return extra && !msg.content.endsWith(extra) ? { ...msg, content: msg.content + extra } : msg;
        });
        for (const msg of m) {
          t.delete(msg.id);
          final.delete(msg.id);
        }
        commit(() => merged);
      })
      .catch((err: unknown) => notify(errorText(err), "error"));
    return () => {
      live = false;
    };
  }, [chatId, commit, notify]);

  useEffect(() => {
    return window.growmos.chats.onEvent((e: ChatEvent) => {
      if (e.chatId !== chatId) return;
      const known = messagesRef.current.some((m) => m.id === e.messageId);
      if (e.type === "delta") {
        if (!known) {
          const t = early.current.text;
          t.set(e.messageId, (t.get(e.messageId) ?? "") + e.text);
        } else {
          commit((prev) => prev.map((m) => (m.id === e.messageId ? { ...m, content: m.content + e.text } : m)));
        }
      } else if (!known) early.current.final.set(e.messageId, e.message);
      else commit((prev) => prev.map((m) => (m.id === e.messageId ? e.message : m)));
    });
  }, [chatId, commit]);

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: "end" });
  }, [messages, pluginsLoaded]);

  const streaming = messages.some((m) => m.status === "streaming");

  async function send() {
    const value = text.trim();
    if (!value || sending || streaming) return;
    setSending(true);
    setText("");
    try {
      const res = await window.growmos.chats.send({ chatId, text: value });
      const { text: t, final } = early.current;
      const done = final.get(res.assistantMessage.id);
      const assistant = done ?? { ...res.assistantMessage, content: res.assistantMessage.content + (t.get(res.assistantMessage.id) ?? "") };
      t.delete(res.assistantMessage.id);
      final.delete(res.assistantMessage.id);
      commit((prev) => [...prev, res.userMessage, assistant]);
    } catch (err) {
      setText(value);
      notify(errorText(err), "error");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className={s.wrap}>
      <ErrorBoundary fallback={null}>
        <InterviewStrip toasterId={toasterId} hideWhenFresh />
      </ErrorBoundary>
      <div className={s.messages} role="log" aria-label="Master chat" aria-live="polite" aria-busy={streaming}>
        {messages.length === 0 && (
          <div className={s.empty}>
            <Sparkle24Regular />
            What should the team do?
          </div>
        )}
        {messages.map((m) => {
          const offered = m.pluginOffer ? plugins?.find((p) => p.id === m.pluginOffer) : undefined;
          return m.role === "user" ? (
            <div key={m.id} className={s.userRow}>
              <div className={s.user}>{m.content}</div>
            </div>
          ) : (
            <div key={m.id} className={s.botRow}>
              <span className={s.avatar} aria-hidden="true">
                <Sparkle20Filled />
              </span>
              <div className={s.botCol}>
                {(m.content || m.status === "streaming") && (
                  <div className={s.bot}>
                    {m.status === "streaming" ? <span style={{ whiteSpace: "pre-wrap" }}>{m.content}</span> : <SafeMarkdown text={m.content} />}
                    {m.status === "streaming" && <span className={s.caret} aria-label="Writing" />}
                  </div>
                )}
                {m.planId && (
                  <PlanCard planId={m.planId} agents={agents} toasterId={toasterId} openTask={openTask} onAgentsChanged={onAgentsChanged} />
                )}
                {offered && <PluginCard plugin={offered} toasterId={toasterId} />}
                <div className={s.meta}>
                  {m.status === "error" && (
                    <span className={s.error}>
                      <ErrorCircle16Regular /> {m.error ?? "Something went wrong. Please try again."}
                    </span>
                  )}
                  {m.status === "stopped" && <span className={s.stopped}>Stopped</span>}
                  {m.content && m.status !== "streaming" && (
                    <Tooltip content="Copy" relationship="label">
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<Copy20Regular />}
                        onClick={() => void navigator.clipboard.writeText(m.content).then(() => notify("Copied"), () => notify("Could not copy", "error"))}
                      />
                    </Tooltip>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        <div ref={bottom} />
      </div>

      <div className={s.composer}>
        <Textarea
          className={s.input}
          rows={2}
          resize="none"
          aria-label="Message"
          placeholder="Ask your team…"
          value={text}
          onChange={(_, d) => setText(d.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {streaming ? (
          <Button appearance="secondary" icon={<Stop20Filled />} onClick={() => void window.growmos.chats.stop(chatId).catch((err: unknown) => notify(errorText(err), "error"))}>
            Stop
          </Button>
        ) : (
          <Button appearance="primary" icon={sending ? <Spinner size="tiny" /> : <Send20Filled />} disabled={!text.trim() || sending} onClick={() => void send()}>
            Send
          </Button>
        )}
      </div>
    </div>
  );
}
