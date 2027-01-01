import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { Add20Regular, Dismiss20Regular } from "@fluentui/react-icons";
import type { KbTable, PluginInfo } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { KnowledgeDialog } from "./KnowledgeDialog";
import { errorText } from "./notify";
import { ignoreRepeatClick, usePlugins } from "./plugins";
import { pluginScreens } from "../plugins";
import { PluginIcon } from "./pluginUi";

const useStyles = makeStyles({
  surface: { width: "480px", maxWidth: "calc(100vw - 48px)" },
  name: { display: "flex", alignItems: "center", gap: "10px" },
  body: { display: "flex", flexDirection: "column", gap: "8px" },
  ask: { fontWeight: 600 },
  // Not squeezed by the dialog, and room for the last label (2px taller than its row): a scroll bar only for many.
  list: { display: "flex", flexDirection: "column", maxHeight: "40vh", overflowY: "auto", flexShrink: 0, paddingBottom: "2px" },
  action: { whiteSpace: "nowrap" },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" },
  count: { fontSize: "13px", color: tokens.colorNeutralForeground3 },
  start: { alignSelf: "flex-start" },
  error: { color: "#a4262c", fontSize: "13px" },
});

/** A plugin's setup: which knowledge its agent reads. */
export function PluginSetupDialog({ pluginId, toasterId, onClose }: { pluginId: string; toasterId: string; onClose: () => void }) {
  const plugin = usePlugins()?.find((p) => p.id === pluginId);
  return <ErrorBoundary fallback={null}>{plugin && <Body plugin={plugin} toasterId={toasterId} onClose={onClose} />}</ErrorBoundary>;
}

function Body({ plugin, toasterId, onClose }: { plugin: PluginInfo; toasterId: string; onClose: () => void }) {
  const s = useStyles();
  const SetupAction = pluginScreens(plugin.id).SetupAction;
  const [tables, setTables] = useState<KbTable[] | null>(null);
  // The agent's own knowledge base: always read, so ticked and locked.
  const [own, setOwn] = useState<string | undefined>(undefined);
  const [picked, setPicked] = useState(() => new Set(plugin.knowledge));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [making, setMaking] = useState(false);
  const saving = useRef(false);
  const agentId = plugin.agents[0]?.id;

  const load = useCallback(() => {
    Promise.all([window.growmos.kb.listTables(), window.growmos.agents.list()])
      .then(([list, agents]) => {
        setOwn(agents.find((a) => a.id === agentId)?.slug);
        setTables(list);
      })
      .catch((err: unknown) => setError(errorText(err)));
  }, [agentId]);
  useEffect(() => {
    load();
  }, [load]);
  const shown = tables?.filter((t) => t.name !== own || t.entryCount > 0) ?? [];

  /** Saves and closes; `then` runs only when it was saved. */
  async function save(then?: () => void) {
    if (saving.current || !tables) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      if (plugin.state === "enabled") await window.growmos.plugins.setKnowledge(plugin.id, [...picked]);
      onClose();
      then?.();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    } finally {
      saving.current = false;
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        // A click outside must not throw the ticks away.
        if (!d.open && d.type !== "backdropClick" && !busy) onClose();
      }}
    >
      <DialogSurface className={s.surface} aria-label={`${plugin.name} setup`} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle
            action={<Button appearance="subtle" aria-label="Close" title="Close" icon={<Dismiss20Regular />} disabled={busy} onClick={onClose} />}
          >
            <span className={s.name}>
              <PluginIcon id={plugin.id} />
              Setup
            </span>
          </DialogTitle>
          <DialogContent className={s.body}>
            <span className={s.ask}>Which knowledge should it use?</span>
            <div className={s.list} role="group" aria-label="Knowledge bases">
              {shown.map((t) => (
                <div key={t.id} className={s.row}>
                  <Checkbox
                    label={t.name}
                    checked={t.name === own || picked.has(t.name)}
                    disabled={t.name === own || busy}
                    onChange={(_, d) =>
                      setPicked((all) => {
                        const next = new Set(all);
                        if (d.checked === true) next.add(t.name);
                        else next.delete(t.name);
                        return next;
                      })
                    }
                  />
                  <span className={s.count} aria-label={`${t.entryCount} entries`}>
                    {t.entryCount}
                  </span>
                </div>
              ))}
            </div>
            <Button className={s.start} icon={<Add20Regular />} disabled={busy} onClick={() => setMaking(true)}>
              New knowledge base
            </Button>
            {error && (
              <span className={s.error} role="alert">
                {error}
              </span>
            )}
          </DialogContent>
          <DialogActions>
            {SetupAction && <SetupAction className={s.action} disabled={busy || !tables} save={(then) => void save(then)} />}
            <Button appearance="primary" icon={busy ? <Spinner size="tiny" /> : undefined} disabled={busy || !tables} onClick={() => void save()}>
              Save
            </Button>
          </DialogActions>
        </DialogBody>
        {making && (
          <KnowledgeDialog
            toasterId={toasterId}
            onClose={() => setMaking(false)}
            onDone={(t) => {
              setPicked((all) => new Set([...all, t.name]));
              load();
            }}
          />
        )}
      </DialogSurface>
    </Dialog>
  );
}
