import { Button, Checkbox, Field, Input, Label, makeStyles, Tag, TagGroup, Textarea, tokens, useId } from "@fluentui/react-components";
import { Add20Regular } from "@fluentui/react-icons";
import type { KbTable, ProviderModelChoices, RoleCard } from "@growmos/shared";
import { useState } from "react";
import { ModelSelect } from "./ModelSelect";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "14px" },
  addRow: { display: "flex", gap: "8px" },
  grow: { flex: "1" },
  tags: { display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "6px" },
  tables: { display: "flex", flexWrap: "wrap", columnGap: "16px" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
});

/** The editable part of a role card: job, never, knowledge, model, instructions. */
export function RoleCardForm({
  card,
  onChange,
  tables,
  ownTable,
  choices,
  modelsLoading,
}: {
  card: RoleCard;
  onChange: (card: RoleCard) => void;
  tables: KbTable[];
  /** The agent's own table: always on, can't be removed. */
  ownTable: string;
  choices: ProviderModelChoices[];
  modelsLoading?: boolean;
}) {
  const s = useStyles();
  const tablesLabel = useId("tables");
  const [never, setNever] = useState("");
  const set = (patch: Partial<RoleCard>) => onChange({ ...card, ...patch });

  const addNever = () => {
    const v = never.trim();
    if (v && !card.never.includes(v)) set({ never: [...card.never, v] });
    setNever("");
  };
  const toggle = (name: string, on: boolean) =>
    set({ knowledgeTables: on ? [...card.knowledgeTables, name] : card.knowledgeTables.filter((n) => n !== name) });
  const others = tables.filter((t) => t.name !== ownTable);

  return (
    <div className={s.form}>
      <Field label="Job">
        <Textarea rows={3} resize="vertical" value={card.job} onChange={(_, d) => set({ job: d.value })} />
      </Field>

      <Field label="Never">
        <div className={s.addRow}>
          <Input
            className={s.grow}
            value={never}
            onChange={(_, d) => setNever(d.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addNever();
              }
            }}
          />
          <Button icon={<Add20Regular />} onClick={addNever} disabled={!never.trim()}>
            Add
          </Button>
        </div>
        {card.never.length > 0 && (
          <TagGroup
            className={s.tags}
            onDismiss={(_, d) => set({ never: card.never.filter((n) => n !== d.value) })}
            aria-label="Never list"
          >
            {card.never.map((n) => (
              <Tag key={n} value={n} dismissible dismissIcon={{ "aria-label": `Remove ${n}` }}>
                {n}
              </Tag>
            ))}
          </TagGroup>
        )}
      </Field>

      <div role="group" aria-labelledby={tablesLabel}>
        <Label id={tablesLabel} weight="semibold">
          Knowledge
        </Label>
        <div className={s.tables}>
          <Checkbox checked disabled label={ownTable || "own table"} />
          {others.map((t) => (
            <Checkbox
              key={t.id}
              label={t.name}
              checked={card.knowledgeTables.includes(t.name)}
              onChange={(_, d) => toggle(t.name, d.checked === true)}
            />
          ))}
        </div>
      </div>

      <Field label="Model">
        <ModelSelect choices={choices} value={card.model} onChange={(model) => set({ model })} loading={modelsLoading} />
      </Field>

      <Field label="Instructions">
        <Textarea rows={8} resize="vertical" value={card.instructions} onChange={(_, d) => set({ instructions: d.value })} />
      </Field>
    </div>
  );
}
