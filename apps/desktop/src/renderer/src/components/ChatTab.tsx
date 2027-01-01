import {
  Button,
  makeStyles,
  mergeClasses,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Spinner,
  Tag,
  Textarea,
  tokens,
  Tooltip,
} from "@fluentui/react-components";
import {
  Add20Regular,
  ChatAdd20Regular,
  Copy20Regular,
  Database16Regular,
  ErrorCircle16Regular,
  Send20Filled,
  Stop20Filled,
  ThumbDislike20Regular,
} from "@fluentui/react-icons";
import type { Agent, Chat, ChatEvent, ChatMessage, Suggestion } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentAvatar } from "./AgentAvatar";
import { ErrorBoundary } from "./ErrorBoundary";
import { InterviewStrip } from "./InterviewStrip";
import { errorText, useNotify } from "./notify";
import { ActionCardView, useActionCards } from "./ActionCardView";
import { SafeMarkdown } from "./Markdown";
import { SuggestionCard } from "./SuggestionCard";
import { pingWaiting } from "./waiting";

const useStyles = makeStyles({
  wrap: {
    display: "flex",
    height: "calc(100vh - 290px)",
    minHeight: "420px",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    overflow: "hidden",
  },
  list: {
    flex: "0 0 190px",
    borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    display: "flex",
    flexDirection: "column",
    padding: "8px",
    gap: "2px",
    overflowY: "auto",
    background: "#faf9f8",
  },
  chatBtn: {
    display: "block",
    width: "100%",
    textAlign: "left",
    padding: "8px 10px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    font: "inherit",
    fontSize: "13px",
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    ":hover": { background: tokens.colorNeutralBackground1Hover },
  },
  chatActive: { background: "#ebf3fc", color: "#0f548c", fontWeight: 600, ":hover": { background: "#ebf3fc" } },
  main: { flex: "1", minWidth: 0, display: "flex", flexDirection: "column" },
  messages: { flex: "1", overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: "14px" },
  empty: { margin: "auto", color: tokens.colorNeutralForeground3 },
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
  botCol: { maxWidth: "80%", minWidth: 0, display: "flex", flexDirection: "column", gap: "6px" },
  bot: {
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
  meta: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", minHeight: "28px" },
  error: { display: "flex", alignItems: "center", gap: "6px", color: "#a4262c", fontSize: "13px" },
  stopped: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  feedback: { display: "flex", flexDirection: "column", gap: "8px", width: "300px" },
  suggestions: { padding: "0 20px 8px", display: "flex", flexDirection: "column", gap: "8px", maxHeight: "45%", overflowY: "auto" },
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

export function ChatTab({
  agent,
  toasterId,
  openTable,
  onAgentChanged,
}: {
  agent: Agent;
  toasterId: string;
  openTable: (name: string) => void;
  onAgentChanged: (agent: Agent) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatId, setChatId] = useState(agent.defaultChatId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Always-current copy so events racing a render are never lost.
  const messagesRef = useRef<ChatMessage[]>([]);
  const commit = useCallback((fn: (prev: ChatMessage[]) => ChatMessage[]) => {
    messagesRef.current = fn(messagesRef.current);
    setMessages(messagesRef.current);
  }, []);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const cards = useActionCards({ chatId }, (message) => notify(message, "error"));
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  // Events that arrive before send() resolves are kept here until the message exists.
  const early = useRef<Pending>({ text: new Map(), final: new Map() });
  const bottom = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async () => {
    try {
      setChats(await window.growmos.chats.list(agent.id));
    } catch (err) {
      notify(errorText(err), "error");
    }
  }, [agent.id, notify]);
  const loadSuggestions = useCallback(async () => {
    try {
      setSuggestions(await window.growmos.suggestions.list({ agentId: agent.id, status: "pending" }));
    } catch (err) {
      notify(errorText(err), "error");
    }
  }, [agent.id, notify]);

  useEffect(() => {
    void loadChats();
    void loadSuggestions();
  }, [loadChats, loadSuggestions]);

  useEffect(() => {
    let live = true;
    early.current = { text: new Map(), final: new Map() };
    commit(() => []);
    window.growmos.chats
      .messages(chatId)
      .then((m) => {
        if (!live) return;
        // Events that raced the load: finals replace, buffered text is added unless the snapshot already has it.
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
      if (e.chatId !== chatIdRef.current) return;
      const known = messagesRef.current.some((m) => m.id === e.messageId);
      if (e.type === "delta") {
        if (!known) {
          const t = early.current.text;
          t.set(e.messageId, (t.get(e.messageId) ?? "") + e.text);
        } else {
          commit((prev) => prev.map((m) => (m.id === e.messageId ? { ...m, content: m.content + e.text } : m)));
        }
      } else {
        if (!known) early.current.final.set(e.messageId, e.message);
        else commit((prev) => prev.map((m) => (m.id === e.messageId ? e.message : m)));
        void loadChats();
      }
    });
  }, [loadChats, commit]);

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: "end" });
  }, [messages, suggestions.length, cards.length]);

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
      void loadChats();
    } catch (err) {
      setText(value);
      notify(errorText(err), "error");
    } finally {
      setSending(false);
    }
  }

  async function newChat() {
    try {
      const c = await window.growmos.chats.create(agent.id);
      await loadChats();
      setChatId(c.id);
    } catch (err) {
      notify(errorText(err), "error");
    }
  }

  return (
    <div>
      <div className={s.wrap}>
        <div className={s.list}>
          <Button size="small" appearance="subtle" icon={<ChatAdd20Regular />} onClick={() => void newChat()}>
            New chat
          </Button>
          {chats.map((c) => (
            <button
              key={c.id}
              className={mergeClasses(s.chatBtn, c.id === chatId && s.chatActive)}
              aria-current={c.id === chatId ? "true" : undefined}
              onClick={() => setChatId(c.id)}
              title={c.title}
            >
              {c.title || "New chat"}
            </button>
          ))}
        </div>

        <div className={s.main}>
          <ErrorBoundary fallback={null}>
            <InterviewStrip toasterId={toasterId} />
          </ErrorBoundary>
          <div className={s.messages} role="log" aria-live="polite" aria-busy={streaming}>
            {messages.length === 0 && <div className={s.empty}>No messages yet</div>}
            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className={s.userRow}>
                  <div className={s.user}>{m.content}</div>
                </div>
              ) : (
                <div key={m.id} className={s.botRow}>
                  <AgentAvatar name={agent.name} size={28} />
                  <div className={s.botCol}>
                    <div className={s.bot}>
                      {m.status === "streaming" ? <span style={{ whiteSpace: "pre-wrap" }}>{m.content}</span> : <SafeMarkdown text={m.content} />}
                      {m.status === "streaming" && <span className={s.caret} aria-label="Writing" />}
                    </div>
                    {cards
                      .filter((card) => card.messageId === m.id)
                      .map((card) => (
                        <ActionCardView key={card.id} card={card} toasterId={toasterId} />
                      ))}
                    <div className={s.meta}>
                      {m.status === "error" && (
                        <span className={s.error}>
                          <ErrorCircle16Regular /> {m.error ?? "Something went wrong. Please try again."}
                        </span>
                      )}
                      {m.status === "stopped" && <span className={s.stopped}>Stopped</span>}
                      {m.sources.map((src) => (
                        <Tooltip key={src.entryId} content={src.title} relationship="label">
                          <Tag
                            as="button"
                            size="small"
                            icon={<Database16Regular />}
                            onClick={() => openTable(src.tableName)}
                          >
                            {src.tableName}
                          </Tag>
                        </Tooltip>
                      ))}
                      {m.content && m.status !== "streaming" && (
                        <Tooltip content="Copy" relationship="label">
                          <Button
                            size="small"
                            appearance="subtle"
                            icon={<Copy20Regular />}
                            onClick={() =>
                              void navigator.clipboard.writeText(m.content).then(() => notify("Copied"), () => notify("Could not copy", "error"))
                            }
                          />
                        </Tooltip>
                      )}
                      {m.status === "ok" && <FeedbackButton message={m} toasterId={toasterId} onSent={loadSuggestions} />}
                    </div>
                  </div>
                </div>
              ),
            )}
            <div ref={bottom} />
          </div>

          {suggestions.length > 0 && (
            <div className={s.suggestions}>
              {suggestions.map((sg) => (
                <SuggestionCard
                  key={sg.id}
                  suggestion={sg}
                  agent={agent}
                  toasterId={toasterId}
                  onResolved={(updated) => {
                    if (updated) onAgentChanged(updated);
                    else
                      void window.growmos.agents
                        .get(agent.id)
                        .then((a) => a && onAgentChanged(a))
                        .catch((err: unknown) => notify(errorText(err), "error"));
                    void loadSuggestions();
                  }}
                />
              ))}
            </div>
          )}

          <div className={s.composer}>
            <Textarea
              className={s.input}
              rows={2}
              resize="none"
              aria-label="Message"
              placeholder={`Message ${agent.name}`}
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
              <Button
                appearance="secondary"
                icon={<Stop20Filled />}
                onClick={() => void window.growmos.chats.stop(chatId)}
              >
                Stop
              </Button>
            ) : (
              <Button
                appearance="primary"
                icon={sending ? <Spinner size="tiny" /> : <Send20Filled />}
                disabled={!text.trim() || sending}
                onClick={() => void send()}
              >
                Send
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function FeedbackButton({
  message,
  toasterId,
  onSent,
}: {
  message: ChatMessage;
  toasterId: string;
  onSent: () => Promise<void>;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      await window.growmos.suggestions.submitFeedback({ messageId: message.id, feedback: feedback.trim() });
      notify("Suggestion ready");
      setFeedback("");
      setOpen(false);
      pingWaiting();
      await onSent();
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content="Needs a fix" relationship="label">
          <Button size="small" appearance="subtle" icon={<ThumbDislike20Regular />} />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface>
        <div className={s.feedback}>
          <Textarea
            aria-label="What should change?"
            placeholder="What should change?"
            rows={3}
            value={feedback}
            onChange={(_, d) => setFeedback(d.value)}
          />
          <Button
            appearance="primary"
            icon={busy ? <Spinner size="tiny" /> : <Add20Regular />}
            disabled={busy || !feedback.trim()}
            onClick={() => void submit()}
          >
            Suggest fix
          </Button>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
