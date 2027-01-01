# Test guide 7: Outreach (email)

*This guide is for the test version. Some screens may look slightly different from what is written here.*

**What this checks:** you connect your own mailbox, add leads, and an AI writes emails that go out **only after you approve them**. Then you check replies, meetings, finding new leads and the safety rules.
**Time needed:** about 3 hours in total. Each part can be done on its own day.
**You need:** this PC with internet (a home network is best: a company network can block mail), your AI key saved in **Settings** (see guide 3), a mailbox you can send from, and **two other email addresses** for testing.

## Read this first: these are real emails

GrowMos really sends what you approve. Before you start, write down your three addresses:

| Name in this guide | What it is |
| --- | --- |
| **Your mailbox** | The mailbox you connect to GrowMos. Emails are sent from it. |
| **Address A** | A second address of your own, or a friend who agreed to help. |
| **Address B** | A third address of your own, or another friend who agreed. |

- [ ] Every test lead is an address you own, or a friend who **agreed**.
- [ ] Address A and address B are **not** connected to GrowMos.
- [ ] They are **not** another name for your mailbox (no `name+test@...` and no alias). GrowMos ignores mail from your own mailbox, so replies would not show.
- [ ] You can open A and B (or ask your friend) to see what arrives.

**Never type a password or a key in a chat, an email or a screenshot.** Cover email addresses before you send a screenshot.

Tick each box as you go. If something looks different from what's written here, take a screenshot and note the step number.

Steps marked **(real AI)** have words written by a real AI, so they are different every time. Each one says what counts as a pass.

**Good to know before you start**

- Closing the GrowMos window does **not** stop it. It stays near the clock and **still sends approved emails**. To stop it, right-click the GrowMos icon near the clock and click **Quit GrowMos**.
- Some buttons stay grey for a second when a card first appears or changes. That is on purpose.
- Replies are read every 2 minutes, so a reply can take about 3 to 5 minutes to show.
- If you stop after part B, C or D, do not leave emails approved that you don't want sent.

---

## Part A: Connect your mailbox (20 minutes)

### Start GrowMos

1. If GrowMos is running, quit it: right-click the icon near the clock (you may need the small **^** arrow) and click **Quit GrowMos**. Then open the project folder `growmos brain` and double-click **`start-growmos.cmd`**. Leave the black window open.
   - [ ] The GrowMos window opens and the top shows **Search ready** (wait if it shows **Setting up**).
2. Click **Plugins**. If **Outreach** does not show **Enabled**, click **Enable**. Answer the setup questions (see guide 6), or click **Finish later**.
   - [ ] **Outreach** shows **Enabled**, and the menu on the left has **Leads**.

### Make an app password

An **app password** is a special password that only GrowMos uses. It is not your normal password, and you can delete it at any time.

For **Gmail**:

3. In your web browser, open your Google Account, then **Security**, and turn on **2-Step Verification** if it is off.
4. Open `https://myaccount.google.com/apppasswords`. Type the name `GrowMos` and click **Create**.
   - [ ] Google shows 16 letters. Keep this page open until step 8. (The spaces don't matter.)
   - If Google says app passwords are not available (common with work or school accounts), use another mailbox.

For **Yahoo** or **Zoho**, the box in step 7 tells you where to make the app password, and has an **Open page** link. For Zoho, IMAP must be on as well.

### Connect

5. In GrowMos click **Settings**, find the **Email** box and click **Connect mailbox**.
   - [ ] A window **Connect mailbox** with **Gmail**, **Outlook / Microsoft 365**, **Yahoo Mail**, **Zoho Mail** and **Other / my own mail server**.
   - [ ] **Outlook / Microsoft 365** is grey and says **Not available yet**. This is expected: Outlook, Hotmail and Microsoft 365 mailboxes can't be used yet.
6. Click your provider, for example **Gmail**.
   - [ ] There is **no** "Sign in with Google" button. This is expected for now: you use the app password.
7. Fill in **Your name** (your real first name: emails are signed with it), **Email address** and **App password** (for your own mail server the box is called **Password**, and it also asks for the server names).
8. Click **Connect**.
   - [ ] A message says **Mailbox connected**.
   - [ ] Under **Email** you see your address, **Connected**, and a line like **Gmail · Your name · 0 of 400 today · Read just now** (the number differs per provider).
   - If it says **The mail server didn't accept the username or password**, make a new app password and try again.
9. Click **Test** next to your mailbox.
   - [ ] A message says **Mailbox works**.

Write down the daily limit you see (the number after "of"): ______. You need it in part G.

---

## Part B: Add leads (15 minutes, real AI)

10. Click **Leads**.
    - [ ] **No leads yet**, with **Find leads**, **Import** and **Add lead**. (If you already have leads, that is fine.)
11. Click **Add lead**. Fill in **Email** = address A, **Name**, **Company**, and **About them** (one or two true sentences, for example what kind of work they do). Leave **Not before** empty. Click **Add**.
    - [ ] A message says **Lead added**.
    - [ ] A row appears. **Status** is **Scheduled**. **Next** shows **Writing...**, then within about a minute **Email waiting**.
    - [ ] Nothing has arrived at address A. **Do not approve yet.**

### Import a small list

12. Open **Notepad** and type these four lines. Replace `ADDRESS-B` and `ADDRESS-A` with your real test addresses:

    ```
    to,name,company,description
    ADDRESS-B,Test Two,Test Co,Runs a small shop
    ADDRESS-A,Test One,Test Co,Listed a second time
    wrong-address,Broken,Test Co,Not a real email
    ```

13. Click **File**, **Save as**. Name it `test-leads.csv`, set **Save as type** to **All files**, and save it on the Desktop.
14. In GrowMos click **Import** and choose `test-leads.csv`.
    - [ ] A preview named after your file.
    - [ ] The address B row is **ticked**.
    - [ ] The address A row says **Already a lead** and is **not** ticked.
    - [ ] The `wrong-address` row says **Not a valid email address** and can't be ticked.
15. Click **Import 1**.
    - [ ] It says **1 added**. Click **Done**.
    - [ ] Leads now has two rows. After a minute both show **Email waiting**.

---

## Part C: The first email (20 minutes, real AI)

16. Click **Approvals**.
    - [ ] Under **Emails** there are two cards marked **First email**.
    - [ ] Each card shows **To**, **From**, **Subject**, the text, and **Approve**, **Edit**, **Rewrite**, **Send time**, **Skip**.
17. Read the card for **address A**.
    - **Pass:** short and polite, ends with one easy question, signed with the name you typed in step 7, no gaps like `[Name]`.
    - **Please report:** it invents facts (results, prices, clients, things about the person you never wrote).
    - It may say **Written without anything from your knowledge: check the facts.** That is a reminder, not an error.
18. On card A click **Send time**, choose **Later**, pick a time **one hour from now**, and click **Set time**.
    - [ ] A message says **Time set**, and the card shows that time at the top right.
19. Click **Approve** on card **A only**.
    - [ ] A message says **Approved**.
    - [ ] The card moves down under **In queue** with a green **Approved**. Card B is still waiting.
    - [ ] Nothing has arrived at address A.
20. On card A in the queue click **Edit**. Change one sentence in **Text** so you will recognise it. Click **Save** (not **Save and approve**).
    - [ ] A message says **Saved**.
    - [ ] The card is **back among the waiting ones**, without **Approved**, and has an **Approve** button again. **A changed email needs a new approval.**
21. Read it and click **Approve**.
    - [ ] It is back **In queue**.
22. Click **Send time**, choose **Later**, pick a time **two hours from now**, **Set time**.
    - [ ] The new time shows and the card is **still Approved**. **A new time keeps your approval.**
23. Click **Send time**, choose **Now**, **Set time**. Wait up to 2 minutes, then look in address A (also in Spam).
    - [ ] **Exactly one** email arrived, from your mailbox, with your changed sentence.
    - [ ] In **Leads**, address A now says **Contacted**, and **Sent today** is **1**.

---

## Part D: Replies and "stop" (20 minutes, real AI)

### A question

24. In address A, open the email and click **Reply** (answering the same email matters; do not write a new one). Write `What does it cost?` and send.
25. Wait 3 to 5 minutes, with GrowMos running. Click **Leads**.
    - [ ] Address A says **Replied**.
26. Click the row of address A.
    - [ ] A panel opens with a tag (expected: **Question**) and one short line about what they wrote.
    - [ ] A card marked **Reply** is waiting, and your conversation is under it.
    - [ ] Click **Their message**: you see your test question.
    - **Pass:** the answer does not make up a price. If GrowMos doesn't know it, it says it will check.
    - **Please report:** a price or promise you never wrote, or no reply card after 10 minutes.
27. Click **Approve**.
    - [ ] Exactly one answer arrives in address A, in the same conversation.
    - Close the panel with the **X**.

### Stop

28. Click **Approvals** and **Approve** the first email for **address B**. Wait until it arrives.
    - [ ] One email at address B.
29. From address B, **Reply**: `Please do not email me again.`
30. Wait 3 to 5 minutes. Click **Leads**.
    - [ ] Address B says **Not interested**.
31. Click its row.
    - [ ] It shows **Do not contact**, and there is **no** reply card waiting. Close the panel.
32. Click **Settings**. Under **Do not contact**:
    - [ ] Address B is listed with **Asked to stop**.
33. Click **Leads**, **Add lead**, type address B and any **About them**, click **Add**.
    - [ ] Refused: **... is on your do-not-contact list.** Click **Cancel**.
    - [ ] Nothing more arrives at address B.

---

## Part E: Meetings (30 minutes, real AI for step 38)

**About calendars:** GrowMos can't connect to your Google or Outlook calendar in this copy. You can still test booking by sending your own booking link, or by choosing the time yourself.

### What you see under Meetings

34. Click **Settings** and find **Meetings** inside the **Email** box.
    - [ ] Three choices: **Ask me** (chosen), **Booking link**, **My calendar**.
35. Click **My calendar** (only to look). With a Gmail mailbox, choose your address under **Calendar of**.
    - [ ] It says **Not available yet**, and there is no **Sign in** button.
    - (With Yahoo, Zoho or your own server it says **Needs a Gmail or Outlook mailbox** instead. Do not click **Connect**.)
    - Click **Discard**.

### Booking link

36. Click **Booking link**, type `https://example.com/book` in the box, and click **Save meetings**.
    - [ ] A message says **Saved**.
37. From address A, **Reply** to the last email: `Can we have a short call next week?`
38. Wait 3 to 5 minutes, then click **Approvals**.
    - [ ] A **Reply** card for address A that contains your link. (The tag in the lead's panel says **Wants to meet**.)
    - **Pass:** the link is in the card. **Please report:** no link, or it says a meeting is already booked.
39. Click **Approve**.
    - [ ] One email at address A with the link. GrowMos books nothing here, so **you get no copy**.
40. In **Settings**, choose **Ask me** again and click **Save meetings**.

### Book a meeting yourself

41. Click **Leads**, click address A, then **Book a meeting**.
    - [ ] A window with free times (weekdays, 10:00 to 18:00, at least 12 hours from now), **Or another time**, **Your own meeting link** and **From**.
42. Click one free time. In **Your own meeting link** type `https://example.com/meet`. Click **Prepare**.
    - [ ] A message says **Ready to approve**.
    - [ ] A card marked **New meeting** shows **When**, **To**, **From**, **Link**, the email to A, and **Your copy** (click it to read your own notice). In the texts, a small **Meeting link** label stands where your link will go.
    - [ ] Nothing has been sent yet.
43. Read both texts, then click **Approve**. Wait 2 minutes.
    - [ ] Address A gets **exactly one** email with the time and the link.
    - [ ] Your mailbox gets **exactly one** email **Meeting booked: ...** (it is from yourself; look in Sent or All Mail if it is not in the Inbox).
    - [ ] The panel shows the meeting time with **Open link** and **Move**. Click the **X**.
    - [ ] **Home** shows a box **Next meeting: ...**.

### Move it

44. Click **Leads**, address A, **Move**. Choose a **different** time and click **Prepare**.
    - [ ] A card marked **Move** shows the old time, an arrow and the new time.
45. Click **Approve**. Wait 2 minutes.
    - [ ] Address A gets **exactly one** more email, with the old and new time and your meeting link.
    - [ ] Your mailbox gets **exactly one** email **Meeting moved: ...**.
    - Close the panel.

---

## Part F: Find new leads (25 minutes, real AI)

**Warning: these are real companies.** In this part, **never approve an email to them**. Do not tick **All waiting** on the Approvals page.

46. Click **Leads**, then **Find leads**.
47. Fill in **Who** (for example `dental clinics`), **Where** (a city) and **How many** = `3`. **Also** can stay empty.
    - [ ] Under the boxes: **At most 27 AI calls. Your AI provider charges web searches extra.** and how many searches you used today (**0 of 5 today**).
48. Click **Start**.
    - [ ] A message says **Searching**. A blue line shows what it is doing, with **Open** and **Stop**.
49. Wait until it says **Search finished** (usually a few minutes). Click **Open**.
    - [ ] A list with **Company**, **Email** and **State**. States include **Ready** and **No email**.
    - It is normal to find fewer than 3, or none that are **Ready**: GrowMos only offers an address it has seen published.
    - If it says **This model can't search the web**, choose another model for the Outreach agent and try again.
50. For each **Ready** row, click **Seen here**.
    - [ ] The web page opens and **really shows that email address**.
    - **Please report:** the address is not on the page, or the company has nothing to do with your search.
51. If there is a **Ready** row: tick it and click **Dismiss 1**.
    - [ ] A message says **1 dismissed**, with **Undo**.
    - [ ] The row says **Dismissed** and has a **Restore** button.
52. Click **Restore**.
    - [ ] The row says **Ready** again.
53. Tick **one** Ready row and click **Add 1 lead**. In the small window click **Add 1 lead** again.
    - [ ] A message says **1 added**.
54. Click **Approvals**. Wait until a **First email** for that company appears.
    - [ ] It is **waiting**, not approved. Nothing was sent to them.
55. Click **Skip** on that card. **Do not click Approve.** Then click **Leads**, tick that company's row and click **Stop**.
    - [ ] A message says **1 stopped** and the row says **Stopped**.

If there was no **Ready** row, skip steps 51 to 55 and note it in your report.

---

## Part G: Safety checks (30 minutes, real AI)

### No email without your approval

56. Click **Leads**, **Add lead**, type address A and `Safety test` as **About them**, click **Add**.
    - [ ] It says **... is already a lead.** and shows **Add anyway**. Click **Add anyway**.
57. Wait until **Approvals** shows the new **First email** for A. Do **not** approve. Wait 3 minutes.
    - [ ] Nothing new arrived at address A.

### Daily limit

58. Click **Settings**. Next to your mailbox click **...**, **Daily limit**, type `0`, **Save**.
    - [ ] The line under your mailbox says **Sending off**.
59. Click **Approvals** and **Approve** the card for A.
    - [ ] The card in the queue says **Today's limit is reached.** (no need to click **Show**).
    - [ ] Nothing arrives at address A.

### App closed or PC off

60. On the same card click **Send time**, **Later**, pick **5 minutes from now**, **Set time**.
61. In **Settings** put the daily limit back to the number you wrote after step 9. Then **straight away** right-click the icon near the clock and click **Quit GrowMos**.
62. Wait 8 minutes.
    - [ ] Nothing arrives at address A. (The same is true while the PC is off or asleep.)
63. Start GrowMos again with **`start-growmos.cmd`**. Wait 2 minutes.
    - [ ] **Exactly one** email arrives. An approved email that was due while GrowMos was closed is sent when it starts.

### Nothing twice

64. Quit GrowMos and start it once more. Wait 3 minutes.
    - [ ] No email arrives again.
65. Count what arrived during this whole guide.
    - [ ] No email came twice, and nothing came that you had not approved.

---

## Clean up (5 minutes)

66. In **Leads**, tick the box at the top of the list (it selects all) and click **Stop**. This means no follow-ups will be written for your test leads.
    - A message may say some were **not changed** (leads that already said no). That is fine.
    - To use an address again later: **Settings**, **Do not contact**, **Remove**, **Allow**.
67. Optional: to disconnect your mailbox, click **...**, **Remove** next to it, and delete the **GrowMos** app password in your Google account.

---

## Normal limits (not faults)

- Agents work **only while GrowMos is running** on this PC. PC off or app quit: nothing is read, written or sent.
- A first email is written only when its send time is **less than 24 hours away**.
- If nobody replies, GrowMos writes a follow-up after 3 days and another 2 days later. **Each one waits for your approval.**
- If a lead writes while your approved email is still waiting, it comes back for you to check.
- A meeting email that was not sent before the meeting started comes back to you (**The meeting time has passed. Check it before sending.**).
- One search makes at most 27 AI calls (a search for 3 companies makes at most 5), and your AI company may charge extra for web searches. There are 5 searches a day.
- Finding leads does **not** work behind a company proxy.
- When calendar booking becomes available, the calendar will **also** send its own invitation to the lead, besides the GrowMos email.

## If something goes wrong

- **No Leads in the menu.** Enable **Outreach** on the **Plugins** page.
- A yellow line says **No mailbox connected**, **Mailbox needs reconnecting** or **Outreach is off**: click the button beside it.
- **May have been sent** on a card: GrowMos isn't sure it left. Look in your **Sent** folder first, then click **Check mailbox** or **It was sent**. Use **Send again** only if you are sure it did not leave. Please report this too.
- **Failed** on a card: read the red line, then click **Retry**.
- **Waiting until your inbox is read.** Give it a few minutes.
- **Your AI credit has run out** or **Can't reach the AI service**: see "If something goes wrong" in guide 3.

## What is NOT in this version yet

- Outlook, Hotmail and Microsoft 365 mailboxes
- "Sign in with Google" (you use an app password)
- Booking in your Google or Outlook calendar
- WhatsApp or Telegram
- Sending while the PC is off

## Reporting a problem

Send:
1. the **step number**
2. **what you expected** and **what you saw**
3. a **screenshot** (press **Win + Shift + S**, drag over the problem, then paste it into your message). Cover email addresses, and make sure no password or key is visible.
4. the **App version** (**Settings**, **App version**)

If an email went out that you did **not** approve, or arrived twice, quit GrowMos (step 1) and report it first.
