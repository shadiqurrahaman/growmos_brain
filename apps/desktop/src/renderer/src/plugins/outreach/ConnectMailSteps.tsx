import { Badge, Button, Field, Input, makeStyles, Spinner } from "@fluentui/react-components";
import { Checkmark16Filled, CheckmarkCircle48Filled, Copy20Regular, Open20Regular } from "@fluentui/react-icons";
import type { MailAccount, MailSignInCode } from "@growmos/shared";
import { useCardStyles } from "../../components/cardStyles";
import { ProviderLogo } from "./ProviderLogo";

const useStyles = makeStyles({
  code: { fontSize: "28px", fontWeight: 600, letterSpacing: "3px", userSelect: "text" },
  link: { flex: "1 1 200px", minWidth: 0 },
  done: { display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", padding: "4px 0 8px", textAlign: "center" },
  tick: { color: "#107c10" },
  email: { overflowWrap: "anywhere" },
});

/** The browser is open: wait for it. The link also works in another browser on this PC. */
export function SignInWaiting({
  brand,
  link,
  code,
  onCopied,
  onCancel,
}: {
  brand: string;
  link: string;
  code: MailSignInCode | null;
  onCopied: (ok: boolean) => void;
  onCancel: () => void;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => onCopied(true), () => onCopied(false));
  const url = code?.verificationUri ?? link;
  return (
    <div className={s.col}>
      <div className={s.row} role="status">
        <Spinner size="tiny" />
        <span>Waiting for {brand}</span>
      </div>
      {code && (
        <div className={s.row}>
          <span className={c.code}>{code.userCode}</span>
          <Button icon={<Copy20Regular />} onClick={() => copy(code.userCode)}>
            Copy code
          </Button>
        </div>
      )}
      {url && (
        <Field label="Sign-in link">
          <div className={s.row}>
            <Input className={c.link} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            <Button icon={<Copy20Regular />} onClick={() => copy(url)}>
              Copy link
            </Button>
          </div>
        </Field>
      )}
      <div className={s.row}>
        {url && (
          <Button icon={<Open20Regular />} onClick={() => window.open(url, "_blank")}>
            {code ? "Open page" : "Open again"}
          </Button>
        )}
        <Button appearance="subtle" onClick={onCancel}>
          Cancel sign-in
        </Button>
      </div>
    </div>
  );
}

/** Signed in: what was allowed, and the name emails are sent with. */
export function MailboxReady({ account, name, onName }: { account: MailAccount; name: string; onName: (name: string) => void }) {
  const s = useCardStyles();
  const c = useStyles();
  return (
    <>
      <div className={c.done} role="status">
        <CheckmarkCircle48Filled className={c.tick} />
        <div className={s.row}>
          <ProviderLogo provider={account.provider} />
          <strong className={c.email}>{account.email}</strong>
        </div>
        <div className={s.row}>
          <Badge appearance="tint" color="success" shape="rounded" icon={<Checkmark16Filled />}>
            Mail
          </Badge>
          {account.calendar && (
            <Badge appearance="tint" color="success" shape="rounded" icon={<Checkmark16Filled />}>
              Calendar
            </Badge>
          )}
        </div>
      </div>
      <Field label="Your name" required>
        <Input autoFocus value={name} maxLength={100} placeholder="Shown on your emails" onChange={(_, d) => onName(d.value)} />
      </Field>
    </>
  );
}
