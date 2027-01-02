import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  SearchBox,
  mergeClasses,
  Switch,
  Text,
  tokens,
} from "@fluentui/react-components";
import { Add20Regular, MoreHorizontal20Regular, Star16Filled } from "@fluentui/react-icons";
import type { DoNotContact, DoNotContactReason, MailAccount, OutreachSettings } from "@growmos/shared";
import { useCallback, useEffect, useState } from "react";
import { timeAgo } from "../../time";
import { errorText, useNotify } from "../../components/notify";
import { ignoreRepeatClick } from "../../components/plugins";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { openConnect } from "./connect";
import { MeetingSettings } from "./MeetingSettings";
import { ProviderLogo } from "./ProviderLogo";
import { useOutreachLoad } from "./ui";
import { useCardStyles } from "../../components/cardStyles";

const useStyles = makeStyles({
  account: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexWrap: "wrap",
    padding: "8px 0",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  who: { flex: "1 1 220px", minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  days: { width: "110px" },
  list: { maxHeight: "220px", overflowY: "auto" },
  /** A part on its own needs no line above it. */
  alone: { borderTopStyle: "none" },
});

const REASON: Record<DoNotContactReason, string> = {
  not_interested: "Not interested",
  asked_to_stop: "Asked to stop",
  stopped: "You stopped",
  owner: "Added by you",
};
const PROVIDER = { gmail: "Gmail", outlook: "Outlook", yahoo: "Yahoo", zoho: "Zoho", imap: "Own server" } as const;

export type EmailPart = "mailboxes" | "followups" | "meetings" | "blocked";

/** The plugin's Settings, one part at a time: mailboxes, follow-ups, meetings, the do-not-contact list. */
export function EmailSettings({ toasterId, part }: { toasterId: string; part: EmailPart }) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [blocked, setBlocked] = useState<DoNotContact[]>([]);
  const [settings, setSettings] = useState<OutreachSettings | null>(null);
  const [days, setDays] = useState({ first: "", second: "" });
  const [query, setQuery] = useState("");
  const [address, setAddress] = useState("");
  const [testing, setTesting] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ account: MailAccount; what: "name" | "limit"; value: string } | null>(null);
  const [removing, setRemoving] = useState<MailAccount | null>(null);
  const [unblocking, setUnblocking] = useState<string | null>(null);

  const fail = useCallback((err: unknown) => notify(errorText(err), "error"), [notify]);
  const load = useCallback(() => {
    window.growmos.mail.accounts().then(setAccounts).catch(fail);
    window.growmos.outreach.doNotContact().then(setBlocked).catch(fail);
  }, [fail]);
  useOutreachLoad(load);

  const show = (x: OutreachSettings) => {
    setSettings(x);
    setDays({ first: String(x.firstWaitDays), second: String(x.secondWaitDays) });
  };
  useEffect(() => void window.growmos.outreach.settings().then(show).catch(fail), []);

  const save = (patch: Partial<OutreachSettings>) =>
    window.growmos.outreach
      .setSettings(patch)
      .then((x) => {
        show(x);
        notify("Saved");
      })
      .catch((err: unknown) => {
        fail(err);
        if (settings) show(settings);
      });

  const saveDays = (key: "first" | "second") => {
    if (!settings) return;
    const field = key === "first" ? "firstWaitDays" : "secondWaitDays";
    const value = Number(days[key]);
    if (value !== settings[field]) void save({ [field]: value });
  };

  async function test(a: MailAccount) {
    setTesting(a.id);
    try {
      const after = await window.growmos.mail.test(a.id);
      notify(after.status === "ok" && !after.error ? "Mailbox works" : (after.error ?? "The mailbox couldn't be reached."), after.status === "ok" && !after.error ? "success" : "error");
      load();
    } catch (err) {
      fail(err);
    } finally {
      setTesting(null);
    }
  }

  async function saveEditing() {
    if (!editing) return;
    try {
      const list =
        editing.what === "name"
          ? await window.growmos.mail.setSenderName(editing.account.id, editing.value)
          : await window.growmos.mail.setDailyLimit(editing.account.id, editing.value.trim() ? Number(editing.value) : Number.NaN);
      setAccounts(list);
      setEditing(null);
      notify("Saved");
    } catch (err) {
      fail(err);
    }
  }

  const block = () => {
    if (!address.trim()) return;
    window.growmos.outreach
      .block(address.trim())
      .then(() => {
        setAddress("");
        notify("Added");
        load();
      })
      .catch(fail);
  };

  const shown = blocked.filter((b) => b.email.includes(query.trim().toLowerCase()));

  return (
    <section className={s.card} aria-label="Email" onClickCapture={ignoreRepeatClick}>
      {part === "mailboxes" && (
        <div className={s.row}>
          <Text weight="semibold">Mailboxes</Text>
          <span className={s.grow} />
          <Button size="small" icon={<Add20Regular />} onClick={() => openConnect()}>
            Connect mailbox
          </Button>
        </div>
      )}

      {part === "mailboxes" && accounts.length === 0 && <span className={s.muted}>No mailbox connected</span>}
      {part === "mailboxes" && accounts.map((a) => (
        <div key={a.id} className={c.account} role="group" aria-label={a.email}>
          <ProviderLogo provider={a.provider} />
          <div className={c.who}>
            <span>
              {a.isDefault && <Star16Filled aria-label="Default" role="img" color="#0f6cbd" />} <strong>{a.email}</strong>
            </span>
            <span className={s.muted}>
              {[
                PROVIDER[a.provider],
                a.senderName,
                // A limit of 0 means nothing goes out from it.
                a.dailyLimit ? `${a.sentToday} of ${a.dailyLimit} today` : "Sending off",
                a.checkedAt ? `Read ${timeAgo(a.checkedAt)}` : "Not read yet",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {a.error && <span className={s.error}>{a.error}</span>}
          </div>
          <Badge appearance="tint" color={a.status === "ok" ? "success" : "danger"} shape="rounded">
            {a.status === "ok" ? "Connected" : "Needs reconnect"}
          </Badge>
          {a.status !== "ok" && (
            <Button size="small" appearance="primary" onClick={() => openConnect(a)}>
              Reconnect
            </Button>
          )}
          <Button size="small" disabled={testing === a.id} onClick={() => void test(a)}>
            {testing === a.id ? "Testing..." : "Test"}
          </Button>
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label={`More: ${a.email}`} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem onClick={() => setEditing({ account: a, what: "name", value: a.senderName })}>Name</MenuItem>
                <MenuItem onClick={() => setEditing({ account: a, what: "limit", value: String(a.dailyLimit) })}>Daily limit</MenuItem>
                {!a.isDefault && <MenuItem onClick={() => window.growmos.mail.setDefault(a.id).then(setAccounts).catch(fail)}>Make default</MenuItem>}
                {a.status === "ok" && <MenuItem onClick={() => openConnect(a)}>Reconnect</MenuItem>}
                <MenuItem onClick={() => setRemoving(a)}>Remove</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
      ))}

      {part === "followups" && settings && (
        <div className={mergeClasses(c.account, c.alone)} role="group" aria-label="Follow-ups">
          <Switch label="Follow-ups" checked={settings.followups} onChange={(_, d) => void save({ followups: d.checked })} />
          <span className={s.grow} />
          {(["first", "second"] as const).map((k) => (
            <Field key={k} label={k === "first" ? "First (days)" : "Second (days)"}>
              <Input
                className={c.days}
                type="number"
                min={1}
                max={60}
                disabled={!settings.followups}
                value={days[k]}
                onChange={(_, d) => setDays({ ...days, [k]: d.value })}
                onBlur={() => saveDays(k)}
                onKeyDown={(e) => e.key === "Enter" && saveDays(k)}
              />
            </Field>
          ))}
        </div>
      )}

      {part === "meetings" && <MeetingSettings accounts={accounts} toasterId={toasterId} />}

      {part === "blocked" && (
      <div className={mergeClasses(s.col, c.account, c.alone)} style={{ alignItems: "stretch", flexDirection: "column" }} role="group" aria-label="Do not contact">
        <div className={s.row}>
          <Text weight="semibold">Do not contact</Text>
          <span className={s.grow} />
          {blocked.length > 0 && <SearchBox aria-label="Search do not contact" placeholder="Search" value={query} onChange={(_, d) => setQuery(d.value)} />}
        </div>
        <form
          className={s.row}
          onSubmit={(e) => {
            e.preventDefault();
            block();
          }}
        >
          <Input className={s.grow} type="text" aria-label="Email to block" placeholder="name@company.com" value={address} onChange={(_, d) => setAddress(d.value)} />
          <Button type="submit" disabled={!address.trim()}>
            Add
          </Button>
        </form>
        <div className={c.list}>
          {shown.map((b) => (
            <div key={b.email} className={s.row} style={{ padding: "4px 0" }}>
              <span style={{ overflowWrap: "anywhere" }}>{b.email}</span>
              {b.reasons.map((r) => (
                <Badge key={r} appearance="tint" color="informative" shape="rounded">
                  {REASON[r]}
                </Badge>
              ))}
              <span className={s.grow} />
              <Button size="small" appearance="subtle" aria-label={`Remove ${b.email}`} onClick={() => setUnblocking(b.email)}>
                Remove
              </Button>
            </div>
          ))}
        </div>
      </div>
      )}

      {editing && (
        <Dialog open onOpenChange={(_, d) => !d.open && setEditing(null)}>
          <DialogSurface style={{ maxWidth: "400px" }}>
            <DialogBody>
              <DialogTitle>{editing.what === "name" ? "Sender name" : "Daily limit"}</DialogTitle>
              <DialogContent>
                <form
                  id="account-edit"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void saveEditing();
                  }}
                >
                  <Field label={editing.account.email}>
                    <Input
                      type={editing.what === "limit" ? "number" : "text"}
                      maxLength={100}
                      value={editing.value}
                      onChange={(_, d) => setEditing({ ...editing, value: d.value })}
                    />
                  </Field>
                </form>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setEditing(null)}>Cancel</Button>
                <Button appearance="primary" type="submit" form="account-edit" disabled={!editing.value.trim()}>
                  Save
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.email}?`}
          text="Leads are kept. Approved emails wait for you again."
          action="Remove"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const a = removing;
            setRemoving(null);
            window.growmos.mail
              .remove(a.id)
              .then((list) => {
                setAccounts(list);
                notify("Removed");
              })
              .catch(fail);
          }}
        />
      )}
      {unblocking && (
        <ConfirmDialog
          title="Allow emails again?"
          text={unblocking}
          action="Allow"
          onCancel={() => setUnblocking(null)}
          onConfirm={() => {
            const email = unblocking;
            setUnblocking(null);
            window.growmos.outreach
              .unblock(email)
              .then(() => {
                notify("Removed");
                load();
              })
              .catch(fail);
          }}
        />
      )}
    </section>
  );
}
