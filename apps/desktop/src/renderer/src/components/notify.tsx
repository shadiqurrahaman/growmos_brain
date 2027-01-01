import { Link, Toast, ToastTitle, ToastTrigger, useToastController } from "@fluentui/react-components";
import { useCallback } from "react";

/** Short success / warning / error messages in the bottom-right corner. */
export function useNotify(toasterId: string) {
  const { dispatchToast } = useToastController(toasterId);
  return useCallback(
    (message: string, intent: "success" | "error" | "warning" | "info" = "success", action?: { label: string; onClick: () => void }) =>
      dispatchToast(
        <Toast>
          <ToastTitle
            action={
              action && (
                // Pressing it closes the toast.
                <ToastTrigger>
                  <Link as="button" onClick={action.onClick}>
                    {action.label}
                  </Link>
                </ToastTrigger>
              )
            }
          >
            {message}
          </ToastTitle>
        </Toast>,
        // Long enough to reach an action.
        { intent, timeout: intent === "success" && !action ? 2500 : 8000 },
      ),
    [dispatchToast],
  );
}

/** The engine's error messages are written for people; show them as they are. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong. Please try again.";
}
