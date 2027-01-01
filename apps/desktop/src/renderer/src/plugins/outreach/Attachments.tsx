import { Button, Tag, TagGroup } from "@fluentui/react-components";
import { Attach20Regular } from "@fluentui/react-icons";
import { errorText } from "../../components/notify";
import { useCardStyles } from "../../components/cardStyles";

/** Attached file names, removable, with "Attach" (files from the GrowMos folder or copied into it). */
export function AttachmentPicker({
  value,
  onChange,
  onError,
  disabled,
}: {
  value: string[];
  onChange: (names: string[]) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const s = useCardStyles();
  const pick = async () => {
    try {
      const names = await window.growmos.outreach.pickAttachments();
      if (names.length) onChange([...new Set([...value, ...names])]);
    } catch (err) {
      onError(errorText(err));
    }
  };
  return (
    <div className={s.row}>
      {value.length > 0 && (
        <TagGroup aria-label="Attached files" className={s.row} onDismiss={(_, d) => onChange(value.filter((n) => n !== d.value))}>
          {value.map((name) => (
            <Tag key={name} value={name} dismissible dismissIcon={{ "aria-label": `Remove ${name}` }} disabled={disabled}>
              {name}
            </Tag>
          ))}
        </TagGroup>
      )}
      <Button size="small" icon={<Attach20Regular />} disabled={disabled} onClick={() => void pick()}>
        Attach
      </Button>
    </div>
  );
}
