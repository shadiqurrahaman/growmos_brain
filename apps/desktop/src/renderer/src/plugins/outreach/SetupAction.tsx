import { Button } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import type { SetupActionProps } from "../types";
import { openConnect } from "./connect";

/** Nothing can be sent without a mailbox: offered in Setup while there is none. */
export function ConnectFromSetup({ disabled, className, save }: SetupActionProps) {
  const [none, setNone] = useState(false);
  useEffect(() => {
    void window.growmos.mail.accounts().then((a) => setNone(a.length === 0), () => {});
  }, []);
  if (!none) return null;
  return (
    <Button className={className} disabled={disabled} onClick={() => save(() => openConnect())}>
      Connect mailbox
    </Button>
  );
}
