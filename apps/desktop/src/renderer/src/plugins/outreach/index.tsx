import { Mail24Regular } from "@fluentui/react-icons";
import { openGeneralSettings } from "../../components/plugins";
import type { PluginScreens, PluginView } from "../types";
import { OutreachApprovals } from "./Approvals";
import { cards } from "./cards";
import { DashboardPage } from "./DashboardPage";
import { OutreachDialogs } from "./Dialogs";
import { EmailSettings, type EmailPart } from "./EmailSettings";
import { showFinder } from "./finderNav";
import { NextMeeting } from "./HomeTile";
import { LeadsPage } from "./LeadsPage";
import { ConnectFromSetup } from "./SetupAction";
import { TemplatesPage } from "./TemplatesPage";

const Leads = ({ toasterId }: { toasterId: string }) => <LeadsPage toasterId={toasterId} openSettings={openGeneralSettings} />;

const section = (id: EmailPart, label: string): PluginView => ({
  id,
  label,
  component: ({ toasterId }) => <EmailSettings toasterId={toasterId} part={id} />,
});

export const outreach: PluginScreens = {
  icon: <Mail24Regular />,
  // Choosing Leads means the leads, not the search results looked at last.
  tabs: [
    { id: "dashboard", label: "Dashboard", component: DashboardPage },
    { id: "leads", label: "Leads", component: Leads, reset: () => showFinder(null) },
    { id: "templates", label: "Templates", component: TemplatesPage },
  ],
  settings: [section("mailboxes", "Mailboxes"), section("followups", "Follow-ups"), section("meetings", "Meetings"), section("blocked", "Do not contact")],
  HomeTile: NextMeeting,
  Approvals: OutreachApprovals,
  Dialogs: OutreachDialogs,
  SetupAction: ConnectFromSetup,
  cards,
};
