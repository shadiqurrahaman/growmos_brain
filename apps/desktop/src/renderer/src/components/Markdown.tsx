import { makeStyles, tokens } from "@fluentui/react-components";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const useStyles = makeStyles({
  md: {
    overflowWrap: "anywhere",
    "& > :first-child": { marginTop: 0 },
    "& > :last-child": { marginBottom: 0 },
    "& p": { margin: "0 0 8px" },
    "& h1, & h2, & h3, & h4": { margin: "10px 0 4px", fontSize: "15px", fontWeight: 600, lineHeight: "1.3" },
    "& h1": { fontSize: "17px" },
    "& ul, & ol": { margin: "0 0 8px", paddingLeft: "22px" },
    "& li": { margin: "2px 0" },
    "& a": { color: "#0f6cbd" },
    "& blockquote": { margin: "0 0 8px", padding: "0 10px", borderLeft: `3px solid ${tokens.colorNeutralStroke2}`, color: tokens.colorNeutralForeground2 },
    "& code": { fontFamily: "Consolas, monospace", fontSize: "13px", background: "#f3f2f1", padding: "1px 4px", borderRadius: "4px" },
    "& pre": { margin: "0 0 8px", padding: "8px 10px", background: "#f3f2f1", borderRadius: "6px", overflowX: "auto" },
    "& pre code": { background: "transparent", padding: 0 },
    "& table": { borderCollapse: "collapse", margin: "0 0 8px", fontSize: "13px" },
    "& th, & td": { border: `1px solid ${tokens.colorNeutralStroke2}`, padding: "4px 8px" },
    "& hr": { border: "none", borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: "8px 0" },
  },
});

/** Safe markdown: raw HTML is not rendered, links open in the browser. */
export function SafeMarkdown({ text }: { text: string }) {
  const s = useStyles();
  return (
    <div className={s.md}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
