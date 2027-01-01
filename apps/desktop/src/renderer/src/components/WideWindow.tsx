import { Button, Dialog, DialogSurface, DialogTitle, makeStyles } from "@fluentui/react-components";
import { Dismiss20Regular } from "@fluentui/react-icons";
import type { HTMLAttributes, ReactNode } from "react";
import { ignoreRepeatClick } from "./plugins";

const useStyles = makeStyles({
  surface: {
    width: "min(1000px, calc(100vw - 32px))",
    maxWidth: "min(1000px, calc(100vw - 32px))",
    height: "calc(100vh - 56px)",
    maxHeight: "calc(100vh - 56px)",
    padding: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  title: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 8px 6px 16px", background: "#f3f2f1", flexShrink: 0 },
  name: { fontSize: "16px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  main: { flex: 1, minHeight: 0, display: "flex" },
});

/** A nearly full-screen window: a title bar with Close across the whole width, the work below. */
export function WideWindow({
  title,
  closeDisabled,
  onClose,
  children,
  after,
  drop,
}: {
  title: string;
  closeDisabled?: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Small dialogs that open on top of this window. */
  after?: ReactNode;
  /** Handlers that let the whole window take dropped files. */
  drop?: Pick<HTMLAttributes<HTMLElement>, "onDragOver" | "onDragLeave" | "onDrop">;
}) {
  const s = useStyles();
  return (
    // A click outside must not close it.
    <Dialog open onOpenChange={(_, d) => !d.open && d.type !== "backdropClick" && !closeDisabled && onClose()}>
      <DialogSurface className={s.surface} onClickCapture={ignoreRepeatClick} {...drop}>
        <div className={s.title}>
          <DialogTitle className={s.name} action={null}>
            {title}
          </DialogTitle>
          <Button appearance="subtle" aria-label="Close" title="Close" icon={<Dismiss20Regular />} disabled={closeDisabled} onClick={onClose} />
        </div>
        <div className={s.main}>{children}</div>
        {after}
      </DialogSurface>
    </Dialog>
  );
}
