# GrowMos

An AI agent team for solo owners. Everything runs on the owner's Windows PC; a small server
(Vercel + Neon) only keeps a backup copy of the knowledge base.

## Status

| Milestone | State |
| --- | --- |
| 1. App shell + local knowledge base (tables, entries, versions, smart search) | **done** |
| 2. Sign-in + knowledge sync to Vercel / Neon | next |
| 3. Installer + automatic updates from GitHub | next |
| Later | profile interview, master agent, agents, tasks, approvals |

## Layout

```
apps/desktop        Electron app
  src/main          app window, tray, start-up
  src/main/engine   local database (SQLite), knowledge store, embeddings, IPC
  src/preload       the bridge the screens use (window.growmos)
  src/renderer      screens: React + Fluent UI
  e2e/smoke.mjs     clicks through the built app like a user
packages/shared     types shared by the engine and the screens
docs/testing        step-by-step test guides for non-technical testers
```

## Commands (from this folder)

```bash
npm install          # once
npm run dev          # run with live reload
npm start            # build and run
npm test             # unit tests
npm run test:e2e     # build, then click through the app (downloads the search model on first run)
npm run typecheck
```

Non-technical testers: double-click `start-growmos.cmd` and follow `docs/testing/`.

## Technical notes

- **Database:** Node's built-in SQLite (`node:sqlite`), so there is no native module to rebuild for Electron.
- **Embeddings:** `Xenova/multilingual-e5-small` (384 dimensions, handles Bangla), run locally with
  Transformers.js and downloaded once into the data folder. Every PC must use the same model; changing it
  re-embeds everything automatically.
- **Search:** blends meaning (cosine similarity) with word matches. e5 scores fall in a narrow band, so a
  meaning match must be within 0.03 of the best match and above 0.80. `scripts/check-embeddings.mjs`
  prints real scores for tuning.
- **Data:** `%APPDATA%\GrowMos` (database, model); agent files in `Documents\GrowMos`.
- **Tests:** `GROWMOS_DATA_DIR`, `GROWMOS_FILES_DIR` and `GROWMOS_MODEL_DIR` point the app at throwaway folders.
