# WoW Pull Playlist

WoW Pull Playlist is a Windows desktop app that starts music when a World of Warcraft combat pull begins.

It watches your active combat log, detects raid pull starts, and plays YouTube, your own audio files, internet radio, or a music app such as Spotify or Apple Music. It is built for players who want boss-specific pull music without running a browser tab by hand.

This project is early but usable. Expect rough edges, especially around unsigned Windows builds and YouTube playback behavior.

![WoW Pull Playlist setlist](docs/images/dashboard.png)

For a screenshot-backed setup walkthrough, see [docs/instructions.md](docs/instructions.md).

## Install on Windows

1. Open the [latest GitHub Release](https://github.com/nmbaker2000/wow-playlist-on-pull/releases).
2. Download the `WoW.Pull.Playlist-Setup-...-x64.exe` installer.
3. Download `SHA256SUMS.txt` from the same release.
4. Optional but recommended: verify the installer hash in PowerShell.

```powershell
Get-FileHash -Algorithm SHA256 ".\WoW*Playlist-Setup-*-x64.exe"
Get-Content ".\SHA256SUMS.txt"
```

The hash from `Get-FileHash` should match the hash listed for the installer in `SHA256SUMS.txt`. Upper and lower case do not matter, and the file name there has spaces where the download has dots.

Releases are currently unsigned, so Windows SmartScreen may warn that the publisher is unknown. That warning is expected and does not by itself mean the installer was changed. Verifying the checksum helps confirm the downloaded file matches the release asset.

## First Run

In World of Warcraft, enable combat logging:

```text
/combatlog
```

Then open WoW Pull Playlist and:

1. In **Setup**, select the active combat log file. It is usually under `World of Warcraft\_retail_\Logs` and starts with `WoWCombatLog`. You only do this once: the game starts a new file each session, and the app moves to the newest one in that folder by itself.
2. In **Setlist**, pick a default song.
3. Optionally give a boss its own song. Every live Midnight raid boss is on the setlist.
4. Optionally pick songs for a boss kill and a wipe in **Moments**.
5. Optionally pick songs for Mythic+ in **Keys**.
6. Click **Start listening** before the pull.

After the raid, **Recap** shows the night: pulls, wipes and kills for each boss, the song that was playing on each kill, and an image to share with your guild.

![Recap of a raid night](docs/images/raid-recap.png)

Supported playback sources:

- YouTube playlist URLs, playlist IDs, and video URLs.
- YouTube account playlists after connecting a YouTube Data API OAuth client in Setup.
- Local audio files or folders with `.mp3`, `.wav`, `.flac`, `.m4a`, `.aac`, `.ogg`, `.oga`, `.opus`, or `.webm` files.
- Spotify, Apple Music, or whichever music app you used last. See [Music apps](#music-apps).
- Internet radio (`.pls`, `.m3u`, or the stream itself) and links straight to an audio file. HLS streams (`.m3u8`) do not play.

What happens around a pull:

- The app listens to your own files ahead of time, finds the drop in each song, and starts there. Open a song on the setlist to see its waveform and drag the start somewhere else. A single YouTube video can start at a time you type in.
- Your own files play at the same loudness, matched to YouTube.
- On a wipe the record slows to a stop, and on a kill the music fades out. You can change this under **The pull** in **Setup**.
- Shuffle remembers what it played across wipes and restarts, so the same song does not open two pulls in a row.
- After a wipe the same boss's song is loaded again right away, so the next pull starts at once.
- The player opens without taking the keyboard from the game, and can stay hidden.

For YouTube playback without ads, sign in with a YouTube Premium account from the YouTube section in Setup. The app reuses that local browser session for playback.

## Music Apps

**Music app** starts music in an app that is already on your computer and pauses it when the pull ends. It uses the same Windows media controls as the play key on a keyboard, so it needs no developer account, key, or sign-in here.

1. Open Spotify, Apple Music, or another music app, and play something once.
2. Pause it with your raid music queued up.
3. In the setlist, open **Default song** or a boss and pick **Music app**.

Spotify can also start a song or album for one boss from its link. Spotify playlist links open without playing, so queue a playlist in Spotify instead. Opening a link may bring Spotify to the front. Resuming the queue does not.

Set the volume in the music app. The volume slider here does not reach it.

The app does not use the Spotify or Apple Music developer APIs. Spotify's [developer policy](https://developer.spotify.com/policy/) does not allow combining Spotify with streams from other services, and playing either service inside this app needs copy protection that Electron does not include.

## Privacy and Local Data

The app stores settings in Electron's app data folder on your computer. YouTube OAuth client credentials are written separately with Electron `safeStorage` when secure storage is available.

Raid history is kept in `raid-history.json` in the same folder. The app never uploads it. A recap image leaves your computer only if you share it yourself.

The embedded YouTube session is local to the app. It can store normal browser session data such as cookies, cache, and sign-in state so YouTube playback can reuse your account.

The YouTube browser session uses `@ghostery/adblocker-electron` with ads-and-tracking filter lists. The app also blocks unexpected permission prompts, downloads, popups, and top-level navigation outside YouTube or Google sign-in pages.

That protection is best effort. It is not a guarantee that YouTube ads will be removed, and YouTube may interrupt playback when it detects request blocking. YouTube Premium is the supported path for dependable no-ad playback.

## Moments

![Songs for a boss kill and a wipe](docs/images/moments.png)

**Boss kill** and **Wipe** play after the fight, for as long as you choose or until the next pull. Wipes under 15 seconds count as resets and stay quiet. A moment with no song stays silent.

**Rehearse** on the same page plays a made-up fight in 20 seconds, so you can hear your songs without the game.

After a wipe the app shows how much health the boss had left. That needs Advanced Combat Logging, which is in the game under Options, System, Network.

Songs cannot follow Bloodlust or boss health. The game writes the start and end of a fight to its log at once, but holds most other lines back until later, so that programs cannot react to a fight while it is going on.

## Keys

![Songs for a Mythic+ key](docs/images/keys.png)

Music for Mythic+, separate from the raid songs. Nothing plays in a key until you pick a song here.

- **The run** plays from the start of the key to its end. Each dungeon can have its own.
- **Every boss** interrupts the run, which then carries on from where it was. Each boss can have its own song.
- **In time** and **Over time** play when the key is finished, depending on the timer.

**Rehearse** plays a made-up key in half a minute, so you can hear your songs without the game.

Limits:

- The game does not log that a key was abandoned. The song ends when you have been out of the dungeon for ten minutes, on a raid pull, or when you click **Stop song**. The log can also be minutes late to say that you left.
- The song starts with the countdown, about ten seconds before the timer.
- Key songs cannot use a music app.
- When a key song cannot be played, the next best one takes over: the general boss song, then the run.
- The dungeons are those of Midnight season 2. In other dungeons the general songs still play, but the app does not know the timer, so no finish song plays.

## Sharing A Setlist

**Share or load a setlist**, on the Setlist page, turns your songs into a message for Discord or a small file. A guildmate pastes it in the same place, and hears the same songs on the same bosses and in the same Mythic+ dungeons, from their own combat log.

- You tick what to share. The message holds boss and dungeon names, song names, and links to YouTube, Spotify and public radio. It never holds file paths, folder names, accounts or sign-in data.
- Your own files cannot travel. Your guildmate sees the song's name where it belongs and picks their own copy. Personal YouTube lists, and radio links that hold a key or a password, also stay with you.
- Loading shows every song first. Songs that would replace yours start unticked, and **Undo** puts your old songs back, also after a restart.

Nothing is uploaded: the setlist is inside the message itself. Only the songs you choose are saved, and the app refuses codes with anything else in them, such as links to devices on your home network.

## Developing

Use Node.js 22.12 or newer.

```powershell
npm ci
npm run dev
```

Useful commands:

```powershell
npm run typecheck
npm run test
npm run build
npm run dist:win
```

`npm run dist:win` writes the Windows installer to `release/`.

These run the real app with made-up combat logs.

- `npm run smoke:raid` plays raids to it: kills, wipes, a missing end, a new log file and an archived one.
- `npm run smoke:night` turns every feature on at once and checks which songs can be heard.
- `npm run smoke:keys` plays Mythic+ keys to it, with the lines of each fight held back until its end, as the game does.
- `npm run smoke:pulls` checks what the player does on wipes, kills and quick repulls. It takes about three minutes.
- `npm run smoke:trouble` breaks things around the app: crashed pages, missing songs, a dead radio connection, a lost log folder and damaged settings.
- `npm run smoke:long` plays a night with a very large log and watches speed and memory.
- `npm run smoke:sharing` shares a setlist from one copy of the app, loads it in another and pulls bosses there.
- `npm run smoke:sources` uses stand-ins for a radio station and Spotify.

Playlist providers live under `src/main/playlistProviders`. The current providers are YouTube, local media, music apps, and radio or audio links. Combat-log detection and playlist selection are kept separate so new providers can be added without changing pull detection.

The music for a pull runs through three files in `src/main`: `pullWatcher.ts` follows the combat log, `pullPlayer.ts` keeps the player and its state, and `songLoader.ts` puts songs into a player window. `main.ts` connects everything and answers the window.

Each page of the window has its own script in `src/renderer`. They share one global scope and load in the order that `index.html` lists them; `renderer.ts` starts the window.

Moments start in `src/main/fightMusic.ts`: `fightTracker.ts` reads the log, `fightDirector.ts` picks the song and `momentPlayer.ts` plays it.

Mythic+ is under `src/main/keys`. Update `dungeons.ts` when a new season starts.

To regenerate the README and instructions screenshots after UI changes:

```powershell
npm run build
.\node_modules\.bin\electron.cmd scripts\capture-readme-screenshots.cjs
```

## Releases

The Windows release workflow builds an NSIS installer and a `SHA256SUMS.txt` checksum file. Tag builds also publish those files to GitHub Releases.

Releases are currently unsigned. The workflow signs the installer only when a signing certificate is configured. Build, publishing, and signing details are in [docs/windows-release-signing.md](docs/windows-release-signing.md).

## Contributing

Bug reports and feature requests are welcome. Use the issue templates so reports include enough detail to reproduce the problem.

Before opening a pull request, run:

```powershell
npm run typecheck
npm run test
```

## License

MIT. See [LICENSE](LICENSE).
