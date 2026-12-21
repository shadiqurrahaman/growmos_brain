import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Radio,
  RadioGroup,
} from "@fluentui/react-components";
import { toTableName, type KbTable, type KbTableKind } from "@growmos/shared";
import { useState } from "react";
import { errorText } from "./notify";

export function NewTableDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (t: KbTable) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<KbTableKind>("shared");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const saved = toTableName(name);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const table = await window.growmos.kb.createTable({ name, kind });
      setName("");
      setKind("shared");
      onCreated(table);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <DialogBody>
            <DialogTitle>New table</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <Field
                label="Name"
                required
                validationState={error ? "error" : "none"}
                validationMessage={error || (saved && saved !== name ? `Saved as ${saved}` : undefined)}
              >
                <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="e.g. video script" autoFocus />
              </Field>
              <Field label="Type">
                <RadioGroup value={kind} onChange={(_, d) => setKind(d.value as KbTableKind)} layout="horizontal">
                  <Radio value="shared" label="Shared" />
                  <Radio value="agent" label="Agent" />
                </RadioGroup>
              </Field>
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose}>Cancel</Button>
              <Button appearance="primary" type="submit" disabled={!saved || busy}>
                Create
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}
