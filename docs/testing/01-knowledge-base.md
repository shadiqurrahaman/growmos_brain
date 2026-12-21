# Test guide 1: the app and your knowledge base

**What this checks:** GrowMos opens, you can build your knowledge base, and search understands what you mean.
**Time needed:** about 20 minutes.
**You need:** a Windows PC with internet (only for the first start).

Tick each box as you go. If something looks different from what's written here, take a screenshot and note the step number.

---

## Part A: Start GrowMos

> Until the installer is ready, GrowMos starts from a file in the project folder.

1. Open the project folder `growmos brain`.
2. Double-click **`start-growmos.cmd`**.
   - [ ] A black window opens and shows text. The **first time** this takes a few minutes. Later starts are quicker.
3. Wait for the GrowMos window to open.
   - [ ] You see a dark bar at the top with **GrowMos**, and a menu on the left: Home, Agents, Tasks, Approvals, Knowledge, Files, Usage, Settings.
   - [ ] At the top right there is a status with a small dot.

**Leave the black window open** while you test. Closing it closes GrowMos.

## Part B: Smart search sets itself up (first start only)

4. Look at the status at the top right.
   - [ ] It shows **Setting up …%**, and the number goes up. This is a one-time download, about 120 MB.
   - [ ] After a minute or two it changes to **Search ready** with a green dot.

## Part C: Home

5. Click **Home** in the left menu.
   - [ ] Four boxes: Knowledge entries **0**, Knowledge tables **3**, Agents **—**, Waiting for you **—**.
   - [ ] A **Get started** list with: Add your profile, Add your tone of voice, Add your offers, Create your first agent (marked *Soon*).

## Part D: Add your profile

6. Click **Add your profile**.
   - [ ] The Knowledge page opens with the **profile** table selected and the message **No entries yet**.
7. Click **New entry**. A panel slides in from the right.
8. Title: `What I do`
   Content: write one or two real sentences about your work.
9. Click **Add entry**.
   - [ ] A message **Entry added** appears at the bottom right.
   - [ ] "What I do" now shows in the list, with **v1** and **just now**.
   - [ ] On the left, **profile** shows the number **1**.

## Part E: Add your tone of voice

10. On the left, click **tones**, then **New entry**.
11. Title: `LinkedIn voice`
    Content: describe how you like to write, for example `Short, casual, first person. Talk like I do.`
12. Click **Add entry**.
    - [ ] "LinkedIn voice" appears in the tones list.

## Part F: Change it, then go back to the old version

13. Click **LinkedIn voice** in the list.
14. Change the content to something else, for example `Professional and formal.` Click **Save**.
    - [ ] A message says **Saved as version 2**.
15. Click the **History** tab at the top of the panel.
    - [ ] You see **Version 2** marked *Current*, and **Version 1** with a **Restore** button. Each shows its text.
16. Click **Restore** next to Version 1.
    - [ ] A message says **Version 1 restored**.
    - [ ] A new **Version 3** appears at the top, with the text from version 1. Nothing was lost.
17. Close the panel with the **X** at the top right.
    - [ ] The list shows **v3**.

## Part G: Make a table for an agent

18. On the left, click **New table**.
19. Name: `Video script`. Type: choose **Agent**. Click **Create**.
    - [ ] A message says **Table video_script created**. The name is changed to lowercase with an underscore automatically.
    - [ ] It appears under **AGENT TABLES** on the left.
20. With **video_script** selected, click the **bin icon** next to New entry, then confirm.
    - [ ] The table is deleted. (An empty table can be deleted.)
21. Click **profile**, then hover over the **bin icon**.
    - [ ] It's greyed out and says **Delete its entries first**. A table with knowledge in it can't be deleted by accident.

## Part H: Search by meaning

Make sure the status at the top right says **Search ready**.

22. In the search box on the Knowledge page, type: `how should I sound when writing?`
    - [ ] **LinkedIn voice** is in the results, even though it doesn't contain those words.
    - [ ] It has a blue badge **meaning**.
23. Clear the search (the **X** in the box). Type a word that is really in your profile text, for example `founders`.
    - [ ] The profile entry appears, with a badge **words** or **meaning + words**.
24. Type something unrelated, for example `weather in Paris tomorrow`.
    - [ ] **No matches**.
25. Optional, Bangla: add an entry written in Bangla, wait a few seconds, then search for it with a Bangla question.
    - [ ] It is found.

## Part I: Closing and opening keeps everything

26. Close the GrowMos window with the **X** at the top right.
    - [ ] The window disappears, but a **GrowMos icon** stays in the taskbar tray (bottom right; you may need to click **^** to see it).
27. Click the tray icon.
    - [ ] The window comes back, exactly as you left it.
28. Right-click the tray icon and choose **Quit GrowMos**. Then double-click `start-growmos.cmd` again.
    - [ ] Your entries are all still there.
    - [ ] The status reaches **Search ready** much faster than the first time (no download).

## Part J: Works without internet

29. Turn off Wi-Fi (or unplug the cable). Keep GrowMos open.
30. Search again for `how should I sound when writing?`
    - [ ] It still works. Turn Wi-Fi back on afterwards.

## Part K: Other pages

31. Click **Files**.
    - [ ] It shows a folder path ending in `Documents\GrowMos`. **Open folder** opens it in File Explorer.
32. Click **Settings**.
    - [ ] It shows the app version, **Smart search: Ready**, and two folder paths.
33. Click **Agents**, **Tasks**, **Approvals** and **Usage**.
    - [ ] Each shows **Coming soon**. That's expected for now.

---

## What is NOT in this version yet

- Sign-in, and copying your knowledge to the GrowMos server (next step)
- The installer and automatic updates (next step)
- Agents, tasks, the master agent chat and approvals

## Reporting a problem

Send:
1. the **step number**
2. **what you expected** and **what happened**
3. a **screenshot** of the GrowMos window, and of the black window if it shows red text
