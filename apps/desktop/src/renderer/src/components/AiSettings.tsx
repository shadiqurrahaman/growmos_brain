import { Badge, Button, Input, makeStyles, mergeClasses, Spinner, Text, tokens } from "@fluentui/react-components";
import {
  CheckmarkCircle20Filled,
  Delete20Regular,
  PlugConnected20Regular,
  Save20Regular,
  Warning16Regular,
} from "@fluentui/react-icons";
import type { AiProvider, AiProviderStatus, AiStatus } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { AgentAvatar } from "./AgentAvatar";
import { priceLine, providerOf, TAG_LABEL, useModelChoices } from "../modelChoices";
import { errorText, useNotify } from "./notify";

const useStyles = makeStyles({
  card: {
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    padding: "12px 16px 16px",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  head: { display: "flex", alignItems: "center", gap: "10px" },
  providers: { display: "flex", flexDirection: "column" },
  prow: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap",
    padding: "10px 0",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  pname: { width: "120px", fontWeight: 600 },
  hint: { fontSize: "13px", color: tokens.colorNeutralForeground3 },
  spacer: { flex: "1" },
  keyInput: { flex: "1 1 240px", minWidth: "200px" },
  group: { display: "flex", flexDirection: "column", gap: "6px" },
  groupName: { fontSize: "12px", fontWeight: 600, color: tokens.colorNeutralForeground3 },
  tiles: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "10px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "10px 12px",
    textAlign: "left",
    font: "inherit",
    cursor: "pointer",
    background: "#ffffff",
    color: tokens.colorNeutralForeground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd" },
  },
  tileOn: {
    background: "#ebf3fc",
    color: "#0f548c",
    boxShadow: "inset 3px 0 0 #0f6cbd",
    ":hover": { boxShadow: "inset 3px 0 0 #0f6cbd" },
  },
  tileTop: { display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "12px", fontWeight: 600 },
  tileName: { fontWeight: 600, overflowWrap: "anywhere" },
  tilePrice: { fontSize: "12px", color: tokens.colorNeutralForeground3 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: "13px" },
});

export function AiSettings({ toasterId }: { toasterId: string }) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const { choices, reload } = useModelChoices();
  const [status, setStatus] = useState<AiStatus | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await window.growmos.ai.status());
      reload();
      // The engine may have just chosen the auto default; read the status again.
      setStatus(await window.growmos.ai.status());
    } catch (err) {
      notify(errorText(err), "error");
    }
  }, [reload, notify]);
  useEffect(() => void load(), [load]);

  function choose(id: string) {
    void window.growmos.ai
      .setDefaultModel(id)
      .then(load)
      .catch((err: unknown) => notify(errorText(err), "error"));
  }

  if (!status) return null;
  const def = status.defaultModel;
  const inPicks = def ? choices.some((c) => c.picks.some((p) => p.id === def)) : false;
  const defProvider = def ? status.providers.find((p) => p.id === providerOf(def)) : undefined;
  const keyMissing = Boolean(def && !status.fake && defProvider && !defProvider.hasKey);

  return (
    <section className={s.card} aria-label="AI">
      <div className={s.head}>
        <Text as="h2" size={400} weight="semibold">
          AI
        </Text>
        {status.fake && (
          <Badge appearance="tint" color="warning">
            Fake mode
          </Badge>
        )}
      </div>

      <div className={s.providers} role="list" aria-label="Providers">
        {status.providers.map((p) => (
          <ProviderRow key={p.id} p={p} canStore={status.canStoreKey} toasterId={toasterId} onChanged={load} />
        ))}
      </div>
      {!status.canStoreKey && <span className={s.muted}>This PC can't store a key safely.</span>}

      {(choices.length > 0 || def) && (
        <>
          <div className={s.head}>
            <Text weight="semibold">Default model</Text>
            {status.defaultModelAuto && (
              <Badge appearance="tint" color="informative">
                Auto
              </Badge>
            )}
            {keyMissing && (
              <Badge appearance="tint" color="warning" icon={<Warning16Regular />}>
                Key missing
              </Badge>
            )}
          </div>
          {def && !inPicks && (
            <div className={s.group}>
              <div className={s.tiles} role="group" aria-label="Current model">
                <ModelTile label="Current" name={def} price={null} id={def} warn={keyMissing} on={def === def} onChoose={choose} />
              </div>
            </div>
          )}
          {choices.map((c) => (
            <div key={c.provider} className={s.group}>
              <span className={s.groupName}>{c.providerName}</span>
              <div className={s.tiles} role="group" aria-label={c.providerName}>
                {c.picks.map((m) => (
                  <ModelTile key={m.id} label={TAG_LABEL[m.tag]} name={m.name} price={priceLine(m.promptPrice, m.completionPrice)} id={m.id} on={def === m.id} onChoose={choose} />
                ))}
              </div>
            </div>
          ))}
        </>
      )}
    </section>
  );
}

function ModelTile({
  label,
  name,
  price,
  id,
  on,
  warn,
  onChoose,
}: {
  label: string;
  name: string;
  price: string | null;
  id: string;
  on: boolean;
  warn?: boolean;
  onChoose: (id: string) => void;
}) {
  const s = useStyles();
  return (
    <button className={mergeClasses(s.tile, on && s.tileOn)} aria-pressed={on} onClick={() => onChoose(id)}>
      <span className={s.tileTop}>
        {label}
        {on && <CheckmarkCircle20Filled color="#0f6cbd" />}
      </span>
      <span className={s.tileName}>{name}</span>
      {price && <span className={s.tilePrice}>{price}</span>}
      {warn && (
        <Badge appearance="tint" color="warning" icon={<Warning16Regular />}>
          Key missing
        </Badge>
      )}
    </button>
  );
}

function ProviderRow({
  p,
  canStore,
  toasterId,
  onChanged,
}: {
  p: AiProviderStatus;
  canStore: boolean;
  toasterId: string;
  onChanged: () => Promise<void>;
}) {
  const s = useStyles();
  const notify = useNotify(toasterId);
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | "remove" | null>(null);

  async function run(kind: "save" | "test" | "remove", fn: () => Promise<string>) {
    setBusy(kind);
    try {
      notify(await fn());
      return true;
    } catch (err) {
      notify(errorText(err), "error");
      return false;
    } finally {
      setBusy(null);
      await onChanged().catch(() => {});
    }
  }

  const editing = !p.hasKey || replacing;

  return (
    <div className={s.prow} role="listitem" aria-label={p.name}>
      <AgentAvatar name={p.name} size={28} />
      <span className={s.pname}>{p.name}</span>
      {p.keyUnreadable ? (
        <Badge appearance="tint" color="danger">
          Key unreadable
        </Badge>
      ) : p.hasKey ? (
        <>
          <Badge appearance="tint" color="success">
            Connected
          </Badge>
          <span className={s.hint}>{p.keyHint}</span>
        </>
      ) : (
        <Badge appearance="tint" color="informative">
          No key
        </Badge>
      )}
      {editing ? (
        <>
          <Input
            className={s.keyInput}
            type="password"
            autoComplete="off"
            aria-label={`${p.name} key`}
            placeholder="Paste key"
            value={key}
            disabled={!canStore || busy !== null}
            onChange={(_, d) => setKey(d.value)}
          />
          <Button
            appearance="primary"
            icon={busy === "save" ? <Spinner size="tiny" /> : <Save20Regular />}
            disabled={!key.trim() || busy !== null || !canStore}
            onClick={() =>
              void run("save", async () => {
                await window.growmos.ai.setKey(key.trim(), p.id as AiProvider);
                setKey("");
                setReplacing(false);
                return "Key saved";
              })
            }
          >
            Save key
          </Button>
          {replacing && (
            <Button
              appearance="subtle"
              disabled={busy !== null}
              onClick={() => {
                setReplacing(false);
                setKey("");
              }}
            >
              Cancel
            </Button>
          )}
        </>
      ) : (
        <>
          <span className={s.spacer} />
          <Button
            icon={busy === "test" ? <Spinner size="tiny" /> : <PlugConnected20Regular />}
            disabled={busy !== null}
            onClick={() =>
              void run("test", async () => {
                await window.growmos.ai.testConnection(p.id as AiProvider);
                return "Connected";
              })
            }
          >
            Test
          </Button>
          <Button disabled={busy !== null} onClick={() => setReplacing(true)}>
            Replace
          </Button>
          <Button
            icon={<Delete20Regular />}
            disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(`Remove the ${p.name} key?`)) return;
              void run("remove", async () => {
                await window.growmos.ai.clearKey(p.id as AiProvider);
                return "Key removed";
              });
            }}
          >
            Remove
          </Button>
        </>
      )}
    </div>
  );
}
