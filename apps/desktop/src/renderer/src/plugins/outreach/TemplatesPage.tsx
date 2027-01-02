import { Badge, Button, makeStyles, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Text, tokens } from "@fluentui/react-components";
import { Add20Regular, Copy20Regular, Delete20Regular, DocumentText24Regular, Edit20Regular, MoreHorizontal20Regular } from "@fluentui/react-icons";
import type { EmailTemplate, TemplateUse } from "@growmos/shared";
import { useCallback, useState } from "react";
import { useCardStyles } from "../../components/cardStyles";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText, useNotify } from "../../components/notify";
import { TemplateDialog } from "./TemplateDialog";
import { useOutreachLoad } from "./ui";

const useStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "1200px" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "12px" },
  card: {
    position: "relative",
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd", background: "#f5faff" },
  },
  open: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    width: "100%",
    height: "100%",
    padding: "12px 16px",
    border: "none",
    borderRadius: "inherit",
    background: "transparent",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    textAlign: "left",
    cursor: "pointer",
  },
  name: { fontSize: "15px", fontWeight: 600, paddingRight: "32px", overflowWrap: "anywhere" },
  text: {
    fontSize: "13px",
    color: tokens.colorNeutralForeground3,
    whiteSpace: "pre-line",
    overflowWrap: "anywhere",
    overflow: "hidden",
    display: "-webkit-box",
    WebkitLineClamp: "5",
    WebkitBoxOrient: "vertical",
  },
  badge: { alignSelf: "flex-start", marginTop: "auto" },
  more: { position: "absolute", top: "8px", right: "8px" },
  empty: { padding: "40px 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", color: tokens.colorNeutralForeground3 },
});

/** "Introduction copy", "Introduction copy 2", ... */
function copyName(name: string, all: EmailTemplate[]): string {
  const taken = new Set(all.map((t) => t.name.toLowerCase()));
  for (let n = 1; ; n++) {
    const end = n === 1 ? " copy" : ` copy ${n}`;
    const next = name.slice(0, 60 - end.length) + end;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

export function TemplatesPage({ toasterId }: { toasterId: string }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const [all, setAll] = useState<EmailTemplate[] | null>(null);
  const [failed, setFailed] = useState("");
  const [editing, setEditing] = useState<(TemplateUse & { id?: string }) | null>(null);
  const [deleting, setDeleting] = useState<EmailTemplate | null>(null);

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

  const run = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      notify(done);
      load();
    } catch (err) {
      notify(errorText(err), "error");
    }
  };

  if (!all)
    return failed ? (
      <div className={s.row} role="alert">
        <span className={s.error}>{failed}</span>
        <Button size="small" onClick={load}>
          Try again
        </Button>
      </div>
    ) : (
      <Spinner size="small" />
    );

  const add = (
    <Button appearance="primary" icon={<Add20Regular />} onClick={() => setEditing({ name: "", subject: "", body: "" })}>
      New template
    </Button>
  );

  return (
    <div className={c.page}>
      {all.length === 0 ? (
        <div className={c.empty}>
          <DocumentText24Regular />
          <Text>No templates</Text>
          {add}
        </div>
      ) : (
        <>
          <div className={s.row}>
            <span className={s.grow} />
            {add}
          </div>
          <div className={c.grid} role="list" aria-label="Templates">
            {all.map((t) => (
              <div key={t.id} className={c.card} role="listitem">
                <button type="button" className={c.open} aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}>
                  <span className={c.name}>{t.name}</span>
                  <span>{t.subject}</span>
                  <span className={c.text}>{t.body.replace(/\n{2,}/g, "\n")}</span>
                  {t.gaps.length > 0 && (
                    <Badge appearance="tint" color="warning" shape="rounded" className={c.badge}>
                      {`Fill in ${t.gaps.length}`}
                    </Badge>
                  )}
                </button>
                <div className={c.more}>
                  <Menu positioning="below-end">
                    <MenuTrigger disableButtonEnhancement>
                      <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label={`More for ${t.name}`} />
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<Edit20Regular />} onClick={() => setEditing(t)}>
                          Edit
                        </MenuItem>
                        <MenuItem
                          icon={<Copy20Regular />}
                          onClick={() => void run(() => window.growmos.outreach.saveTemplate({ name: copyName(t.name, all), subject: t.subject, body: t.body }), "Copied")}
                        >
                          Copy
                        </MenuItem>
                        <MenuItem icon={<Delete20Regular />} onClick={() => setDeleting(t)}>
                          Delete
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {editing && (
        <TemplateDialog
          start={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            notify("Saved");
            load();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          action="Delete"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            void run(() => window.growmos.outreach.deleteTemplate(deleting.id), "Deleted");
            setDeleting(null);
          }}
        />
      )}
    </div>
  );
}
