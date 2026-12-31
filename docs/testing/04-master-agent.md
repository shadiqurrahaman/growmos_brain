# Test guide 4: The master agent, plans, tasks and approvals

*This guide is for the test version. Some screens may look slightly different from what is written here.*

**What this checks:** you ask the master agent for work, it proposes a plan, you approve it, your agents write the results, and you accept or send them back.
**Time needed:** about 60 minutes.
**You need:** GrowMos already open (dev mode), your **Google Gemini key** saved in Settings, and at least one agent (for example **Content writer** from guide 3). Some profile and tones entries in **Knowledge** make the results better.

**Never paste your key in a chat, an email or a screenshot.**

Tick each box as you go. If something looks different from what's written here, take a screenshot and note the step number.

**About the real AI:** the master agent writes the plan by calling a tool. Most of the time this works. If the master answers **I couldn't save that plan**, note the step number, take a screenshot and send it. Then try the same request once more.

---

## Part A: Home

1. Look at **Home**. Click **Home** in the left menu if you are somewhere else.
   - [ ] Four tiles at the top: **Agents**, **Working**, **Ready for review**, **Waiting for you**.
   - [ ] **Agents** shows the number of agents you have.
   - [ ] A small button **Setup 2/3** (or similar) at the top right. If all setup steps are done, the button is not there. That is fine.
   - [ ] A big chat area. It says **What should the team do?** and the message box says **Ask your team…**.
2. If you see **Setup …/3**, click it.
   - [ ] A short list: **Profile** with a number (for example **Profile 0/8**), **Add AI key**, **Create your first agent**. Done steps have a green tick.
   - [ ] **Add AI key** has a green tick. If not, go to **Settings**, paste your Google Gemini key, click **Save key**, then **Test**, and come back.
3. Press **Esc** to close the list.

## Part B: Ask about the team

4. Click the message box, type `What is my team working on?` and press **Enter** (or click **Send**).
   - [ ] Your message appears on the right.
   - [ ] The answer appears word by word, with a blinking mark at the end.
5. Wait for it to finish.
   - [ ] If nothing has been done yet, the master says plainly that nothing is recorded. It does not make up work.
   - [ ] If it mentions anything, it says how long ago ("5 minutes ago", "2 days ago").
   - [ ] A **copy icon** shows under the answer.

## Part C: Ask for work and get a plan

6. Type: `Plan 2 LinkedIn posts about GTM engineering for this week` and send it.
   - [ ] The master answers, then a **plan card** appears under its message.
7. Look at the plan card.
   - [ ] A title line (a short summary) and a yellow chip **Needs approval**.
   - [ ] One row per task, with the task name in bold.
   - [ ] Each row shows either an agent name with a small robot icon, or a red chip **Needs agent**.
   - [ ] Some rows may show a date chip (the due date).
   - [ ] Each row has a **pencil icon** (Edit) and a **bin icon** (Remove).
   - [ ] At the bottom: **Reject** and **Approve**.
8. Look at the left menu.
   - [ ] **Approvals** has a red number **1**.
   - [ ] On **Home**, the tile **Waiting for you** shows **1** and its icon turns orange.
9. If a row says **Needs agent**, it also has a button **Create** followed by a name (for example **Create LinkedIn Writer**). Leave it for Part D.

## Part D: Change the plan and approve it

10. On the first row, click the **pencil icon**.
    - [ ] A form opens under the row with **Title**, **Brief**, **Agent**, **Due**, and the buttons **Save task** and **Cancel**.
11. Change the **Title** a little (add the word `Draft`). Pick an agent in **Agent**. Click the **Due** field and pick a date.
12. Click **Save task**.
    - [ ] A message says **Task saved**.
    - [ ] The row shows your new title, the agent, and the date chip.
13. If a second row exists, click its **bin icon**.
    - [ ] A message says **Task removed**. The row is gone.
    - [ ] Careful: the last task can't be removed. A plan needs at least one task. That is expected.
    - Part F works best with two tasks. If you only have two, skip this step and keep both.
14. If a row still says **Needs agent** and has a **Create …** button, click it.
    - [ ] A message says the agent was **created**.
    - [ ] The row now shows the new agent's name instead of **Needs agent**.
    - [ ] **Agents** in the left menu now has one more agent (check **Home**, tile **Agents**).
15. Click **Approve**.
    - [ ] A message says **Plan approved**.
    - [ ] The chip changes from **Needs approval** to green **Approved**.
    - [ ] The rows now show status chips, such as **Queued** or **Working**.
    - [ ] **Approvals** loses its red number. **Waiting for you** goes down.

## Part E: Watch the tasks run

16. Look at the plan card and the left menu.
    - [ ] Row chips change to blue **Working**.
    - [ ] **Tasks** in the left menu has a small blue number (how many are working).
    - [ ] On **Home**, the tile **Working** shows the same number.
17. Click **Tasks** in the left menu.
    - [ ] A row of filters: **All**, **Working**, **Ready for review**, **Done**, **Failed**, **Needs agent**.
    - [ ] A table with **Task**, **Agent**, **Status**, **Due**, **Updated**. Your tasks are at the top.
18. Click the filter **Working**, then **All**.
    - [ ] The list changes to match. If nothing is working any more, **Working** says **No tasks here**.
19. While a task still says **Working**, click its row.
    - [ ] A panel opens on the right with the task name at the top.
    - [ ] You see the status chip, the agent, the date, and **Brief**.
    - [ ] A box **Writing** fills with text while the agent writes, with a blinking mark.
    - [ ] A **Cancel task** button.
    - [ ] **Updates** at the bottom lists what happened ("Approved, waiting to start" and so on), each with how long ago.
    - If the agent is too fast for you, open any task after it finishes. You will see **Result** and **Updates**.
20. Wait until the task says **Ready for review**.
    - [ ] The **Writing** box is replaced by **Result**, with neat text (not raw symbols).
    - [ ] The result is about GTM engineering and follows your tones, if you added them.
    - [ ] Buttons **Accept** and **Send back**.
    - [ ] A **copy icon** next to **Result**. Click it. A message says **Copied**.
21. Close the panel with the **X** at the top right.
    - [ ] **Home** tile **Ready for review** shows the number of finished tasks.
    - [ ] **Approvals** has a red number again (results waiting for you).

## Part F: Review the results

22. Open the first finished task (click its row on **Tasks**). Click **Accept**.
    - [ ] A message says **Accepted**.
    - [ ] The status becomes green **Done**.
    - [ ] **Updates** shows **Result accepted**.
23. Close the panel. Open the second finished task (**Ready for review**) and click **Send back**.
    - [ ] A box opens: **What should change?** and a button **Send**. **Send** stays grey until you type something.
24. Type `Make it shorter and start with a question.` and click **Send**.
    - [ ] A message says **Sent back**.
    - [ ] The status goes back to **Working**. The text is written again.
25. When it says **Ready for review** again, open it.
    - [ ] Two small buttons **v1** and **v2** next to **Result**.
    - [ ] **v2** is shown. It is shorter and starts with a question.
    - [ ] Under **Result** it says **Feedback:** with your text.
    - [ ] Click **v1**. The old text shows. Click **v2** again.
26. Click **Accept**.
    - [ ] **Accepted**. Status **Done**.

## Part G: The Approvals page

To see all three kinds of items, set up one of each first.

27. Go to **Home** and ask for another plan: `Plan 1 short newsletter intro for next Monday`. When the plan card appears, **do not approve it yet**.
28. Click **Approvals** in the left menu.
    - [ ] A section **Plans** with a number, and the same plan card inside.
29. Optional, if you want to see **Agent fixes**: open an agent, chat with it, give a thumb-down with feedback and click **Suggest fix** (see guide 3, step 26 to 27). Come back to **Approvals**.
    - [ ] A section **Agent fixes** with the agent name and a card with **Changes**, **Reject** and **Approve**.
30. Click **Approve** on the plan. Wait for the task to finish. Go back to **Approvals**.
    - [ ] A section **Results to review** with a number. Each row has the task name, the agent, and how long ago.
31. Click the row.
    - [ ] The same panel opens with **Accept** and **Send back**.
32. Click **Accept**. If **Agent fixes** is showing, click **Reject** on it.
    - [ ] The page says **All clear** with a green tick.
    - [ ] The red number on **Approvals** is gone.

## Part H: Reject, cancel and retry

**Reject a plan**

33. On **Home**, ask: `Plan 1 blog post about cold email`. When the plan card appears, click **Reject**.
    - [ ] A message says **Plan rejected**.
    - [ ] The chip says **Rejected**. The row says **Cancelled**.
    - [ ] The red number on **Approvals** is gone.

**Cancel a running task**

34. Ask: `Plan 1 very long, detailed article of about 1500 words on GTM engineering`. Click **Approve**.
35. Quickly click the task row in the plan card (while it says **Working** or **Queued**) and click **Cancel task**.
    - [ ] A message says **Cancelled**.
    - [ ] The status is **Cancelled** and a **Retry** button shows.
    - If the agent finished before you could click, skip this step and tell us.

**Retry a failed task**

36. Ask: `Plan 1 short post about my weekly goals`. When the plan card shows **Needs approval**, **do not approve yet**.
37. Click **Settings**. Next to **Google Gemini**, click **Remove**. Confirm.
    - [ ] A message says **Key removed**. The chip says **No key**.
38. Go back to **Home** and click **Approve** on the plan card.
    - [ ] The task turns red **Failed**.
39. Click the task row.
    - [ ] A red line with the reason, for example **Add your Google Gemini key in Settings.**
    - [ ] A **Retry** button.
40. Click **Settings**, paste your Google Gemini key next to **Google Gemini**, click **Save key**, then **Test**.
    - [ ] The chip says **Connected**.
41. Go to **Tasks**, filter **Failed**, open the task and click **Retry**.
    - [ ] A message says **Trying again**.
    - [ ] The task goes to **Working**, then **Ready for review**.
42. Click **Accept**.
    - [ ] Status **Done**. **Updates** shows the whole story, including the failure.

## Part I: Ask the master again

43. Go to **Home** and ask: `What did the team do?`
    - [ ] The answer lists the work you just did (the posts, the newsletter intro, the cancelled and rejected items).
    - [ ] It says how long ago ("just now", "12 minutes ago").
    - [ ] It does not invent anything that did not happen.
44. Ask: `Is anything waiting for me?`
    - [ ] It matches what **Approvals** shows (probably nothing).

## Part J: From an agent to its tasks

45. Click **Agents**, then open the agent that did the work (for example **Content writer**).
    - [ ] In the header, next to the chips, a button like **5 tasks**.
46. Click it.
    - [ ] **Tasks** opens with only that agent's tasks.
    - [ ] A small chip with the agent's name sits next to the filters. Click it.
    - [ ] Now all agents' tasks show again.

---

## If something goes wrong

- **I couldn't save that plan. Please tell me again what you need.** The AI did not return a proper plan. Note the step, take a screenshot, and send the request again.
- **The plan had no tasks.** or **A task in the plan had no title or no description.** The AI's plan was incomplete. Ask again.
- **A plan needs at least one task. Reject the plan instead.** You tried to remove the last task. Click **Reject** instead.
- **This plan was already approved or rejected.** The plan was handled already. Reload the page by clicking another menu item and back.
- **Write what should change first.** Type your feedback before clicking **Send**.
- **Give this task an agent first.** A task has no agent. Open it and pick one in **Pick an agent**, then click **Assign**.
- **This agent is archived. Restore it to run the task.** On the **Agents** page, click **Archived** under the cards, then **Restore**.
- **Only a failed or cancelled task can be retried.** The task already moved on.
- **Add your Google Gemini key in Settings.** Go to **Settings** and save your key.
- **Your AI credit has run out**, **The AI service is busy** or **Can't reach the AI service**: see "If something goes wrong" in guide 3.

## What is NOT in this version yet

- The master agent asking you questions to build your profile (an interview)
- Agents running by themselves on a schedule
- Tools for agents (publishing, sending email)
- Telegram and phone access
- Sign-in and copying your knowledge to the GrowMos server
- A usage and cost page (check your spending in your Google AI account)

## Reporting a problem

Send:
1. the **step number**
2. **what you expected** and **what you saw**
3. a **screenshot** (press **Win + Shift + S**, drag over the problem, then paste it into your message). Make sure your key is not visible.
4. the **App version** (**Settings**, **App version**)
