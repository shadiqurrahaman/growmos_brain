# Test guide 3: AI agents

*This guide is for the test version. Some screens may look slightly different from what is written here.*

**What this checks:** you connect your AI key, create an agent, chat with it, fix it with your feedback, and see its versions.
**Time needed:** about 45 minutes.
**You need:** this PC with internet, and an AI key from one provider: **Claude**, **OpenAI**, **Google Gemini** or **OpenRouter**. The account needs some credit. A few dollars is plenty.

**Never paste your key in a chat, an email or a screenshot.** Only paste it into GrowMos, in Part B.

Tick each box as you go. If something looks different from what's written here, take a screenshot and note the step number.

---

## Part A: Start GrowMos on this PC

1. Open the project folder `growmos brain`.
2. Double-click **`start-growmos.cmd`**. (The installer is for other PCs. Use this file here.)
   - [ ] A black window opens. The first time can take a few minutes.
3. Wait for the GrowMos window.
   - [ ] The menu on the left has: Home, Agents, Plugins, Tasks, Approvals, Knowledge, Files, Usage, Settings.
   - [ ] The status at the top shows **Search ready**. If it shows **Setting up …%**, wait until it is ready.

**Leave the black window open** while you test.

## Part B: Connect the AI

4. Click **Settings**.
   - [ ] You see a box called **AI** with four rows: **Claude**, **OpenAI**, **Google Gemini** and **OpenRouter**.
   - [ ] Each row has a chip **No key**, a field **Paste key** and a button **Save key**.
5. In the row of **your** provider, click the field and paste your key. The dots are normal.
6. Click **Save key**.
   - [ ] GrowMos checks the key with the provider first. Then a message says **Key saved**.
   - [ ] The chip turns green and says **Connected**. Next to it you see dots and the last 4 characters of the key, like **••••ab12**. The full key is never shown again.
   - [ ] The row now has **Test**, **Replace** and **Remove**.
7. Click **Test**.
   - [ ] A message says **Connected**.
8. Optional: in a row of **another** provider, paste any wrong text and click **Save key**.
   - [ ] A message says **That key didn't work with** and the provider name (for example **Claude**). Nothing is saved. The chip stays **No key**.
9. Look under **Default model**.
   - [ ] A group of tiles for each provider that has a key. Each tile shows a label (**Best quality**, **Balanced** or **Lowest cost**), a model name and a price like **$0.15 in · $0.60 out per 1M** (dollars per million words, roughly).
   - [ ] One tile is selected (blue, with a tick). A small chip **Auto** shows if GrowMos chose it for you.
   - [ ] Click a different tile, for example **Lowest cost**. It becomes selected and the **Auto** chip goes away. Cheap models are fine for testing.

## Part C: Add knowledge for the agent to use

10. Click **Knowledge**, then **profile**, then **New entry**.
11. Title: `What I do`. Content: two or three real sentences about your business. Click **Add entry**.
    - [ ] A message says **Entry added**.
12. Click **tones**, then **New entry**.
13. Title: `My voice`. Content: how you like to write, for example `Short sentences. Friendly. No hype words.` Click **Add entry**.
    - [ ] The entry shows in the list.

(If you did guide 1, you may already have these. Then skip to Part D.)

## Part D: Create an agent from a template

14. Click **My agents** in the left menu (under **Plugins**), then **New agent**.
    - [ ] A window **New agent** shows tiles: **Content writer**, **Video script**, **Outreach** and **Describe the job**.
15. Click **Content writer**.
    - [ ] The **Name** is **Content writer**.
    - [ ] You see **Job**, **Never**, **Knowledge**, **Model** and **Instructions**, already filled in.
    - [ ] Under **Knowledge**, **content_writer** is ticked and greyed out. **profile** and **tones** are ticked too.
16. Click **Create**.
    - [ ] A message says **Agent created**.
    - [ ] An agent from a template is a plugin, so the **Content writer** page opens. **Content writer** is now in the left menu, under **Plugins**.
    - [ ] Three tabs: **Chat**, **Knowledge**, **Settings**.
17. Click **Settings**, then **Agent**, read it, then click **Chat**.
    - [ ] The **Never** list says the agent won't publish or send anything.

## Part E: Chat with the agent

18. In the **Message** box, type: `Write a short LinkedIn post about my business.` Press **Enter** (or click **Send**).
    - [ ] Your message appears on the right.
    - [ ] The answer appears word by word, with a blinking mark at the end.
19. Wait for it to finish.
    - [ ] The answer is about **your** business.
    - [ ] Lists or bold text look neat, not like raw symbols.
    - [ ] Small chips show under the answer: **profile** and **tones**. Hover over one to see the entry title.
20. Click the **profile** chip.
    - [ ] The Knowledge page opens on **profile**.
21. Go back: click **Content writer** in the left menu.
    - [ ] Your chat is still there.
22. Click the **copy icon** under the answer.
    - [ ] A message says **Copied**. Paste it somewhere to check (Notepad).
23. Type: `Write a very long, detailed article of 2000 words about my business.` and send it. While it is writing, click **Stop**.
    - [ ] The writing stops and shows **Stopped**. Nothing breaks.
24. Click **New chat** (top left of the chat area).
    - [ ] A fresh chat opens with **No messages yet**. The old chat is in the list on the left.

## Part F: Fix the agent with feedback

25. In the new chat, send: `Write a short post about my business.` Wait for the answer.
26. Under the answer, click the **thumb-down icon** (hover shows **Needs a fix**).
    - [ ] A small box opens: **What should change?**
27. Type something clear, for example `Always start with a question and end with one emoji.` Click **Suggest fix**.
    - [ ] A message says **Suggestion ready**.
    - [ ] A card **Suggested change** appears above the message box. It has **Changes**, **Reject** and **Approve**.
28. Click **Changes**.
    - [ ] It shows what would change (usually **Instructions** or **Never**), before and after.
29. Click **Approve**.
    - [ ] A message says **Saved as version 2**.
    - [ ] The card goes away.
30. Click **New chat**, send the same message as step 25.
    - [ ] The answer now follows your feedback (for example, it starts with a question).
31. Give feedback again on this answer, for example `Make it shorter.` Click **Suggest fix**, but do **not** approve. Click **Approvals** in the left menu.
    - [ ] You see **Content writer** with the pending card, already open.
32. Click **Reject**.
    - [ ] A message says **Suggestion rejected**.
    - [ ] The page says **All clear**.

## Part G: Edit the role card and go back to an old version

33. Click **Content writer** in the left menu, then **Settings**, then **Agent**.
34. Under **Never**, type `Use hashtags` and click **Add**.
    - [ ] It appears as a small tag. You can remove a tag with its **x**.
35. Click **Save**.
    - [ ] A message says **Saved as version 3**.
36. Click **History** (under **Agent**).
    - [ ] A list of versions with a **Reason** and **When**. **v3** is marked **Current**. The others have **Restore**.
37. Click **Restore** on **v1**.
    - [ ] A message says **Version 1 restored**.
    - [ ] A new **v4** is at the top, **Current**. Nothing is lost.
38. Click **Agent**.
    - [ ] The original text is back, and `Use hashtags` is gone.

## Part H: Describe the job

39. Click **My agents**, then **New agent**, then **Describe the job**.
40. Type: `Writes my weekly newsletter and keeps it friendly`. Click **Draft**.
    - [ ] A spinner shows for a few seconds.
    - [ ] The form opens with a name and a filled-in role card.
41. Read it, change anything you like, then click **Create**.
    - [ ] A message says **Agent created**.
    - [ ] Its page opens, with the tabs **Chat**, **Role card** and **History**.
    - [ ] On **My agents** you now see this agent. **Content writer** is not there: it has its own place in the left menu.

## Part I: Home

42. Click **Home**.
    - [ ] The box **Plugins** shows **1**, or more if you enabled other plugins.
    - [ ] Click the **Setup …** button at the top right (if it is there): **Add AI key** and **Add your first plugin** have green ticks. Press **Esc**.
    - [ ] **Waiting for you** shows **0**.

## Part J: Safety checks

43. Click **Knowledge** and select the table **content_writer** (under agent tables). It is the agent's own table and is empty.
44. Click the **bin icon**, then confirm.
    - [ ] A message says: **An agent uses this table. Remove it from the agent first.**
    - [ ] The table is still there.
45. Click **Settings**. In your provider's row click **Remove**, then confirm.
    - [ ] A message says **Key removed**. The chip says **No key**.
46. Click **Content writer** in the left menu, then **Chat**. Send `Hello`.
    - [ ] A message asks you to add your key, naming the provider, for example: **Add your Google Gemini key in Settings.**
47. Go to **Settings**, paste your key in your provider's row, click **Save key**, then **Test**.
    - [ ] The chip says **Connected** again.
48. Send `Hello` again in the chat.
    - [ ] The agent answers.

---

## If something goes wrong

- **An OpenAI key is refused although it works elsewhere:** the key may be a "restricted" key. In your OpenAI account, give it permission to read **Models**, or make a normal key.

- **Your AI credit has run out.** Add credit in your provider's account, then try again.
- **Your AI key wasn't accepted. Check it in Settings.** Copy the key again from your provider and save it again with **Replace**.
- **That key didn't work with** your provider. You copied too little or too much, or the key belongs to another provider. Copy it again.
- **This model can't draft agents. Choose another default model.** In **Settings**, pick another tile under **Default model**.
- **That AI model isn't available. Pick another one.** Pick another model in **Settings**.
- **This chat is too long for the model. Start a new chat.** Click **New chat**.
- **The AI service is busy. Try again in a moment.** Wait a minute and try again.
- **Can't reach the AI service. Check your internet connection and try again.** Check your internet.
- **Add your … key in Settings.** (it names the provider) Go to **Settings** and save that provider's key.
- **Choose an AI model in Settings first.** Pick a **Default model** in **Settings**.

## What is NOT in this version yet

- The master agent (the one that splits work and hands it to other agents)
- Tasks, plans and a team view
- Agents running by themselves on a schedule
- Tools for agents (publishing, sending email)
- Sign-in and copying your knowledge to the GrowMos server
- A usage and cost page (check your spending in your provider's account)

## Reporting a problem

Send:
1. the **step number**
2. **what you expected** and **what you saw**
3. a **screenshot** (press **Win + Shift + S**, drag over the problem, then paste it into your message). Make sure your key is not visible.
4. the **App version** (**Settings**, **App version**)
