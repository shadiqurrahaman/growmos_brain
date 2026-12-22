import { Button, MessageBar, MessageBarActions, MessageBarBody, MessageBarTitle } from "@fluentui/react-components";
import { ArrowClockwise20Regular } from "@fluentui/react-icons";
import { Component, type ReactNode } from "react";

/** Compact error card: no stack trace, one button to try again. */
export function ErrorFallback({ onReload }: { onReload: () => void }) {
  return (
    <MessageBar intent="error" layout="multiline" role="alert">
      <MessageBarBody>
        <MessageBarTitle>Something went wrong</MessageBarTitle>
      </MessageBarBody>
      <MessageBarActions>
        <Button size="small" icon={<ArrowClockwise20Regular />} onClick={onReload}>
          Reload
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
}

type Props = {
  children: ReactNode;
  /** What to show instead of the card (e.g. nothing for a dialog that sits outside the page). */
  fallback?: ReactNode;
};
type State = { failed: boolean; attempt: number };

/** Keeps one broken screen from blanking the whole window. Reload re-mounts the children. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Screen error:", error);
  }

  render() {
    if (this.state.failed) {
      return this.props.fallback !== undefined ? (
        this.props.fallback
      ) : (
        <ErrorFallback onReload={() => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }))} />
      );
    }
    return <div key={this.state.attempt} style={{ display: "contents" }}>{this.props.children}</div>;
  }
}
