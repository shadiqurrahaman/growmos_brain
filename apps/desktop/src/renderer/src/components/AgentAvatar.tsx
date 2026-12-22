const COLORS = ["#0f548c", "#107c10", "#5c2e91", "#a4262c", "#005b70", "#8a4b08"];

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) {
    // "OpenAI" → "OA", "OpenRouter" → "OR": use the capitals when a single word has two or more.
    const caps = words[0].match(/[A-Z]/g);
    if (caps && caps.length >= 2) return caps[0] + caps[1];
    return words[0].slice(0, 2).toUpperCase();
  }
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function AgentAvatar({ name, size = 40 }: { name: string; size?: number }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        flex: "none",
        borderRadius: 8,
        background: COLORS[h % COLORS.length],
        color: "#ffffff",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontWeight: 600,
        fontSize: Math.round(size * 0.38),
      }}
    >
      {initials(name)}
    </span>
  );
}

/** "openai/gpt-4o-mini" → "gpt-4o-mini" for compact chips. */
export function shortModel(id: string | null): string {
  if (!id) return "Default model";
  return id.split("/").pop() ?? id;
}
