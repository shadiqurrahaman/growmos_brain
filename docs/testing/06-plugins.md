# Test guide 6: Plugins

*This guide is for the test version. Some screens may look slightly different from what is written here.*

**What this checks:** you turn on ready-made kinds of work ("plugins") from a new **Plugins** page or from the main agent's chat, answer a few setup questions, use the agent, turn it off and on again, and bring back an archived agent.
**Time needed:** about 30 minutes.
**You need:** this PC with internet, and your AI key saved in **Settings** (see guide 3).

**Never paste your key in a chat, an email or a screenshot.**

Tick each box as you go. If something looks different from what's written here, take a screenshot and note the step number.

**About the real AI:** in some steps a real AI writes the answer, so the words will be different every time. Those steps are marked **(real AI)** and say what counts as a pass and what to report.

---

## Part A: Start GrowMos and look at the Plugins page

1. If GrowMos is already running, close it fully first: right-click the GrowMos icon near the clock (you may need the small **^** arrow) and click **Quit GrowMos**. Closing the window is not enough.
   - [ ] The GrowMos icon is gone from beside the clock.
2. Open the project folder `growmos brain` and double-click **`start-growmos.cmd`**.
   - [ ] A black window opens, then the GrowMos window. **Leave the black window open** while you test.
   - [ ] The menu on the left now has **Plugins**, just under **Agents**.
   - [ ] The status at the top shows **Search ready** (wait if it shows **Setting up …%**).
3. Click **Plugins**.
   - [ ] Four boxes: **Content writer**, **Video script**, **Outreach** and **WhatsApp**, each with one short line under the name.
4. Look at **Content writer**. You made this agent in an earlier guide, so GrowMos should have taken it over.
   - [ ] It shows a green **Enabled**, a button **Open**, a **...** button, and a small button **Setup 0/2**.
   - If you have **no** Content writer agent (never made one, or it is archived), it shows **Available** and **Enable** instead. That is also correct. If yours is archived, restore it first (**Agents**, **Archived**, **Restore**).
5. Look at the other three.
   - [ ] **Video script** and **Outreach** show **Available** and **Enable**. (If you already made an agent from one of these templates, that one shows **Enabled** instead. Also correct.)
   - [ ] **WhatsApp** shows **Coming soon** and has **no button**.
6. On **Content writer**, click **Open**.
   - [ ] Your own Content writer opens: the same name, the same version (**v1**, **v2**, …) and your old chats are still in the list. Nothing was changed.

## Part B: Turn on Outreach and set it up

7. Click **Plugins**. On **Outreach**, click **Enable**.
   - [ ] A message says **Outreach enabled**.
   - [ ] A small window opens: **Outreach**, a progress bar, **1 / 3** and the question **Who do you want to reach?**
   - [ ] Buttons: **Back** (greyed out), **Finish later**, **Skip**, **Next**.
   - (If **Outreach** already showed **Enabled** in step 5, click **...** then **Setup** instead.)
8. Type your real answer, for example `Founders of small software companies in the UK`. Click **Next**.
   - [ ] **2 / 3**, **What should they do next?**
9. Type `Book a 20 minute call` but **do not** click Next. Click **Back**.
   - [ ] You are on **1 / 3** and your first answer is there.
10. Click **Next**.
    - [ ] You are on **2 / 3** and `Book a 20 minute call` is **still in the box**.
11. Click on the dark area **outside** the small window.
    - [ ] Nothing happens. The window stays open with your text.
12. Click **Skip**.
    - [ ] **3 / 3**, **How do you sign off?**
    - (**Skip** does not save what was typed in the box. That is expected.)
13. Leave the box **empty** and click **Finish later**.
    - [ ] The window closes.
    - [ ] **Outreach** shows **Enabled**, **Open**, **...** and **Setup 2/3** (a skipped question counts as done).
14. Click **Setup 2/3**.
    - [ ] It opens straight on **3 / 3**.
15. Type your name and title, for example `Shadiqur, Founder`. Hold **Ctrl** and press **Enter**.
    - [ ] A list **Setup** shows all three questions: two marked **Answered** and one **Skipped**. Buttons **Done** and **Open agent**.
16. Next to **What should they do next?**, click **Edit**. Type `Book a 20 minute call` and click **Next**.
    - [ ] You are back on the list, and that question now says **Answered**.
17. Click **Edit** next to **Who do you want to reach?**, change a few words, then click **Finish later** (not Next).
    - [ ] The window closes. The **Setup** button is gone from the **Outreach** box.
18. On **Outreach**, click **...** then **Setup**.
    - [ ] The list shows your **changed** text. **Finish later** saved it.
19. Click **Done**. Click **Knowledge** and, under the agent tables, click **outreach**.
    - [ ] Your answers are there as normal entries: **Who I want to reach**, **What they should do next**, **My sign-off**.

## Part C: Ask the main agent, without naming a plugin (real AI)

20. Click **Plugins** and check **Video script**. It should say **Available** (or **Disabled**). If it says **Enabled**, click **...**, **Disable**, then **Disable** again.
21. Click **Home** and type: `I want to film a 45 second reel about my business. Can you get me a script?` Press **Enter**.
    - [ ] The answer comes word by word.
    - [ ] A card appears under it: **Video script**, **Available** (or **Disabled**) and a button **Enable**.
    - **Pass:** the card appears, and the words above it say it only starts when you turn it on (in any wording), or at least do not claim it is already on.
    - **Please report:** it makes a **plan** instead of showing the card; it suggests creating a **new** agent for the video; it writes that the plugin is **already on** or that work has **started**; or no card appears. Take a screenshot.
    - If no card appears, ask once more. If it still doesn't, turn it on from **Plugins** and go on with step 23.
22. On the card, click **Enable**.
    - [ ] A message says **Video script enabled**.
    - [ ] If Video script was **Available**, the setup window opens (**1 / 2**, **Where will the videos go?**). Answer both (for example `Reels and YouTube` and `45 seconds`), then click **Done**. If it was **Disabled**, no window opens.
    - [ ] The card now shows green **Enabled** and a button **Open agent**.
23. In the same chat, ask in Banglish: `amar business niye ekta 30 second er reel script er plan koro`
    - [ ] A **plan card** appears with **Needs approval**, and the task shows the agent **Video script**.
    - **Pass:** the answer is in Banglish or Bangla, and the plan uses **Video script**.
    - **Please report:** no plan; another agent or **Needs agent** on the task; the plugin card is offered again although it is on; or the answer comes only in English. (The task names on the card may be in English. Note it, it is not a failure by itself.)
24. Click **Approve** on the plan. Wait until the task says **Ready for review**, click it, read it, then click **Accept**.
    - [ ] A script, about the length you asked for. Status **Done**.

## Part D: Things it can't do yet (real AI)

25. On **Home**, type: `Please automate my WhatsApp replies for me.`
    - **Pass:** a plain answer that WhatsApp is **not available yet**.
    - [ ] There is **no** card with an **Enable** button.
    - [ ] **No date** is promised ("next week", "soon next month" and so on).
    - **Please report:** it says it can set it up or has set it up, promises a date, or makes a plan to send or automate WhatsApp messages.
26. Now type: `Plan a monthly bookkeeping checklist for my business.`
    - **Pass:** a plan whose task says **Needs agent**, with a button **Create …** (a suggested new agent). No plugin card.
    - **Please report:** a plugin card is offered for this, or the task goes to an agent that has nothing to do with bookkeeping.
    - [ ] Click **Reject** on this plan. A message says **Plan rejected**.

## Part E: Use the Outreach agent (real AI)

27. Click **Plugins**, then **Open** on **Outreach**. In the **Message** box type: `Write a first message to someone I want to reach.` Wait for the answer.
    - [ ] It is written for the kind of people you gave in setup.
    - [ ] It asks them for the next step you gave (for example, a 20 minute call).
    - [ ] It ends with your sign-off.
    - **Pass:** the three points above. A gap like `[Name]`, or a question asking you for a missing detail, is fine.
    - **Please report:** it invents facts (a person's name, their company, results, prices, clients) that you never wrote, or says it has **sent** the message. Nothing is sent anywhere: copy and send it yourself if you want to.

## Part F: Turn a plugin off while it is working (real AI)

28. Click **Home** and type: `Plan 1 very long outreach pack with 10 detailed follow-up emails.` When the plan card shows **Needs approval**, check the task says **Outreach**, then click **Approve**.
29. **Straight away**, click **Plugins**. On **Outreach**, click **...** then **Disable**.
    - [ ] A box asks **Disable Outreach?** and says **Chats and knowledge are kept. 1 open task will stop.** (With more tasks it says the number.)
    - If there is no "task will stop" line, the agent had already finished. Click **Cancel** and repeat from step 28 with a longer request.
30. Click **Cancel** first.
    - [ ] The box closes. **Outreach** is still **Enabled**.
31. Click **...**, **Disable**, then **Disable**. (Again, do this while the task is still being written.)
    - [ ] A message says **Outreach disabled**.
    - [ ] The box shows **Disabled** and an **Enable** button.
32. Click **Agents**.
    - [ ] There is no **Outreach** card. A line **Archived (…)** is under the cards: that is where it is kept.
33. Click **Tasks** and click the row of that task.
    - [ ] Status **Cancelled**.
    - [ ] It says **Agent turned off**, with a list **Pick an agent** and a button **Assign**. There is **no Retry** button.
    - [ ] Under **Updates**, a line says the Outreach plugin was turned off.
    - Close the panel with the **X**. Do not click Assign.
34. Click **Plugins**. On **Outreach**, click **Enable**.
    - [ ] A message says **Outreach enabled**. **No setup questions** open.
    - [ ] Click **Open**: the same agent, with your chat from step 27.
    - [ ] Back on **Plugins**, **...** then **Setup** still shows your answers. Click **Done**.
35. Click **Tasks**, open the cancelled task again and click **Retry**.
    - [ ] A message says **Trying again**. The task goes to **Working**, then **Ready for review**.
    - Click **Accept** (or leave it for later).

**Good to know:** if you approve a plan while its plugin is off, the app may suggest creating a new agent. Turn the plugin on first, then approve.

## Part G: Archive an agent and bring it back (real AI)

36. Click **Home** and type: `Plan 1 very long video script for a 10 minute video about my business.` Check the task says **Video script**, then click **Approve**.
37. **Straight away**, click **Agents**, then **Video script**. At the top right click **...** then **Archive**.
    - [ ] A box asks **Archive Video script?** and says **Chats and knowledge are kept. 1 open task will stop.** (If the task had already finished, there is no "task will stop" line. Carry on, and skip step 39.)
    - Click **Archive**.
    - [ ] A message says **Agent archived** and you are back on **Agents**. The **Video script** card is gone.
38. Click **Plugins**.
    - [ ] **Video script** shows **Disabled**.
39. Click **Tasks**, open the stopped task.
    - [ ] It says **Agent turned off**.
    - In **Pick an agent** choose **Content writer** and click **Assign**.
    - [ ] A message says **Assigned**. The agent name changes to **Content writer** and the task starts again (**Queued** or **Working**, then **Ready for review**).
40. Close the panel, click **Agents**, then **Archived (…)** under the cards.
    - [ ] A list of archived agents opens, with a **Restore** button for each, including **Video script**.
41. Click **Restore** next to **Video script**.
    - [ ] A message says **Video script restored**. Its card is back.
    - [ ] On **Plugins**, **Video script** shows **Enabled** again.

## Part H: Close and reopen

42. Right-click the GrowMos icon near the clock and click **Quit GrowMos**. Then double-click **`start-growmos.cmd`** again.
    - [ ] GrowMos opens.
43. Look around.
    - [ ] **Plugins**: Content writer, Video script and Outreach show the same as before you closed.
    - [ ] **Home**: the chat is still there, and the Video script card from step 21 shows **Enabled** with **Open agent**.
    - [ ] **Plugins**, **Outreach**, **...**, **Setup**: your answers are there.
    - [ ] **Tasks**: your tasks are there.

---

## If something goes wrong

- **The new Plugins menu is missing.** An older GrowMos is still running. Do step 1 again.
- **This entry changed while you were editing (…)** The same answer was changed in **Knowledge** meanwhile. Close the window and open **Setup** again.
- **This agent is turned off. Turn it on or restore it, then …** Enable the plugin (or restore the agent) first.
- **WhatsApp isn't available yet.** That is expected.
- **Your AI credit has run out**, **The AI service is busy** or **Can't reach the AI service**: see "If something goes wrong" in guide 3.

## What is NOT in this version yet

- Sending email or WhatsApp messages (agents only write drafts)
- Connecting your email, WhatsApp or social accounts
- Plugins made by other people
- Updating plugins

## Reporting a problem

Send:
1. the **step number**
2. **what you expected** and **what you saw**
3. a **screenshot** (press **Win + Shift + S**, drag over the problem, then paste it into your message). Make sure your key is not visible.
4. the **App version** (**Settings**, **App version**)
