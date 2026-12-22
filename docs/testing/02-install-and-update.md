# Test guide 2: install GrowMos and get updates

*This guide is for the test version. Some screens may look slightly different from what is written here.*

**What this checks:** you can download and install GrowMos from the internet, and later it updates itself.
**Time needed:** about 5 minutes to install. Updates are tested later (Part F).
**You need:** a Windows 10 or 11 PC and internet. You do **not** need an administrator account.

Tick each box as you go. If something looks different from what's written here, take a screenshot and note the step number.

---

## Part A: Before you start

1. Make sure your PC is on the internet.
2. Close other installers or setup windows.
   - [ ] You are ready.

## Part B: Download

3. Open this link in your browser (Edge or Chrome): https://github.com/shadiqurrahaman/growmos_brain/releases
   - [ ] A page opens with a list of versions.
4. Look at the **top** of the list. That is the newest version.
   - [ ] The top one is marked **Latest**.
5. In that top version, scroll down to **Assets** and click it if it is closed.
   - [ ] You see a file called **`GrowMos-Setup-<version>.exe`**, for example `GrowMos-Setup-0.1.1.exe`.
   - [ ] You can ignore the other files there (**.blockmap**, **latest.yml**, **Source code**). GrowMos uses them for updates.
6. Click that file name.
   - [ ] The download starts.
7. Your browser may say the file **isn't commonly downloaded** or may block it. This is expected in testing. Keep the file:
   - In **Edge**: click the **"…"** next to the file, then **Keep**. If asked again, click **Keep anyway**.
   - In **Chrome**: click **Keep**.
   - [ ] The file is downloaded. Find it in your **Downloads** folder.

## Part C: Install

8. Double-click `GrowMos-Setup-<version>.exe`.
9. If a blue window says **Windows protected your PC**:
   - This appears because GrowMos is not signed yet. That is normal during testing.
   - Click **More info**.
   - Click **Run anyway**.
   - [ ] If you don't see **Run anyway**, you didn't click **More info** yet.
10. Wait. The installer does everything by itself. It asks you no questions.
    - [ ] After a short time, GrowMos opens on its own.
    - [ ] There is a **GrowMos** shortcut on your Desktop.
    - [ ] There is a **GrowMos** entry in the Start menu.

## Part D: First start

11. Look at the status in the dark bar at the top of the GrowMos window.
    - [ ] It shows **Setting up …%** and the number goes up. This is a one-time download. It needs internet.
    - [ ] After a minute or two it shows **Search ready**.
12. Click **Settings** in the left menu.
    - [ ] You see **App version**.
13. **Write down the App version** (for example `0.1.1`). You need it later.

## Part E: Closing and quitting

14. Close the GrowMos window with the **X** at the top right.
    - [ ] The window disappears. GrowMos is still running as a small icon near the clock (bottom right; you may need to click **^**).
15. Right-click that icon and click **Quit GrowMos**.
    - [ ] The icon is gone. GrowMos is fully closed.
16. Open GrowMos again from the **Start menu** or the **Desktop** shortcut.
    - [ ] It opens. **Search ready** shows quickly this time.

## Part F: Getting an update

> **Version 0.1.2 can't update itself** (a bug, fixed in the next version). If you have 0.1.2, install the next version once by hand (Parts B and C). From then on updates arrive by themselves.

You don't have to do anything to get updates. GrowMos checks for a new version when it starts and then every hour. It downloads quietly in the background.

For this test, the owner will tell you when a new version has been published.

17. When the owner says a new version is out, fully quit GrowMos (as in step 15), then open it again. This makes it check sooner.
18. Keep GrowMos open and wait a few minutes.
    - [ ] A button **Restart to update** appears in the dark bar at the top.
19. Click **Restart to update**.
    - [ ] GrowMos closes and opens again by itself.
20. Click **Settings**.
    - [ ] **App version** is **higher** than the number you wrote down in step 13.
21. Click **Knowledge** and look at your entries.
    - [ ] Everything you added before is still there.

If you ignore the **Restart to update** button, nothing bad happens. The update installs the next time GrowMos is fully quit.

## Part G: Uninstall (only when you are asked to)

22. Open Windows **Settings**, then **Apps**, then **Installed apps**.
23. Find **GrowMos**, click the **"…"** next to it, then **Uninstall**.
    - [ ] GrowMos is removed. The shortcuts are gone.
    - [ ] Your knowledge is kept on the PC. If you install GrowMos again, it will still be there.

---

## If something goes wrong

- **No Restart to update button after a long time:** fully quit GrowMos (step 15), open it again, and wait a few minutes.
- **No Run anyway button:** click **More info** first.
- **The download is blocked or missing:** click **Keep** in your browser (step 7).

## What is NOT in this version yet

- A signed installer. Windows will show the warning in step 9 until then.
- Sign-in and copying your knowledge to the GrowMos server
- Agents, tasks, the master agent chat and approvals

## Reporting a problem

Send:
1. the **step number**
2. **what you expected** and **what you saw**
3. a **screenshot** (press **Win + Shift + S**, drag over the problem, then paste it into your message)
4. the **App version** (Settings, **App version**), if GrowMos opened
