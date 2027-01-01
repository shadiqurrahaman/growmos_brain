import type { PluginBase, PluginModule, PluginRuntime } from "../types";
import { FakeCalendars } from "./calendar/fake";
import { realCalendarFactory } from "./calendar";
import { FakeMailbox, fakeSignIns } from "./fakeMail";
import { registerOutreachIpc } from "./ipc";
import { GoogleSignIn, MicrosoftSignIn } from "./mail";
import { realMailFactory } from "./mailFactory";
import { outreach as manifest } from "./manifest";
import { OutreachService } from "./service";
import { outreachTools } from "./tools";

function create(base: PluginBase): PluginRuntime {
  // Real mailboxes; test runs use a mailbox in memory. Without client ids from the build, only app passwords work.
  const fake = base.testRun;
  const env = import.meta.env;
  const google = new GoogleSignIn({
    client: () =>
      env.MAIN_VITE_GOOGLE_CLIENT_ID
        ? { clientId: env.MAIN_VITE_GOOGLE_CLIENT_ID, clientSecret: env.MAIN_VITE_GOOGLE_CLIENT_SECRET ?? "" }
        : null,
    fetch: base.fetch,
    openBrowser: base.openBrowser,
  });
  const microsoft = new MicrosoftSignIn({
    client: () => (env.MAIN_VITE_MICROSOFT_CLIENT_ID ? { clientId: env.MAIN_VITE_MICROSOFT_CLIENT_ID } : null),
    fetch: base.fetch,
  });
  const service = new OutreachService({
    db: base.db,
    agents: base.agents,
    store: base.store,
    ai: base.ai,
    secrets: base.secrets,
    filesFolder: base.filesFolder,
    mail: fake ? new FakeMailbox(process.env.GROWMOS_FAKE_MAIL_FILE).factory : realMailFactory({ fetch: base.fetch, google, microsoft }),
    // Test runs sign in without a browser only when asked to.
    signIns: fake ? (process.env.GROWMOS_FAKE_SIGN_IN === "1" ? fakeSignIns() : {}) : { google, microsoft },
    calendar: fake
      ? new FakeCalendars(process.env.GROWMOS_FAKE_CALENDAR_FILE).factory
      : realCalendarFactory({ fetch: base.fetch, google, microsoft }),
    // The lead finder reads company websites.
    finder: base.web,
  });
  // Emails are written with the owner summary and the plugin's setup answers, like every agent answer.
  service.writer.ownerContext = base.ownerContext;
  service.writer.pluginSetup = base.setup;

  return {
    tools: outreachTools(service),
    waiting: () => service.waiting(),
    teamRecord: () => {
      const numbers = service.teamRecord();
      return numbers ? `Email outreach now:\n${numbers}` : "";
    },
    onAiChanged: () => service.writer.resume(),
    // Outreach screens show action cards too.
    onActionsChanged: () => service.changed(),
    registerIpc: (ipc) => registerOutreachIpc(ipc, service, base),
    start: () => service.start(), // reads replies, writes drafts, sends approved emails; ones cut off by a quit become "unknown"
    busy: () => service.sender.isBusy(),
    stop: () => service.stop(),
  };
}

export const outreachPlugin: PluginModule = { manifest, create };
