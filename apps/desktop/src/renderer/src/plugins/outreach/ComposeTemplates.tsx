import { Button, makeStyles, mergeClasses, Spinner, tokens } from "@fluentui/react-components";
import { Add20Regular, Checkmark20Regular, DocumentText20Regular } from "@fluentui/react-icons";
import type { EmailTemplate } from "@growmos/shared";
import { useCallback, useState } from "react";
import { useCardStyles } from "../../components/cardStyles";
import { errorText } from "../../components/notify";
import { TemplateDialog } from "./TemplateDialog";
import { useOutreachLoad } from "./ui";

const useStyles = makeStyles({
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 8px 4px 14px", fontWeight: 600, flexShrink: 0 },
  list: { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px", padding: "2px 14px 12px" },
  item: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "8px 10px",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    cursor: "pointer",
    flexShrink: 0,
    ":hover": { background: "#f5faff" },
    ":disabled": { cursor: "default", opacity: 0.7 },
  },
  on: { background: "#ebf3fc", color: "#0f548c", boxShadow: "inset 0 0 0 1px #0f6cbd", ":hover": { background: "#ebf3fc" } },
  words: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  cut: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

/** The templates beside a new email. Choosing one has the AI write the email from it; choosing it again lets go of it. */
export function ComposeTemplates({ chosen, disabled, onChoose }: { chosen?: string; disabled: boolean; onChoose: (t: EmailTemplate | null) => void }) {
  const s = useCardStyles();
  const c = useStyles();
  const [all, setAll] = useState<EmailTemplate[] | null>(null);
  const [failed, setFailed] = useState("");
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    window.growmos.outreach
      .templates()
      .then((list) => {
        setAll(list);
        setFailed("");
      })
      .catch((err: unknown) => setFailed(errorText(err)));
  }, []);
  useOutreachLoad(load);

  return (
    <>
      <div className={c.head}>
        Templates
        <Button size="small" appearance="subtle" icon={<Add20Regular />} aria-label="New template" title="New template" onClick={() => setAdding(true)} />
      </div>
      <div className={c.list} role="group" aria-label="Templates">
        {failed && (
          <span className={s.error} role="alert">
            {failed}
          </span>
        )}
        {!all && !failed && <Spinner size="tiny" />}
        {all?.length === 0 && <span className={s.muted}>No templates</span>}
        {all?.map((t) => (
          <button
            key={t.id}
            type="button"
            className={mergeClasses(c.item, t.id === chosen && c.on)}
            aria-pressed={t.id === chosen}
            aria-label={t.name}
            disabled={disabled}
            onClick={() => onChoose(t.id === chosen ? null : t)}
          >
            {t.id === chosen ? <Checkmark20Regular /> : <DocumentText20Regular />}
            <span className={c.words}>
              <strong className={c.cut}>{t.name}</strong>
              <span className={mergeClasses(s.muted, c.cut)}>{t.subject}</span>
            </span>
          </button>
        ))}
      </div>
      {adding && (
        <TemplateDialog
          start={{ name: "", subject: "", body: "" }}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            load();
          }}
        />
      )}
    </>
  );
}
