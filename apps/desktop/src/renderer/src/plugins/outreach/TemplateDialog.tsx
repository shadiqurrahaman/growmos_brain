import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Spinner } from "@fluentui/react-components";
import { ArrowUndo20Regular, Sparkle20Regular } from "@fluentui/react-icons";
import type { EmailTemplate, TemplateUse } from "@growmos/shared";
import { useState } from "react";
import { useCardStyles } from "../../components/cardStyles";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { TemplateForm } from "./templateText";

/** A new template, or an existing one (`start` with an id). The AI can draft it from a short description. */
export function TemplateDialog({ start, onClose, onSaved }: { start: TemplateUse & { id?: string }; onClose: () => void; onSaved: (t: EmailTemplate) => void }) {
  const s = useCardStyles();
  const [form, setForm] = useState<TemplateUse>({ name: start.name, subject: start.subject, body: start.body });
  const [wish, setWish] = useState("");
  const [before, setBefore] = useState<TemplateUse | null>(null);
  const [busy, setBusy] = useState<"" | "ai" | "save">("");
  const [error, setError] = useState("");
  const [leaving, setLeaving] = useState(false);

  const changed = form.name !== start.name || form.subject !== start.subject || form.body !== start.body;
  const ready = !!form.name.trim() && !!form.subject.trim() && !!form.body.trim();
  const set = (patch: Partial<TemplateUse>) => {
    setForm((f) => ({ ...f, ...patch }));
    setBefore(null);
    setError("");
  };
  const close = () => (busy === "save" ? undefined : changed ? setLeaving(true) : onClose());

  async function draft() {
    if (!wish.trim() || busy) return;
    setBusy("ai");
    setError("");
    try {
      const made = await window.growmos.outreach.templateHelp({ wish, subject: form.subject, body: form.body });
      setBefore(form);
      // A name the owner gave stays.
      setForm({ name: form.name.trim() || made.name, subject: made.subject, body: made.body });
      setWish("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy("");
    }
  }

  async function save() {
    if (!ready || busy) return;
    setBusy("save");
    setError("");
    try {
      onSaved(await window.growmos.outreach.saveTemplate({ id: start.id, ...form }));
    } catch (err) {
      setError(errorText(err));
      setBusy("");
    }
  }

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && close()}>
      <DialogSurface style={{ maxWidth: "720px", width: "calc(100vw - 32px)" }} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>{start.id ? "Edit template" : "New template"}</DialogTitle>
          <DialogContent className={s.col}>
            <form
              className={s.row}
              onSubmit={(e) => {
                e.preventDefault();
                void draft();
              }}
            >
              <Input
                className={s.grow}
                contentBefore={<Sparkle20Regular />}
                aria-label="Describe the email"
                placeholder={form.body.trim() ? "Shorter, in German, ..." : "Describe the email"}
                maxLength={2000}
                disabled={!!busy}
                value={wish}
                onChange={(_, d) => setWish(d.value)}
              />
              <Button type="submit" disabled={!wish.trim() || !!busy} icon={busy === "ai" ? <Spinner size="tiny" /> : undefined}>
                {busy === "ai" ? "Writing..." : form.body.trim() ? "Change" : "Draft"}
              </Button>
              {before && (
                <Button
                  aria-label="Undo"
                  title="Undo"
                  icon={<ArrowUndo20Regular />}
                  disabled={!!busy}
                  onClick={() => {
                    setForm(before);
                    setBefore(null);
                  }}
                />
              )}
            </form>
            <Field label="Name">
              <Input maxLength={60} disabled={!!busy} value={form.name} onChange={(_, d) => set({ name: d.value })} />
            </Field>
            <TemplateForm words={form} disabled={!!busy} onChange={set} />
            {error && (
              <span className={s.error} role="alert">
                {error}
              </span>
            )}
          </DialogContent>
          <DialogActions>
            <Button disabled={busy === "save"} onClick={close}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={!ready || !!busy} icon={busy === "save" ? <Spinner size="tiny" /> : undefined} onClick={() => void save()}>
              Save
            </Button>
          </DialogActions>
        </DialogBody>
        {leaving && <ConfirmDialog title="Discard changes?" action="Discard" onCancel={() => setLeaving(false)} onConfirm={onClose} />}
      </DialogSurface>
    </Dialog>
  );
}
