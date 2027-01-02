import { Server24Regular } from "@fluentui/react-icons";
import type { MailProviderId } from "@growmos/shared";
import gmail from "./logos/gmail.svg";
import microsoft from "./logos/microsoft.svg";
import outlook from "./logos/outlook.svg";
import yahoo from "./logos/yahoo.svg";
import zoho from "./logos/zoho.svg";

const LOGO = { gmail, outlook, yahoo, zoho, microsoft };

/** The provider's own logo in its own colours. Decorative: the name always stands next to it. */
export function ProviderLogo({ provider, size = 24, dimmed }: { provider: MailProviderId | "microsoft"; size?: number; dimmed?: boolean }) {
  const style = { width: size, height: size, flexShrink: 0, opacity: dimmed ? 0.4 : undefined };
  // The owner's own server has no brand.
  if (provider === "imap") return <Server24Regular aria-hidden style={{ ...style, color: "#0f6cbd" }} />;
  return <img src={LOGO[provider]} alt="" draggable={false} style={{ ...style, objectFit: "contain" }} />;
}
