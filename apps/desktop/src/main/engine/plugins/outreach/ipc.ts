import type { PluginBase, PluginIpc } from "../types";
import { attachPicked } from "./attach";
import { mailProviderInfos } from "./mailFactory";
import type { OutreachService } from "./service";

/** The screens' calls into outreach. Each answers like the base's handlers. */
export function registerOutreachIpc(ipc: PluginIpc, outreach: OutreachService, base: PluginBase) {
  const { handle } = ipc;

  /** Asks the owner for a lead file; null when cancelled. */
  const pickLeadFile = async () => {
    // Test runs can't click a Windows file dialog.
    if (base.testRun && process.env.GROWMOS_FAKE_IMPORT_FILE) return process.env.GROWMOS_FAKE_IMPORT_FILE;
    const picked = await base.pickFiles({
      title: "Import leads",
      properties: ["openFile"],
      filters: [{ name: "Excel or CSV", extensions: ["xlsx", "csv"] }],
    });
    return picked[0] ?? null;
  };
  const pickAttachments = async () => {
    if (base.testRun && process.env.GROWMOS_FAKE_ATTACH_FILE) return [process.env.GROWMOS_FAKE_ATTACH_FILE];
    return base.pickFiles({ title: "Attach files", defaultPath: base.filesFolder, properties: ["openFile", "multiSelections"] });
  };

  handle("leads:list", (filter) => outreach.leads.list(filter));
  handle("leads:get", (id) => outreach.lead(id));
  // Only these fields come from the screens.
  handle("leads:add", (input) =>
    outreach.leads.add({
      email: input?.email,
      name: input?.name,
      company: input?.company,
      description: input?.description,
      sendAt: input?.sendAt,
      accountId: input?.accountId,
      attachments: input?.attachments,
      again: input?.again,
      createdBy: "you",
    }),
  );
  handle("leads:update", (input) => outreach.leads.update(input));
  handle("leads:stop", (ids) => outreach.leads.stop(ids));
  handle("leads:resume", (ids) => outreach.leads.resume(ids));
  // The path comes from the file picker in this process, never from the screens.
  handle("leads:importPreview", async () => {
    const file = await pickLeadFile();
    return file ? outreach.imports.preview(file) : null;
  });
  handle("leads:importCommit", (token, rows, subject) => outreach.imports.commit(token, rows, subject));

  handle("finder:options", () => outreach.finder.options());
  handle("finder:start", (input) => outreach.finder.start(input));
  handle("finder:stop", (id) => outreach.finder.stop(id));
  handle("finder:list", () => outreach.finder.list());
  handle("finder:get", (id) => outreach.finder.get(id));
  handle("finder:add", (searchId, candidateIds, options) => outreach.finder.add(searchId, candidateIds, options));
  handle("finder:dismiss", (searchId, candidateIds) => outreach.finder.dismiss(searchId, candidateIds));
  handle("finder:restore", (searchId, candidateIds) => outreach.finder.restore(searchId, candidateIds));

  handle("outreach:numbers", () => outreach.numbers());
  handle("outreach:dashboard", (range) => outreach.dashboard.read(range));
  handle("outreach:drafts", (filter) => outreach.drafts.list(filter));
  handle("outreach:createDraft", (input) => outreach.drafts.create({ leadId: input?.leadId, subject: input?.subject, body: input?.body }));
  handle("outreach:updateDraft", (input) => outreach.drafts.update(input));
  handle("outreach:saveAndApprove", (input) => outreach.drafts.saveAndApprove(input));
  handle("outreach:reschedule", (items, sendAt) => outreach.drafts.reschedule(items, sendAt));
  handle("outreach:approve", (items) => outreach.drafts.approveMany(items));
  handle("outreach:skip", (id, revision) => outreach.drafts.skip(id, revision));
  handle("outreach:retry", (id, revision, accountId) => outreach.drafts.retry(id, revision, accountId));
  handle("outreach:checkUnknown", (id) => outreach.sender.checkUnknown(id));
  handle("outreach:settleUnknown", (id, choice, revision) => outreach.sender.settleUnknown(id, choice, revision));
  handle("outreach:rewrite", (id, revision, instruction) => outreach.writer.rewrite(id, revision, instruction));
  handle("outreach:composeHelp", (input) => outreach.writer.composeHelp(input));
  handle("outreach:compose", (input) => outreach.drafts.compose(input));
  handle("outreach:writeFirst", (leadIds, template) => outreach.writer.writeFirst(leadIds, template));
  handle("outreach:templates", () => outreach.templates.list());
  handle("outreach:saveTemplate", (input) => outreach.templates.save(input));
  handle("outreach:deleteTemplate", (id) => outreach.templates.remove(id));
  handle("outreach:templateHelp", (input) => outreach.writer.templateHelp(input));
  handle("outreach:writeAgain", (leadId) => outreach.writer.writeAgain(leadId));
  handle("outreach:settings", () => outreach.writer.settings());
  handle("outreach:setSettings", (settings) => outreach.writer.setSettings(settings));
  handle("outreach:checkNow", () => outreach.checkNow());
  handle("outreach:doNotContact", () => outreach.leads.doNotContact());
  handle("outreach:block", (email) => outreach.leads.block(email));
  handle("outreach:unblock", (email) => outreach.leads.unblock(email));

  handle("outreach:pickAttachments", async () => attachPicked(outreach.filesFolder, await pickAttachments()));
  handle("mail:providers", () => mailProviderInfos());
  handle("mail:accounts", () => outreach.accounts.list());
  handle("mail:setDefault", (id) => outreach.accounts.setDefault(id));
  handle("mail:setDailyLimit", (id, limit) => outreach.accounts.setDailyLimit(id, limit));
  handle("mail:connect", (input) => outreach.accounts.connect(input));
  handle("mail:test", (id) => outreach.accounts.test(id));
  handle("mail:signInOptions", () => outreach.accounts.signInOptions());
  handle("mail:signIn", (input) =>
    outreach.accounts.signIn(
      input,
      (code) => ipc.emit("mail:signInCode", code),
      (url) => ipc.emit("mail:signInLink", url),
    ),
  );
  handle("mail:cancelSignIn", () => outreach.accounts.cancelSignIn());
  handle("mail:setSenderName", (id, name) => outreach.accounts.setSenderName(id, name));
  handle("mail:remove", (id) => outreach.accounts.remove(id));

  const meetings = outreach.meetings;
  handle("meetings:settings", () => meetings.settings());
  handle("meetings:setSettings", (input) => meetings.setSettings(input));
  handle("meetings:slots", (leadId) => meetings.slots(leadId));
  handle("meetings:list", (filter) => meetings.list(filter));
  handle("meetings:get", (id) => meetings.get(id));
  // Only these fields come from the screens.
  handle("meetings:propose", (input) =>
    meetings.propose({ leadId: input?.leadId, start: input?.start, link: input?.link, accountId: input?.accountId }),
  );
  handle("meetings:move", (input) =>
    meetings.move({ meetingId: input?.meetingId, start: input?.start, link: input?.link, accountId: input?.accountId }),
  );
  handle("meetings:update", (input) => meetings.update(input));
  handle("meetings:approve", (id, revision) => meetings.approve(id, revision));
  handle("meetings:reject", (id) => meetings.reject(id));
  handle("meetings:retry", (id, part, revision, accountId) => meetings.retry(id, part, revision, accountId));
  handle("meetings:checkUnknown", (id, part) => meetings.checkUnknown(id, part));

  outreach.onChanged = () => {
    ipc.emit("outreach:changed");
    base.changed();
  };
}
