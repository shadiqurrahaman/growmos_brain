import type { ActionCard } from "@growmos/shared";
import type { ComponentType, ReactElement } from "react";

/** One tab of a plugin's page, or one section of its Settings. */
export type PluginView = {
  id: string;
  label: string;
  component: ComponentType<{ toasterId: string }>;
  /** The owner chose it (tab or menu): show its start, not what was looked at last. */
  reset?: () => void;
};

export type ApprovalsProps = {
  toasterId: string;
  /** What is above the plugin's sections; part of what is above each of its cards. */
  above: string;
  /**
   * Call in a layout effect: `empty` = nothing listed, `above` = changes whenever something listed here (or above)
   * does, so that the cards below know they moved. Nothing of Approvals is shown before every plugin has reported.
   */
  onState: (state: { empty: boolean; above: string }) => void;
};

/** What a plugin adds to the Setup window; `save` stores the ticks, closes it and then runs `then`. */
export type SetupActionProps = { disabled: boolean; className: string; save: (then: () => void) => void };

/** What one tool's action card adds to the general card. */
export type CardExtra = {
  /**
   * Shown instead of the fields until "Edit" or typing. Such a card is checked again on approval: a blocked one can
   * still be approved, and "Reject" reads "Skip". `given` is a field's value, typed changes included.
   */
  Preview?: ComponentType<{ card: ActionCard; given: (name: string) => string }>;
  /** Names of read-only fields that are only for the engine. */
  hidden?: string[];
  /** Under the fields of a card that waits. */
  Notes?: ComponentType<{ card: ActionCard }>;
  /** On a card that is done. */
  Done?: ComponentType<{ card: ActionCard }>;
};

/** Everything a plugin puts on screen. All optional: without any, its page is Chat, Knowledge and Settings. */
export type PluginScreens = {
  icon?: ReactElement;
  /** Shown before Chat; the first one is what opens. */
  tabs?: PluginView[];
  /** Before "Agent" and "History" in the plugin's Settings. */
  settings?: PluginView[];
  /** A tile on Home while the plugin is on; renders nothing when there is nothing to say. */
  HomeTile?: ComponentType;
  /** Its sections of the Approvals page, above Proposals. */
  Approvals?: ComponentType<ApprovalsProps>;
  /** Windows that can be opened from anywhere; mounted once. */
  Dialogs?: ComponentType<{ toasterId: string }>;
  SetupAction?: ComponentType<SetupActionProps>;
  /** By tool name. */
  cards?: Record<string, CardExtra>;
};
