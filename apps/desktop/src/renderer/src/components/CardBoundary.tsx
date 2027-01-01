import { Button } from "@fluentui/react-components";
import { Component, useState, type ReactNode } from "react";
import { errorText } from "./notify";
import { useCardStyles } from "./cardStyles";

function Broken({ label, skip }: { label: string; skip?: () => Promise<unknown> }) {
  const s = useCardStyles();
  const [error, setError] = useState("");
  return (
    <section className={s.card} aria-label={label}>
      <div className={s.row}>
        <span className={s.error}>Can't show this card</span>
        <span className={s.grow} />
        {skip && <Button onClick={() => void skip().catch((err: unknown) => setError(errorText(err)))}>Skip</Button>}
      </div>
      {error && <span className={s.error}>{error}</span>}
    </section>
  );
}

type Props = {
  label: string;
  /** Changes with the card: a broken one is then tried again. A working one is left as it is. */
  version: string;
  skip?: () => Promise<unknown>;
  children: ReactNode;
};

/** One card that can't be drawn must not take the others with it, and can still be got rid of. */
export class CardBoundary extends Component<Props, { failed: string | null }> {
  state = { failed: null as string | null };

  static getDerivedStateFromError() {
    return { failed: "" };
  }

  static getDerivedStateFromProps(props: Props, state: { failed: string | null }) {
    if (state.failed === "") return { failed: props.version };
    return state.failed !== null && state.failed !== props.version ? { failed: null } : null;
  }

  componentDidCatch(error: unknown) {
    console.error("Card error:", error);
  }

  render() {
    return this.state.failed !== null ? <Broken label={this.props.label} skip={this.props.skip} /> : this.props.children;
  }
}
