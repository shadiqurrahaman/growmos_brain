import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  makeStyles,
  Select,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeft20Regular, ChevronDown16Regular, ChevronRight16Regular } from "@fluentui/react-icons";
import type { MailAccount, MailProviderInfo, MailSignInCode, MailSignInOptions } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { useCardStyles } from "../../components/cardStyles";
import { MailboxReady, SignInWaiting } from "./ConnectMailSteps";
import { ProviderLogo } from "./ProviderLogo";

const useStyles = makeStyles({
  surface: { width: "520px", maxWidth: "calc(100vw - 48px)" },
  tiles: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: "10px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "6px",
    padding: "14px 8px",
    minHeight: "84px",
    font: "inherit",
    textAlign: "center",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    background: "#ffffff",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    ":hover": { boxShadow: "inset 0 0 0 1px #0f6cbd", background: "#f5faff" },
    ":disabled": { cursor: "default", color: "#605e5c", background: "#f3f2f1", boxShadow: "none" },
  },
  off: { fontSize: "12px" },
  title: { display: "flex", alignItems: "center", gap: "10px" },
  two: { display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: "10px", "& .fui-Input": { minWidth: 0 } },
  left: { alignSelf: "flex-start" },
});

const empty = { username: "", imapHost: "", imapPort: "993", smtpHost: "", smtpPort: "465", smtpSecurity: "ssl" };

const differs = (s: typeof empty, p: MailProviderInfo) =>
  s.imapHost !== p.imapHost ||
  Number(s.imapPort) !== p.imapPort ||
  s.smtpHost !== p.smtpHost ||
  Number(s.smtpPort) !== p.smtpPort ||
  s.smtpSecurity !== p.smtpSecurity;

/**
 * Pick the provider. Gmail and Outlook go straight to their sign-in page in the browser; the others ask for name and
 * password. Also used to connect a mailbox again.
 */
export function ConnectMailDialog({
  account,
  calendar,
  toasterId,
  onClose,
}: {
  account?: MailAccount;
  /** Signing in again to use the calendar: only "Sign in with" can do that. */
  calendar?: boolean;
  toasterId: string;
  onClose: () => void;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const [providers, setProviders] = useState<MailProviderInfo[] | null>(null);
  const [options, setOptions] = useState<MailSignInOptions>({ google: false, microsoft: false });
  const [picked, setPicked] = useState<MailProviderInfo | null>(null);
  const [name, setName] = useState(account?.senderName ?? "");
  const [email, setEmail] = useState(account?.email ?? "");
  const [password, setPassword] = useState("");
  const [server, setServer] = useState(empty);
  const [advanced, setAdvanced] = useState(false);
  // Gmail signs in through the browser; the app password is asked for when wanted.
  const [byPassword, setByPassword] = useState(account?.auth === "password");
  const [busy, setBusy] = useState<"password" | "signin" | "name" | null>(null);
  const [code, setCode] = useState<MailSignInCode | null>(null);
  const [link, setLink] = useState("");
  /** Signed in: the last step. */
  const [ready, setReady] = useState<MailAccount | null>(null);
  const [error, setError] = useState("");
  /** The sign-in being waited for, 0 = none. What an older one says no longer counts. */
  const signing = useRef(0);
  const signIns = useRef(0);
  const tiles = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<string | null>(null);

  // Back to the providers: the keyboard goes to the one it came from.
  useEffect(() => {
    if (picked || !cameFrom.current) return;
    tiles.current?.querySelector<HTMLElement>(`[data-provider="${cameFrom.current}"]`)?.focus();
    cameFrom.current = null;
  }, [picked]);

  const pick = (p: MailProviderInfo) => {
    setPicked(p);
    setError("");
    setPassword("");
    // Connecting again starts from what worked before, not from the provider's defaults.
    const was = account?.provider === p.id ? account.server : null;
    const next = {
      username: was?.username ?? "",
      imapHost: was?.imapHost ?? p.imapHost,
      imapPort: String(was?.imapPort ?? p.imapPort),
      smtpHost: was?.smtpHost ?? p.smtpHost,
      smtpPort: String(was?.smtpPort ?? p.smtpPort),
      smtpSecurity: was?.smtpSecurity ?? p.smtpSecurity,
    };
    setServer(next);
    const otherName = !!next.username && next.username !== account?.email;
    // The owner's own servers are on show anyway.
    const otherServers = p.id !== "imap" && differs(next, p);
    setAdvanced(!!was && (otherName || otherServers));
  };

  useEffect(() => {
    Promise.all([window.growmos.mail.providers(), window.growmos.mail.signInOptions()])
      .then(([list, o]) => {
        setProviders(list);
        setOptions(o);
        const again = list.find((p) => p.id === account?.provider);
        if (again) pick(again);
      })
      .catch((err: unknown) => notify(errorText(err), "error"));
    const offs = [window.growmos.mail.onSignInCode(setCode), window.growmos.mail.onSignInLink(setLink)];
    return () => {
      for (const off of offs) off();
      if (signing.current) void window.growmos.mail.cancelSignIn().catch(() => {});
    };
  }, []);

  const signInOnly = picked?.id === "outlook" || !!calendar;
  const canSignIn = picked?.id === "gmail" ? options.google : picked?.id === "outlook" && options.microsoft;
  const own = picked?.id === "imap";
  const gmail = picked?.id === "gmail";
  const showPassword = !signInOnly && busy !== "signin" && (!gmail || !canSignIn || byPassword);
  const filled = !!name.trim() && !!email.trim() && !!password && (!own || (!!server.imapHost.trim() && !!server.smtpHost.trim()));

  const done = () => {
    notify("Mailbox connected");
    onClose();
  };

  async function connect() {
    if (!picked || busy || !filled || !showPassword) return;
    setBusy("password");
    setError("");
    const secret = password;
    setPassword("");
    const imapPort = Number(server.imapPort);
    const smtpPort = Number(server.smtpPort);
    // The provider's own servers need not be sent; the owner's changes (or their own server) do.
    const changed = own || differs(server, picked) || (account?.provider === picked.id && !!account.server);
    try {
      await window.growmos.mail.connect({
        provider: picked.id,
        email: email.trim(),
        password: secret,
        senderName: name.trim(),
        username: server.username.trim() || undefined,
        ...(changed
          ? {
              imapHost: server.imapHost.trim(),
              imapPort,
              smtpHost: server.smtpHost.trim(),
              smtpPort,
              smtpSecurity: server.smtpSecurity as "ssl" | "starttls",
            }
          : {}),
      });
      done();
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  }

  /** Opens the provider's page in the browser; mail and calendar are allowed there in one go. */
  async function signIn(p: MailProviderInfo) {
    const id = (signing.current = ++signIns.current);
    setBusy("signin");
    setError("");
    setCode(null);
    setLink("");
    try {
      const connected = await window.growmos.mail.signIn({
        provider: p.id as "gmail" | "outlook",
        // Signing in again stays on the same mailbox. A password mailbox can't be "signed in again": signing in with
        // the same address takes it over.
        accountId: account && account.auth !== "password" ? account.id : undefined,
        calendar: true,
      });
      if (signing.current !== id) return;
      signing.current = 0;
      setBusy(null);
      if (account && connected.senderName) return done();
      setName(connected.senderName);
      setReady(connected);
    } catch (err) {
      // Closed or cancelled on purpose: nothing to report.
      if (signing.current !== id) return;
      signing.current = 0;
      setError(errorText(err));
      setBusy(null);
    }
  }

  const cancelSignIn = () => {
    if (!signing.current) return;
    signing.current = 0;
    setBusy(null);
    void window.growmos.mail.cancelSignIn().catch((err: unknown) => notify(errorText(err), "error"));
  };

  async function finish() {
    if (!ready || busy || !name.trim()) return;
    setBusy("name");
    setError("");
    try {
      if (name.trim() !== ready.senderName) await window.growmos.mail.setSenderName(ready.id, name.trim());
      done();
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  }

  const serverField = (key: keyof typeof empty, label: string) => (
    <Field label={label}>
      <Input value={server[key]} onChange={(_, d) => setServer({ ...server, [key]: d.value })} />
    </Field>
  );
  const servers = (
    <>
      <div className={c.two}>
        {serverField("imapHost", "IMAP server")}
        {serverField("imapPort", "IMAP port")}
      </div>
      <div className={c.two}>
        {serverField("smtpHost", "SMTP server")}
        {serverField("smtpPort", "SMTP port")}
      </div>
      <Field label="Security">
        <Select value={server.smtpSecurity} onChange={(_, d) => setServer({ ...server, smtpSecurity: d.value })}>
          <option value="ssl">SSL</option>
          <option value="starttls">STARTTLS</option>
        </Select>
      </Field>
    </>
  );

  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        // A click outside must not throw the typing away; a password check can't be stopped halfway.
        if (!d.open && d.type !== "backdropClick" && busy !== "password") onClose();
      }}
    >
      <DialogSurface className={c.surface} onClickCapture={ignoreRepeatClick}>
        <DialogBody>
          <DialogTitle>
            {ready ? (
              "All set"
            ) : picked ? (
              <span className={c.title}>
                <ProviderLogo provider={picked.id} />
                {`Connect ${picked.label}`}
              </span>
            ) : (
              "Connect mailbox"
            )}
          </DialogTitle>
          <DialogContent>
            {ready ? (
              <form
                id="connect-mail"
                className={s.col}
                onSubmit={(e) => {
                  e.preventDefault();
                  void finish();
                }}
              >
                <MailboxReady account={ready} name={name} onName={setName} />
                {error && (
                  <span className={s.error} role="alert">
                    {error}
                  </span>
                )}
              </form>
            ) : !picked ? (
              <div className={c.tiles} ref={tiles}>
                {providers?.map((p) => {
                  const off = !p.password && !options.microsoft;
                  return (
                    <button key={p.id} data-provider={p.id} type="button" className={c.tile} disabled={off}
                      onClick={() => {
                        pick(p);
                        if (p.id === "gmail" ? options.google : p.id === "outlook") void signIn(p);
                      }}
                    >
                      <ProviderLogo provider={p.id} size={32} />
                      <span>{p.label}</span>
                      {off && <span className={c.off}>Not available yet</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <form
                id="connect-mail"
                className={s.col}
                onSubmit={(e) => {
                  e.preventDefault();
                  void connect();
                }}
              >
                {!account && (
                  <Button className={c.left} appearance="subtle" size="small" icon={<ArrowLeft20Regular />} disabled={busy === "password"}
                    onClick={() => {
                      cancelSignIn();
                      setByPassword(false);
                      cameFrom.current = picked.id;
                      setPicked(null);
                    }}
                  >
                    Providers
                  </Button>
                )}
                {busy === "signin" ? (
                  <SignInWaiting
                    brand={gmail ? "Google" : "Microsoft"}
                    link={link}
                    code={code}
                    onCopied={(ok) => (ok ? notify("Copied") : notify("Could not copy", "error"))}
                    onCancel={cancelSignIn}
                  />
                ) : (
                  canSignIn && (
                    <Button
                      size="large"
                      icon={<ProviderLogo provider={gmail ? "gmail" : "microsoft"} size={gmail ? 24 : 20} dimmed={!!busy} />}
                      disabled={!!busy}
                      onClick={() => void signIn(picked)}
                    >
                      {gmail ? "Continue with Gmail" : "Sign in with Microsoft"}
                    </Button>
                  )
                )}
                {gmail && canSignIn && !signInOnly && !byPassword && (
                  <Button
                    className={c.left}
                    appearance="transparent"
                    size="small"
                    onClick={() => {
                      cancelSignIn();
                      setByPassword(true);
                    }}
                  >
                    Use an app password
                  </Button>
                )}
                {signInOnly && !canSignIn && <span className={s.warn}>Not available yet</span>}
                {showPassword && (
                  <>
                    <Field label="Your name" required>
                      <Input autoFocus value={name} maxLength={100} onChange={(_, d) => setName(d.value)} />
                    </Field>
                    <Field label="Email address" required>
                      <Input type="email" value={email} readOnly={!!account} onChange={(_, d) => setEmail(d.value)} />
                    </Field>
                    <Field label={own ? "Password" : "App password"} required>
                      <Input type="password" autoComplete="off" value={password} onChange={(_, d) => setPassword(d.value)} />
                    </Field>
                    <span className={s.muted}>
                      {picked.help}
                      {picked.helpUrl && (
                        <>
                          {" "}
                          <Link href={picked.helpUrl} target="_blank">
                            Open page
                          </Link>
                        </>
                      )}
                    </span>
                    {own && servers}
                    <Button
                      className={c.left}
                      appearance="subtle"
                      size="small"
                      aria-expanded={advanced}
                      icon={advanced ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                      onClick={() => setAdvanced(!advanced)}
                    >
                      Advanced
                    </Button>
                    {advanced && (
                      <>
                        {serverField("username", "Username")}
                        {!own && servers}
                      </>
                    )}
                  </>
                )}
                {error && (
                  <span className={s.error} role="alert">
                    {error}
                  </span>
                )}
              </form>
            )}
          </DialogContent>
          <DialogActions>
            {ready ? (
              <Button appearance="primary" type="submit" form="connect-mail" disabled={!name.trim() || !!busy}>
                Done
              </Button>
            ) : (
              <Button disabled={busy === "password"} onClick={onClose}>
                Close
              </Button>
            )}
            {!ready && picked && showPassword && (
              <Button
                appearance="primary"
                type="submit"
                form="connect-mail"
                icon={busy === "password" ? <Spinner size="tiny" /> : undefined}
                disabled={!filled || !!busy}
              >
                Connect
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
