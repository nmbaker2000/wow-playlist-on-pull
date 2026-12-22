# WoW Pull Playlist Instructions

Use this walkthrough after installing WoW Pull Playlist or when setting up a new raid-night music profile.

## 1. Start Listening

Enable combat logging in World of Warcraft:

```text
/combatlog
```

Open WoW Pull Playlist. The big button on the left always does the next thing you need: it takes you to **Setup** to choose your combat log (a file that starts with `WoWCombatLog`), then to the default song, then becomes **Start listening**. Click it before the next boss pull.

You only choose the combat log once. The game starts a new file each session, and the app moves to the newest one in the same folder by itself, even if the old one was archived.

The record shows the state at a glance: grey light when the app is off, red light and the needle ready when it is listening, and turning under bright red light while a pull is playing.

![Setlist while listening for a pull](images/dashboard.png)

## 2. Choose Where Music Comes From

Every song on the setlist can come from YouTube, your own files, a music app such as Spotify or Apple Music, or a radio or audio link. You can use manual YouTube URLs without OAuth, connect a YouTube playlist library to choose account playlists, or use local media files and folders.

For a music app, play something in it once and pause it with your raid music queued. The pull resumes it and the end of the pull pauses it.

For dependable ad-free YouTube playback, sign in with a YouTube Premium account under **YouTube** in **Setup**.

![Setup page](images/playlist-providers.png)

## 3. Give Bosses Their Own Songs

Click a boss on the **Setlist** to pick its song. Every live Midnight raid boss is listed. Use **Add a boss** for any other. A boss without its own song plays the **Default song**. Bosses from older expansions are not listed, but songs you saved for them still play. Your own files can be individual files, folders, or both, and you can name them as a playlist. Changes save as you make them.

![Choosing a song for a boss](images/boss-cues.png)

Each of your own files shows a waveform once the app has listened to it. The red line is where the song starts on a pull, which is the drop unless you drag it. **Reset** goes back to the drop, and **Test** plays the song the way a pull would. Press the same button again to hear how it ends.

### Share them with your guild

Click **Share or load a setlist** on the Setlist page. It lists your raid songs, the songs for after a fight and your Mythic+ songs. Untick anything you want to keep to yourself, then choose **Copy for Discord** or **Save as file**.

To load a setlist, paste the whole message, or open the file, on the same page. Use **Try it** to hear a song first. Bosses that already have a song keep it unless you tick them. Songs marked **Pick yours** on the Setlist, Moments or Keys page are files your guildmate could not send, so pick your own copy. **Undo** takes the last setlist back.

## 4. Start The Pull

Leave the app listening during the raid. When the app sees a pull start in the combat log, it opens the player window and starts the matching song. Use **Test song** before raid to check the default song and the volume, or on a boss to check its own song.

Under **The pull** in **Setup** you can turn off starting at the drop, choose how the music ends, and keep the player window hidden.

## 5. Add Music To Mythic+

Open **Keys** to pick songs for a Mythic+ key: one for the run, one for bosses, and one each for finishing in time and over time. Below them, every dungeon and boss of the season can have its own. **Rehearse** plays a whole made-up key in half a minute.

Listening works the same way as for raids: turn on combat logging and click **Start listening** before the key starts. If you abandon a key, click **Stop song**, because the game does not log it.

![Songs for a Mythic+ key](images/keys.png)

## 6. Look Back At The Night

Every pull you listen for is saved on your computer and shown under **Recap**. The record on the left becomes the night: each band is one pull, from the rim inwards, as wide as the pull was long. Red bands are kills. Point at a bar next to a boss to light up its band.

**Copy image** puts a picture of the night on the clipboard, ready to paste into Discord. **Save image** writes it to a file. Fill in your guild's name to put it on the record's label.

**Read past combat logs** fills in raids from before you had the app. You can choose several log files at once, and pulls that are already saved are skipped. A combat log does not know what music was playing, so those pulls have no song.

![Recap of a raid night](images/raid-recap.png)
