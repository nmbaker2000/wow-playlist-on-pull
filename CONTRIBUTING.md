# Contributing

Thanks for taking the time to improve WoW Pull Playlist.

## Setup

Use Node.js 22 or newer.

```powershell
npm ci
npm run dev
```

## Checks

Run these before opening a pull request:

```powershell
npm run typecheck
npm run test
npm run smoke:raid
```

`npm run smoke:raid` opens the app and plays made-up raids to it. To hear a raid you recorded, use `npm run replay`, which writes a combat log into a folder with its original timing. Run it without arguments to see how.

Never commit lines from a real combat log, because they name other players. Build made-up ones with `scripts/replay/madeUpLog.mjs`.

For a local Windows installer build:

```powershell
npm run dist:win
```

The installer is written to `release/`.

## Project Notes

- Main-process Electron code lives under `src/main`.
- Renderer code lives under `src/renderer`.
- Playlist providers live under `src/main/playlistProviders`.
- Combat-log discovery and pull detection should stay independent from playback providers.
- Local media support should keep using file URLs produced by `localMediaResolver`.
- YouTube browser behavior should keep privacy and navigation guardrails in `youtubeSessionPrivacy`.

## Pull Requests

Keep changes focused. Include tests for behavior changes, especially pull detection, settings migration, playlist provider behavior, and local media resolution.

For documentation changes, check that install instructions match the current scripts and release workflow.
