import { Badge, Button, Checkbox, Field, Input, Link, makeStyles, Select, Spinner, Text, Textarea, tokens } from "@fluentui/react-components";
import { Checkmark20Regular } from "@fluentui/react-icons";
import type { ActionCard, CardEdits, CardField, CardRow } from "@growmos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, useNotify } from "./notify";
import { ignoreRepeatClick } from "./plugins";
import { pingWaiting } from "./waiting";
import { CardBoundary } from "./CardBoundary";
import { cardEdits, type CardEdit } from "./cardEdits";
import { CHANGED_MS, halfTyped, MOVED_MS, openWeb, useLatest, useLock } from "./shared";
import { localDate } from "../time";
import { useCardStyles } from "./cardStyles";
import { cardExtra } from "../plugins";

const useStyles = makeStyles({
  card: { borderLeft: "3px solid #0f6cbd" },
  item: {
    display: "flex",
    gap: "8px",
    alignItems: "flex-start",
    padding: "8px 0",
    borderTop: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  cells: { flex: "1", minWidth: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "6px 10px" },
  cell: { minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  note: { gridColumn: "1 / -1" },
  wide: { width: "100%" },
});

/** A date the field can hold; anything else is shown as the text it is. */

type Items = CardEdit["items"];

const NONE: Record<string, string> = {};
const NO_ITEMS: Items = {};

/** Rows the card could not include, with the reason. */
const leftOutRows = (card: ActionCard) =>
  card.fields.flatMap((f) =>
    f.type === "items" ? f.value.filter((r) => !r.ok).map((r) => `${r.cells.email || r.cells.to || r.key}: ${r.note}`) : [],
  );

/** The action cards matching a filter, kept live. */
export function useActionCards(filter: { chatId?: string; taskId?: string }, onError: (message: string) => void): ActionCard[] {
  const [cards, setCards] = useState<ActionCard[]>([]);
  const latest = useLatest();
  const { chatId, taskId } = filter;
  const load = useCallback(() => {
    if (!chatId && !taskId) return setCards([]);
    const current = latest();
    window.growmos.actions
      .list({ chatId, taskId })
      .then((l) => current() && setCards(l))
      .catch((err: unknown) => onError(errorText(err)));
  }, [chatId, taskId]);
  useEffect(() => {
    setCards([]);
    load();
    const off = window.growmos.actions.onChanged(load);
    // Turning a plugin on or off changes what a card can still do.
    const offPlugins = window.growmos.plugins.onChanged(load);
    return () => {
      off();
      offPlugins();
    };
  }, [load]);
  return cards;
}

type CardProps = Parameters<typeof Card>[0];

export function ActionCardView(props: CardProps) {
  const { card } = props;
  return (
    <CardBoundary version={card.updatedAt} label={`Proposal: ${card.title}`} skip={card.status === "proposed" ? () => window.growmos.actions.reject(card.id) : undefined}>
      <Card {...props} />
    </CardBoundary>
  );
}

/** Something an agent proposes. Nothing happens until the owner approves what the card shows. */
function Card({
  card,
  toasterId,
  agentName,
  slot = "",
  onHandled,
  onDismiss,
}: {
  card: ActionCard;
  toasterId: string;
  agentName?: string;
  /** What is above this card: when that changes, the card moved under the pointer. */
  slot?: string;
  onHandled?: (after: ActionCard) => void;
  onDismiss?: () => void;
}) {
  const s = useCardStyles();
  const c = useStyles();
  const notify = useNotify(toasterId);
  // What was typed stays when the page changes or the drawer closes; a card planned again starts fresh.
  const saved = cardEdits.useOne(card.id);
  const mine = saved?.updatedAt === card.updatedAt ? saved : undefined;
  const texts = mine?.texts ?? NONE;
  const items = mine?.items ?? NO_ITEMS;
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState("");
  const times = useRef<Record<string, HTMLInputElement | null>>({});

  const value = (f: CardField) => texts[f.name] ?? (f.value as string);
  const open = card.status === "proposed";
  // What the tool's plugin adds. With a preview the fields come out with "Edit".
  const { Preview, hidden, Notes, Done } = cardExtra(card.tool);
  const [editing, setEditing] = useState(false);
  const preview = !!Preview && !editing && !Object.keys(texts).length;
  const given = (name: string) => {
    const f = card.fields.find((x) => x.name === name);
    return f ? value(f) : "";
  };
  const moved = useLock(slot, MOVED_MS, true);
  const replanned = useLock(card.updatedAt, CHANGED_MS);
  const locked = moved || replanned;
  const section = useRef<HTMLElement>(null);

  const keep = (change: (e: CardEdit) => Partial<CardEdit>) => {
    const now = cardEdits.get()[card.id];
    const e = now?.updatedAt === card.updatedAt ? now : { updatedAt: card.updatedAt, texts: {}, items: {}, half: [] };
    cardEdits.set(card.id, { ...e, ...change(e) });
  };
  useEffect(() => {
    const e = cardEdits.get()[card.id];
    if (e && (!open || e.updatedAt !== card.updatedAt)) cardEdits.set(card.id, undefined);
  }, [card.id, card.updatedAt, open]);
  // A half-typed date reads as empty, which would mean "now" when the card comes back: forget it instead.
  useEffect(
    () => () => {
      const e = cardEdits.get()[card.id];
      if (!e?.half.length) return;
      const texts = Object.fromEntries(Object.entries(e.texts).filter(([name]) => !e.half.includes(name)));
      cardEdits.set(card.id, { ...e, texts, half: [] });
    },
    [card.id],
  );
  const rowState = (field: string, r: CardRow) => items[`${field}/${r.key}`] ?? { include: r.include, cells: r.cells };
  // Ids and the engine's own notes are not for reading; nor is an empty line.
  const fields = card.fields.filter((f) => !(f.readonly && (f.name.endsWith("_id") || hidden?.includes(f.name) || f.value === "")));
  const lists = card.fields.filter((f) => f.type === "items");
  const ticked = lists.reduce((n, f) => n + (f.type === "items" ? f.value.filter((r) => rowState(f.name, r).include).length : 0), 0);
  const ticksChanged = lists.some((f) => f.type === "items" && f.value.some((r) => rowState(f.name, r).include !== r.include));
  const edited =
    ticksChanged ||
    card.fields.some((f) =>
      f.type === "items"
        ? f.value.some((r) => Object.entries(rowState(f.name, r).cells).some(([k, v]) => r.cells[k] !== v))
        : value(f) !== f.value,
    );

  async function act(kind: "approve" | "reject") {
    if (busy) return;
    if (kind === "approve" && Object.values(times.current).some(halfTyped)) return setError("Finish the time, or clear it.");
    setError("");
    setBusy(kind);
    // The buttons go away: keep the keyboard on the card.
    const stay = () =>
      setTimeout(() => {
        const at = document.activeElement;
        if (!at || at === document.body) section.current?.focus();
      }, 0);
    try {
      if (kind === "reject") {
        await window.growmos.actions.reject(card.id);
        cardEdits.set(card.id, undefined);
        notify("Rejected");
        stay();
      } else {
        // Only what the owner changed: everything else stays exactly as shown.
        const edits: CardEdits = {};
        for (const f of card.fields) {
          if (f.readonly) continue;
          if (f.type === "items") edits[f.name] = f.value.map((r) => ({ key: r.key, ...rowState(f.name, r) }));
          else if (value(f) !== f.value) edits[f.name] = value(f);
        }
        const after = await window.growmos.actions.approve(card.id, edits);
        cardEdits.set(card.id, undefined);
        const good = after.status === "done" && !after.partly;
        notify(after.result || (after.status === "done" ? "Done" : "Failed"), good ? "success" : "warning");
        onHandled?.(after);
        stay();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
      pingWaiting();
    }
  }

  const skipped = open ? [] : leftOutRows(card);
  const chip = card.partly ? (
      <Badge appearance="tint" color="warning" shape="rounded">
        Partly done
      </Badge>
    ) : card.status === "done" ? (
      <Badge appearance="tint" color="success" shape="rounded">
        Done
      </Badge>
    ) : card.status === "failed" ? (
      <Badge appearance="tint" color="danger" shape="rounded">
        Failed
      </Badge>
    ) : card.status === "rejected" ? (
      <Badge appearance="tint" color="subtle" shape="rounded">
        Rejected
      </Badge>
    ) : (
      <Badge appearance="tint" color="warning" shape="rounded">
        Needs approval
      </Badge>
    );

  return (
    <section ref={section} tabIndex={-1} className={`${s.card} ${c.card}`} aria-label={`Proposal: ${card.title}`} onClickCapture={ignoreRepeatClick}>
      <div className={s.row}>
        <Text weight="semibold">{card.title}</Text>
        {agentName && <span className={s.muted}>{agentName}</span>}
        <span className={s.grow} />
        {chip}
      </div>
      {!open && card.result && (
        <span className={card.status === "failed" ? s.error : card.partly ? s.warn : s.muted}>{card.result}</span>
      )}
      {Done && card.status === "done" && <Done card={card} />}
      {card.status === "done" &&
        skipped.map((line) => (
          <span key={line} className={s.warn}>
            {line}
          </span>
        ))}
      {!open && onDismiss && (
        <div className={s.row}>
          <Button disabled={locked} onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      )}
      {open && (
        <>
          {preview && Preview ? <Preview card={card} given={given} /> : <span>{card.summary}</span>}
          {!preview && fields.map((f) => {
            if (f.type === "items") {
              return (
                <div key={f.name} role="group" aria-label={f.label}>
                  {f.value.map((r) => {
                    const st = rowState(f.name, r);
                    const set = (next: Partial<typeof st>) => keep((e) => ({ items: { ...e.items, [`${f.name}/${r.key}`]: { ...st, ...next } } }));
                    const who = r.cells.email || r.cells.to || r.key;
                    return (
                      <div key={r.key} className={c.item} role="group" aria-label={who}>
                        <Checkbox
                          aria-label={`Include ${who}`}
                          checked={st.include}
                          disabled={!r.ok || !!busy}
                          onChange={(_, d) => set({ include: d.checked === true })}
                        />
                        <div className={c.cells}>
                          {f.columns.map((col) =>
                            col.editable && r.ok ? (
                              <label key={col.key} className={c.cell}>
                                <span className={s.label}>{col.label}</span>
                                <Input
                                  size="small"
                                  value={st.cells[col.key] ?? ""}
                                  onChange={(_, d) => set({ cells: { ...st.cells, [col.key]: d.value } })}
                                />
                              </label>
                            ) : (
                              <span key={col.key} className={c.cell}>
                                <span className={s.label}>{col.label}</span>
                                {col.key !== "proof" || !r.cells.proof ? (
                                  <span>{r.cells[col.key]}</span>
                                ) : // The page proves the address that was found there, not one typed over it.
                                st.cells.email === r.cells.email ? (
                                  <Link as="button" type="button" title={r.cells.proof} onClick={() => openWeb(r.cells.proof)}>
                                    Seen here
                                  </Link>
                                ) : (
                                  <span className={s.muted}>Not for this address</span>
                                )}
                              </span>
                            ),
                          )}
                          {r.note && <span className={`${s.warn} ${c.note}`}>{r.note}</span>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            }
            if (f.readonly) {
              return (
                <div key={f.name} className={s.row}>
                  <span className={s.label}>{f.label}</span>
                  <span>{f.value}</span>
                </div>
              );
            }
            const set = (v: string) =>
              keep((e) => ({
                texts: { ...e.texts, [f.name]: v },
                half: [...e.half.filter((n) => n !== f.name), ...(halfTyped(times.current[f.name] ?? null) ? [f.name] : [])],
              }));
            return (
              <Field
                key={f.name}
                label={f.label}
                hint={f.help}
                // What was written is shown as it is, as the thing to put right.
                validationMessage={f.type === "datetime" && value(f) && !localDate(value(f)) ? "Not a date" : undefined}
              >
                {f.type === "textarea" ? (
                  <Textarea className={c.wide} textarea={{ rows: 7 }} resize="vertical" maxLength={20000} value={value(f)} onChange={(_, d) => set(d.value)} />
                ) : f.type === "select" ? (
                  <Select value={value(f)} onChange={(_, d) => set(d.value)}>
                    {f.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                ) : f.type === "datetime" && (!f.value || localDate(f.value)) ? (
                  <Input
                    type="datetime-local"
                    input={{ ref: (el: HTMLInputElement | null) => void (times.current[f.name] = el) }}
                    value={value(f)}
                    onChange={(_, d) => set(d.value)}
                  />
                ) : (
                  <Input value={value(f)} onChange={(_, d) => set(d.value)} />
                )}
              </Field>
            );
          })}
          {Notes && <Notes card={card} />}
          {card.warnings.map((w) => (
            <span key={w} className={s.warn}>
              {w}
            </span>
          ))}
          {(error || card.blocked) && (
            <span className={s.error} role="alert">
              {error || card.blocked}
            </span>
          )}
          <div className={s.row}>
            <Button
              appearance="primary"
              icon={busy === "approve" ? <Spinner size="tiny" /> : <Checkmark20Regular />}
              // A card with a preview is checked again on approval; its reason says to approve once more.
              disabled={locked || !!busy || (!Preview && !!card.blocked && !edited) || (lists.length > 0 && ticked === 0)}
              onClick={() => void act("approve")}
            >
              {ticksChanged ? `Approve ${ticked}` : card.approveLabel}
            </Button>
            {Preview && (
              <Button
                disabled={!!busy}
                onClick={() => {
                  if (preview) return setEditing(true);
                  // Discard throws the typing away, a half-typed time included.
                  cardEdits.set(card.id, undefined);
                  setEditing(false);
                  setError("");
                }}
              >
                {preview ? "Edit" : "Discard"}
              </Button>
            )}
            <Button disabled={locked || !!busy} onClick={() => void act("reject")}>
              {Preview ? "Skip" : "Reject"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
