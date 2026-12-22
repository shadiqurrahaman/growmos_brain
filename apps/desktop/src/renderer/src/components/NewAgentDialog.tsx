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
  makeStyles,
  Spinner,
  Textarea,
} from "@fluentui/react-components";
import { Sparkle20Regular } from "@fluentui/react-icons";
import { toTableName, type Agent, type AgentTemplate, type KbTable, type RoleCard } from "@growmos/shared";
import { useEffect, useState } from "react";
import { useModelChoices } from "../modelChoices";
import { ErrorBoundary } from "./ErrorBoundary";
import { errorText, useNotify } from "./notify";
import { RoleCardForm } from "./RoleCardForm";
import { DESCRIBE, TemplateTiles } from "./TemplateTiles";

const useStyles = makeStyles({
  body: { display: "flex", flexDirection: "column", gap: "14px", maxHeight: "68vh", overflowY: "auto", padding: "4px 2px" },
  row: { display: "flex", gap: "8px", alignItems: "flex-end" },
});

const BLANK: RoleCard = {
  job: "",
  never: [],
  tools: [],
  schedule: "",
  knowledgeTables: [],
  model: null,
  instructions: "",
};

type Step = "pick" | "describe" | "form";

export function NewAgentDialog({
  open,
  initial,
  toasterId,
  onClose,
  onCreated,
}: {
  open: boolean;
  /** A template id or "describe" to skip the first step. */
  initial: string | null;
  toasterId: string;
  onClose: () => void;
  onCreated: (agent: Agent) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const { choices, loading } = useModelChoices();
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [tables, setTables] = useState<KbTable[]>([]);
  const [step, setStep] = useState<Step>("pick");
  const [template, setTemplate] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [card, setCard] = useState<RoleCard>(BLANK);
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) {
      setReady(false);
      return;
    }
    Promise.all([window.growmos.agents.templates(), window.growmos.kb.listTables()])
      .then(([t, k]) => {
        setTemplates(t);
        setTables(k);
        setReady(true);
      })
      .catch((err: unknown) => notify(errorText(err), "error"));
    setName("");
    setCard(BLANK);
    setDescription("");
    setTemplate(null);
    setStep("pick");
  }, [open]);

  // Jump past the first step when a tile elsewhere asked for it.
  useEffect(() => {
    if (open && initial && ready) pick(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial, ready]);

  const existing = new Set(tables.map((t) => t.name));

  function pick(id: string) {
    if (id === DESCRIBE) {
      setStep("describe");
      return;
    }
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setTemplate(t.id);
    setName(t.name);
    setCard({ ...t.card, knowledgeTables: t.card.knowledgeTables.filter((n) => existing.has(n)) });
    setStep("form");
  }

  async function draft() {
    setBusy(true);
    try {
      const d = await window.growmos.agents.draftFromDescription(description);
      setName(d.name);
      setCard({ ...d.card, knowledgeTables: d.card.knowledgeTables.filter((n) => existing.has(n)) });
      setTemplate(null);
      setStep("form");
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    setBusy(true);
    try {
      const own = toTableName(name);
      const agent = await window.growmos.agents.create({
        name: name.trim(),
        ...(template ? { template } : {}),
        card: { ...card, knowledgeTables: card.knowledgeTables.filter((n) => n !== own) },
      });
      notify("Agent created");
      onCreated(agent);
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: step === "form" ? 720 : 640 }}>
        <DialogBody>
          <DialogTitle>New agent</DialogTitle>
          <DialogContent>
            <ErrorBoundary key={step}>
            <div className={s.body}>
              {step === "pick" && <TemplateTiles templates={templates} onPick={pick} />}

              {step === "describe" && (
                <Field label="Describe the job">
                  <Textarea
                    rows={5}
                    resize="vertical"
                    value={description}
                    onChange={(_, d) => setDescription(d.value)}
                    placeholder="Writes my weekly LinkedIn posts in my voice"
                  />
                </Field>
              )}

              {step === "form" && (
                <>
                  <Field label="Name">
                    <Input value={name} onChange={(_, d) => setName(d.value)} />
                  </Field>
                  <RoleCardForm
                    card={card}
                    onChange={setCard}
                    tables={tables}
                    ownTable={toTableName(name)}
                    choices={choices} modelsLoading={loading}
                  />
                </>
              )}
            </div>
            </ErrorBoundary>
          </DialogContent>
          <DialogActions>
            {step !== "pick" && (
              <Button appearance="secondary" onClick={() => setStep("pick")} disabled={busy}>
                Back
              </Button>
            )}
            <Button appearance="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            {step === "describe" && (
              <Button
                appearance="primary"
                icon={busy ? <Spinner size="tiny" /> : <Sparkle20Regular />}
                disabled={busy || description.trim().length < 5}
                onClick={() => void draft()}
              >
                Draft
              </Button>
            )}
            {step === "form" && (
              <Button appearance="primary" disabled={busy || !name.trim()} onClick={() => void create()}>
                Create
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
