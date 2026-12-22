import { Dropdown, Option, OptionGroup } from "@fluentui/react-components";
import type { ProviderModelChoices } from "@growmos/shared";
import { TAG_LABEL } from "../modelChoices";

const DEFAULT = "__default";

/** Default model + the suggested models of each provider. No full catalog. */
export function ModelSelect({
  choices,
  value,
  onChange,
  loading,
}: {
  choices: ProviderModelChoices[];
  value: string | null;
  onChange: (id: string | null) => void;
  loading?: boolean;
}) {
  const all = choices.flatMap((c) => c.picks.map((p) => ({ ...p, provider: c.providerName })));
  const known = value ? all.find((p) => p.id === value) : undefined;
  const text = !value ? "Default model" : known ? `${known.provider} \u00b7 ${TAG_LABEL[known.tag]} \u00b7 ${known.name}` : value;

  return (
    <Dropdown
      value={loading && !value ? "Loading models" : text}
      selectedOptions={[value ?? DEFAULT]}
      onOptionSelect={(_, d) => onChange(d.optionValue && d.optionValue !== DEFAULT ? d.optionValue : null)}
    >
      <Option value={DEFAULT} text="Default model">
        Default model
      </Option>
      {value && !known && (
        <Option value={value} text={value}>
          {value}
        </Option>
      )}
      {choices.map((c) => (
        <OptionGroup key={c.provider} label={c.providerName}>
          {c.picks.map((p) => (
            <Option key={p.id} value={p.id} text={`${c.providerName} \u00b7 ${TAG_LABEL[p.tag]} \u00b7 ${p.name}`}>
              {TAG_LABEL[p.tag]} {"\u00b7"} {p.name}
            </Option>
          ))}
        </OptionGroup>
      ))}
    </Dropdown>
  );
}
