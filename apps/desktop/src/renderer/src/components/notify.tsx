import { Toast, ToastTitle, useToastController } from "@fluentui/react-components";
import { useCallback } from "react";

/** Short success / error messages in the bottom-right corner. */
export function useNotify(toasterId: string) {
  const { dispatchToast } = useToastController(toasterId);
  return useCallback(
    (message: string, intent: "success" | "error" = "success") =>
      dispatchToast(
        <Toast>
          <ToastTitle>{message}</ToastTitle>
        </Toast>,
        { intent, timeout: intent === "error" ? 6000 : 2500 },
      ),
    [dispatchToast],
  );
}

/** The engine's error messages are written for people; show them as they are. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong. Please try again.";
}
