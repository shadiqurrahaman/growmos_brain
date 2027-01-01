import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Select, Spinner } from "@fluentui/react-components";
import type { LeadAddResult, MailAccount } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { pingWaiting } from "../../components/waiting";
import { halfTyped, MOVED_MS, useLock } from "../../components/shared";
import { useCardStyles } from "../../components/cardStyles";

/** Send time and mailbox for the ticked results, as for a new email. Nothing is sent from here. */
export function AddFoundDialog({
  searchId,
  ids,
  onAdded,
  onClose,
}: {
  searchId: string;
  /** The ticked results that can still be added. */
  ids: string[];
  onAdded: (result: LeadAddResult) => void;
  onClose: () => void;
}) {
  const s = useCardStyles();
  const [sendAt, setSendAt] = useState("");
  const [accountId, setAccountId] = useState("");
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const time = useRef<HTMLInputElement | null>(null);
  const sending = useRef(false);
  // Off as it opens, and again when the number changes under the pointer.
  const locked = useLock(String(ids.length), MOVED_MS, true);

  useEffect(() => void window.growmos.mail.accounts().then(setAccounts).catch(() => {}), []);

  async function add() {
    if (sending.current || locked || !ids.length) return;
    if (halfTyped(time.current)) return setError("Finish the time, or clear it.");
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await window.growmos.finder.add(searchId, ids, { sendAt: sendAt || undefined, accountId: accountId || undefined });
      pingWaiting();
      onAdded(result);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      sending.current = false;
    }
  }

  const label = `Add ${ids.length} ${ids.length === 1 ? "lead" : "leads"}`;
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: "420px" }} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>{label}</DialogTitle>
          <DialogContent>
            <form
              id="add-found"
              className={s.col}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void add();
              }}
            >
              <Field label="Not before">
                <Input type="datetime-local" input={{ ref: time }} value={sendAt} onChange={(_, d) => setSendAt(d.value)} />
              </Field>
              {accounts.length > 1 && (
                <Field label="Send from">
                  <Select value={accountId} onChange={(_, d) => setAccountId(d.value)}>
                    <option value="">Default mailbox</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.email}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {error && (
                <span className={s.error} role="alert">
                  {error}
                </span>
              )}
            </form>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button appearance="primary" type="submit" form="add-found" icon={busy ? <Spinner size="tiny" /> : undefined} disabled={busy || locked || !ids.length}>
              {label}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
