import { Button, Field, Input, makeStyles, Spinner, tokens } from "@fluentui/react-components";
import { Save20Regular } from "@fluentui/react-icons";
import type { Agent, KbTable, RoleCard } from "@growmos/shared";
import { useEffect, useState } from "react";
import { useModelChoices } from "../modelChoices";
import { errorText, useNotify } from "./notify";
import { RoleCardForm } from "./RoleCardForm";

const useStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "16px 20px",
    maxWidth: "820px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },
  actions: { display: "flex", justifyContent: "flex-end" },
});

const shown = (c: RoleCard) =>
  JSON.stringify([c.job, c.never, [...c.knowledgeTables].sort(), c.model, c.instructions]);

export function RoleCardTab({
  agent,
  toasterId,
  onAgentChanged,
}: {
  agent: Agent;
  toasterId: string;
  onAgentChanged: (agent: Agent) => void;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const { choices, loading } = useModelChoices();
  const [tables, setTables] = useState<KbTable[]>([]);
  const [name, setName] = useState(agent.name);
  const [card, setCard] = useState<RoleCard>(agent.card);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    window.growmos.kb
      .listTables()
      .then(setTables)
      .catch((err: unknown) => notify(errorText(err), "error"));
  }, [notify]);
  // A new version (approved fix, restore) replaces what is on screen.
  useEffect(() => {
    setName(agent.name);
    setCard(agent.card);
  }, [agent.version, agent.name, agent.card]);

  const dirty = name !== agent.name || shown(card) !== shown(agent.card);

  async function save() {
    setBusy(true);
    try {
      const updated = await window.growmos.agents.update({
        id: agent.id,
        baseVersion: agent.version,
        name: name.trim(),
        card: {
          job: card.job,
          never: card.never,
          knowledgeTables: card.knowledgeTables,
          model: card.model,
          instructions: card.instructions,
        },
      });
      notify(`Saved as version ${updated.version}`);
      onAgentChanged(updated);
    } catch (err) {
      notify(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.card}>
      <Field label="Name">
        <Input value={name} onChange={(_, d) => setName(d.value)} />
      </Field>
      <RoleCardForm card={card} onChange={setCard} tables={tables} ownTable={agent.slug} choices={choices} modelsLoading={loading} />
      <div className={s.actions}>
        <Button
          appearance="primary"
          icon={busy ? <Spinner size="tiny" /> : <Save20Regular />}
          disabled={!dirty || busy || !name.trim()}
          onClick={() => void save()}
        >
          Save
        </Button>
      </div>
    </div>
  );
}
