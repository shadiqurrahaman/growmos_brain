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
import { ArrowLeft20Regular, ChevronDown16Regular, ChevronRight16Regular, Mail24Regular } from "@fluentui/react-icons";
import type { MailAccount, MailProviderInfo, MailSignInCode, MailSignInOptions } from "@growmos/shared";
import { useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { useCardStyles } from "../../components/cardStyles";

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
  two: { display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)", gap: "10px", "& .fui-Input": { minWidth: 0 } },
  left: { alignSelf: "flex-start" },
  big: { flexGrow: 1 },
  code: { fontSize: "28px", fontWeight: 600, letterSpacing: "3px", userSelect: "text" },
});

const empty = { username: "", imapHost: "", imapPort: "993", smtpHost: "", smtpPort: "465", smtpSecurity: "ssl" };

const differs = (s: typeof empty, p: MailProviderInfo) =>
  s.imapHost !== p.imapHost ||
  Number(s.imapPort) !== p.imapPort ||
  s.smtpHost !== p.smtpHost ||
  Number(s.smtpPort) !== p.smtpPort ||
  s.smtpSecurity !== p.smtpSecurity;

/** Pick the provider, then name and password (or sign in). Also used to connect a mailbox again. */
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
  // Gmail leads with "Continue with Gmail"; the app password is asked for when wanted.
  const [byPassword, setByPassword] = useState(account?.auth === "password");
  const [busy, setBusy] = useState<"password" | "signin" | null>(null);
  const [code, setCode] = useState<MailSignInCode | null>(null);
  const [error, setError] = useState("");
  const signing = useRef(false);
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
    const off = window.growmos.mail.onSignInCode(setCode);
    return () => {
      off();
      if (signing.current) void window.growmos.mail.cancelSignIn().catch(() => {});
    };
  }, []);

  const signInOnly = picked?.id === "outlook" || !!calendar;
  const canSignIn = picked?.id === "gmail" ? options.google : picked?.id === "outlook" && options.microsoft;
  const own = picked?.id === "imap";
  const gmail = picked?.id === "gmail";
  const showPassword = !signInOnly && (!gmail || !canSignIn || byPassword);
  const ready = !!name.trim() && !!email.trim() && !!password && (!own || (!!server.imapHost.trim() && !!server.smtpHost.trim()));

  const done = () => {
    notify("Mailbox connected");
    onClose();
  };

  async function connect() {
    if (!picked || busy || !ready || !showPassword) return;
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

  async function signIn() {
    if (!picked || busy || !name.trim()) return;
    setBusy("signin");
    setError("");
    setCode(null);
    signing.current = true;
    try {
      await window.growmos.mail.signIn({
        provider: picked.id as "gmail" | "outlook",
        senderName: name.trim(),
        // Signing in again stays on the same mailbox and keeps its calendar. A password mailbox can't be "signed in
        // again": signing in with the same address takes it over.
        accountId: account && account.auth !== "password" ? account.id : undefined,
        calendar: calendar || account?.calendar || undefined,
      });
      signing.current = false;
      done();
    } catch (err) {
      // Closed or cancelled on purpose: nothing to report.
      if (signing.current) setError(errorText(err));
      signing.current = false;
      setBusy(null);
      setCode(null);
    }
  }

  const cancelSignIn = () => {
    signing.current = false;
    void window.growmos.mail.cancelSignIn().catch((err: unknown) => notify(errorText(err), "error"));
  };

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
          <DialogTitle>{picked ? `Connect ${picked.label}` : "Connect mailbox"}</DialogTitle>
          <DialogContent>
            {!picked ? (
              <div className={c.tiles} ref={tiles}>
                {providers?.map((p) => {
                  const off = !p.password && !options.microsoft;
                  return (
                    <button key={p.id} data-provider={p.id} type="button" className={c.tile} disabled={off} onClick={() => pick(p)}>
                      <Mail24Regular />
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
                  if (signInOnly) void signIn();
                  else void connect();
                }}
              >
                {!account && (
                  <Button className={c.left} appearance="subtle" size="small" icon={<ArrowLeft20Regular />} disabled={!!busy}
                    onClick={() => {
                      cameFrom.current = picked.id;
                      setPicked(null);
                    }}
                  >
                    Providers
                  </Button>
                )}
                <Field label="Your name" required>
                  <Input autoFocus value={name} maxLength={100} onChange={(_, d) => setName(d.value)} />
                </Field>
                {gmail ? (
                  <div className={s.row}>
                    <Button
                      className={c.big}
                      appearance="primary"
                      size="large"
                      icon={<Mail24Regular />}
                      disabled={!canSignIn || !name.trim() || !!busy}
                      onClick={() => void signIn()}
                    >
                      Continue with Gmail
                    </Button>
                    {!canSignIn && <span className={s.warn}>Not available yet</span>}
                  </div>
                ) : (
                  canSignIn && (
                    <Button appearance="primary" disabled={!name.trim() || !!busy} onClick={() => void signIn()}>
                      Sign in with Microsoft
                    </Button>
                  )
                )}
                {gmail && canSignIn && !signInOnly && !byPassword && (
                  <Button className={c.left} appearance="transparent" size="small" disabled={!!busy} onClick={() => setByPassword(true)}>
                    Use an app password
                  </Button>
                )}
                {busy === "signin" && (
                  <div className={s.col} role="status">
                    {code ? (
                      <>
                        <span className={c.code}>{code.userCode}</span>
                        <div className={s.row}>
                          <Button
                            onClick={() =>
                              void navigator.clipboard.writeText(code.userCode).then(
                                () => notify("Copied"),
                                () => notify("Could not copy", "error"),
                              )
                            }
                          >
                            Copy
                          </Button>
                          <Button onClick={() => window.open(code.verificationUri, "_blank")}>Open page</Button>
                        </div>
                      </>
                    ) : null}
                    <div className={s.row}>
                      <Spinner size="tiny" />
                      <span>Waiting for sign-in</span>
                      <Button size="small" onClick={cancelSignIn}>
                        Cancel sign-in
                      </Button>
                    </div>
                  </div>
                )}
                {calendar && !gmail && !canSignIn && <span className={s.warn}>Not available yet</span>}
                {showPassword && (
                  <>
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
            <Button disabled={busy === "password"} onClick={onClose}>
              Close
            </Button>
            {picked && showPassword && (
              <Button
                appearance="primary"
                type="submit"
                form="connect-mail"
                icon={busy === "password" ? <Spinner size="tiny" /> : undefined}
                disabled={!ready || !!busy}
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
