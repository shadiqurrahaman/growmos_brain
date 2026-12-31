import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Spinner } from "@fluentui/react-components";
import { ignoreRepeatClick } from "./plugins";

/** The confirm before an agent is turned off (Archive) or a plugin disabled: what stays, and what stops. */
export function StopAgentDialog({
  title,
  action,
  openTasks,
  busy,
  onCancel,
  onConfirm,
}: {
  title: string;
  /** Label of the confirming button. */
  action: string;
  /** Queued and working tasks that will stop. */
  openTasks: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open modalType="alert" onOpenChange={(_, d) => !d.open && onCancel()}>
      <DialogSurface style={{ maxWidth: "440px" }} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent>
            Chats and knowledge are kept.
            {openTasks > 0 && ` ${openTasks} open ${openTasks === 1 ? "task" : "tasks"} will stop.`}
          </DialogContent>
          <DialogActions>
            <Button onClick={onCancel}>Cancel</Button>
            <Button appearance="primary" icon={busy ? <Spinner size="tiny" /> : undefined} disabledFocusable={busy} onClick={() => !busy && onConfirm()}>
              {action}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
