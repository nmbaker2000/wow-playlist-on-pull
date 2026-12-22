/* The Keys page, and what the record shows during a Mythic+ key. Loads before renderer.ts and shares its helpers. */

type KeySongs = import("../main/keys/keySongs").KeySongs;
type KeyMusicState = import("../main/keys/keyMusic").KeyMusicState;
type Dungeon = import("../main/keys/dungeons").Dungeon;

interface KeySongOptions {
  id: string;
  title: string;
  about?: string;
  emptyText: string;
  selection: PlaylistSelection;
  intro?: HTMLElement[];
  onChange: (selection: PlaylistSelection) => void;
}

const keySongList = getMomentElement("#keySongs");
const dungeonList = getMomentElement("#dungeons");
const keyNote = getMomentElement("#keyNote");
const rehearseKeyButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-rehearse-key]"));

const KEY_SONG_LENGTH_CHOICES: Array<[seconds: number, text: string]> = [
  ...SONG_LENGTH_CHOICES.filter(([seconds]) => seconds > 0),
  [0, "Until the next key"]
];

let keySongs: KeySongs | null = null;
let dungeons: Dungeon[] = [];
let runningKey: KeyMusicState | null = null;
let keySaveTimer: number | undefined;

async function loadKeys(): Promise<void> {
  const api = window.wowPullPlaylist.keyMusic;
  api.onState(showKey);
  rehearseKeyButtons.forEach((button) => {
    button.addEventListener("click", () => void rehearseKey(button.dataset.rehearseKey as "timed" | "overtime"));
  });

  const loaded = await api.get();
  keySongs = loaded.songs;
  dungeons = loaded.dungeons;
  showKey(loaded.state);
  renderKeySongs();
}

/* Page */

function renderKeySongs(): void {
  const songs = keySongs;
  if (!songs) {
    return;
  }

  keySongList.replaceChildren(
    createKeySongRow({
      id: "run",
      title: "The run",
      about: "Plays for the whole key and waits while a boss song plays.",
      emptyText: "Silence",
      selection: songs.run,
      onChange: (selection) => {
        songs.run = selection;
      }
    }),
    createKeySongRow({
      id: "boss",
      title: "Every boss",
      about: "Plays from the pull until the boss dies or the group does.",
      emptyText: "The run plays on",
      selection: songs.boss,
      onChange: (selection) => {
        songs.boss = selection;
      }
    }),
    createResultRow("timed", "In time", "Plays when the key is finished before the timer runs out."),
    createResultRow("overtime", "Over time", "Plays when the key is finished too late.")
  );

  dungeonList.replaceChildren(
    ...dungeons.map((dungeon) => {
      const section = createRaidSection(dungeon.name, `${dungeon.timerMinutes} minutes`, []);
      section.append(
        createKeySongRow({
          id: `dungeon-${dungeon.challengeId}`,
          title: "The run",
          emptyText: "Default",
          selection: songs.dungeons[dungeon.challengeId] ?? createEmptySelection("youtube", false),
          onChange: (selection) => {
            songs.dungeons[dungeon.challengeId] = selection;
          }
        }),
        ...dungeon.bosses.map((boss) =>
          createKeySongRow({
            id: `dungeon-boss-${boss.encounterId}`,
            title: boss.name,
            emptyText: "Default",
            selection: songs.bosses[boss.encounterId] ?? createEmptySelection("youtube", false),
            onChange: (selection) => {
              songs.bosses[boss.encounterId] = selection;
            }
          })
        )
      );
      return section;
    })
  );
  updateKeyRows();
}

function createResultRow(result: "timed" | "overtime", title: string, about: string): HTMLElement {
  const ending = (keySongs as KeySongs)[result];
  return createKeySongRow({
    id: result,
    title,
    about,
    emptyText: "Silence",
    selection: ending.selection,
    intro: [createLengthPicker(KEY_SONG_LENGTH_CHOICES, ending, scheduleKeySave)],
    onChange: (selection) => {
      ending.selection = selection;
    }
  });
}

function createKeySongRow(options: KeySongOptions): HTMLElement {
  const cue = createCue({
    id: `key-${options.id}`,
    encounterName: options.title,
    listed: true,
    selection: options.selection
  });
  const change = () => {
    options.onChange(cue.selection);
    scheduleKeySave();
  };
  return createCueRow(cue, {
    emptyText: options.emptyText,
    intro: [...(options.about ? [createHint(options.about)] : []), ...(options.intro ?? [])],
    actions: [createRehearseButton(cue.id, "Test song", () => cue.selection, showKeyError)],
    onChange: change,
    onClear: () => {
      change();
      renderKeySongs();
    }
  });
}

async function rehearseKey(result: "timed" | "overtime"): Promise<void> {
  try {
    keyNote.textContent = "";
    await saveKeySongs();
    // A dungeon with its own songs has the most to show.
    const dungeon = dungeons.find(({ challengeId, bosses }) =>
      [keySongs?.dungeons[challengeId], ...bosses.map((boss) => keySongs?.bosses[boss.encounterId])].some(
        (selection) => selection && hasConfiguredPlaylistSelection(selection)
      )
    );
    await window.wowPullPlaylist.keyMusic.rehearse((dungeon ?? dungeons[0]).challengeId, result);
  } catch (error) {
    showKeyError(error);
  }
}

function scheduleKeySave(): void {
  window.clearTimeout(keySaveTimer);
  keySaveTimer = window.setTimeout(() => {
    void saveKeySongs().catch(() => undefined);
  }, SAVE_DELAY_MS);
}

async function saveKeySongs(): Promise<void> {
  window.clearTimeout(keySaveTimer);
  if (!keySongs) {
    return;
  }
  try {
    await window.wowPullPlaylist.keyMusic.save(keySongs);
    setSaveNote("Saved", false);
  } catch (error) {
    const message = `Not saved: ${getErrorMessage(error)}`;
    setSaveNote(message, true);
    throw new Error(message);
  }
}

function showKeyError(error: unknown): void {
  keyNote.textContent = getErrorMessage(error);
}

/* Stage */

function hasKeySongs(): boolean {
  return (
    keySongs !== null &&
    [
      keySongs.run,
      keySongs.boss,
      keySongs.timed.selection,
      keySongs.overtime.selection,
      ...Object.values(keySongs.dungeons),
      ...Object.values(keySongs.bosses)
    ].some(hasConfiguredPlaylistSelection)
  );
}

function isKeyOn(): boolean {
  return runningKey !== null && runningKey.phase !== "idle";
}

function showKey(state: KeyMusicState): void {
  runningKey = state;
  rehearseKeyButtons.forEach((button) => {
    button.disabled = isKeyOn();
  });
  updateStage();
}

/** Marks the rows whose songs belong to this part of the key. */
function updateKeyRows(): void {
  const { phase, bossId, challengeId, result, song } = runningKey ?? { phase: "idle" };
  const ids =
    phase === "boss"
      ? [`dungeon-boss-${bossId}`, "boss", `dungeon-${challengeId}`, "run"]
      : phase === "run"
        ? [`dungeon-${challengeId}`, "run"]
        : phase === "finished" && result
          ? [result]
          : [];
  const rows = [keySongList, dungeonList].flatMap((list) => Array.from(list.querySelectorAll<HTMLElement>(".cue")));
  const playing =
    song &&
    ids
      .map((id) => rows.find((row) => row.dataset.cueId === `key-${id}`))
      .find((row) => row?.dataset.empty === "false");
  rows.forEach((row) => {
    row.dataset.playing = String(row === playing);
  });
}

/** Runs last, because a key that is on is the newest thing that happened. */
function updateKeyStage(): void {
  updateKeyRows();
  const key = runningKey;
  if (!key || key.phase === "idle") {
    return;
  }

  const { dataset } = document.body;
  delete dataset.moment;
  document.body.style.removeProperty("--fight");
  dataset.mood = key.song ? "playing" : "ready";
  stopSongButton.hidden = !(key.song || key.rehearsal);
  testButton.hidden = !stopSongButton.hidden;
  stopSongButton.textContent = key.rehearsal ? "End rehearsal" : "Stop song";

  const name = `${key.dungeonName}${key.level ? ` +${key.level}` : ""}`;
  const playing = key.song ? `Playing ${getSongName(key.song)}` : "No song is playing.";
  if (key.phase === "finished") {
    if (key.result) {
      // Finishing in time lights the record like a kill, and finishing late dims it like a wipe.
      dataset.moment = key.result === "timed" ? "kill" : "wipe";
    }
    stageTitle.textContent = key.result === "timed" ? "In time" : key.result ? "Over time" : "Key finished";
    const margin = `${formatFightLength(Math.abs(key.marginMs))} ${key.result === "timed" ? "to spare" : "too late"}`;
    stageCopy.textContent = `${name}, ${key.result ? margin : formatFightLength(key.durationMs)}.${key.song ? ` ${playing}` : ""}`;
  } else if (key.phase === "boss") {
    stageTitle.textContent = key.bossName;
    stageCopy.textContent = `${name}. ${playing}`;
  } else {
    stageTitle.textContent = name;
    stageCopy.textContent = key.phase === "away" ? "The song waits until you are back in the dungeon." : playing;
  }
  stageTitle.classList.toggle("long", (stageTitle.textContent ?? "").length > 18);
}
