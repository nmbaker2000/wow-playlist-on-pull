/* The Moments page, and what the record shows during a fight. Loads before renderer.ts and shares its helpers. */

type FightMomentId = "kill" | "wipe";
type FightMoments = import("../main/fightMoments").FightMoments;
type FightMusicState = import("../main/fightMusic").FightMusicState;

interface MomentOptions {
  id: FightMomentId;
  title: string;
  about: string;
}

const momentList = getMomentElement("#momentList");
const momentNote = getMomentElement("#momentNote");
const stopSongButton = getMomentElement("#stopSong") as HTMLButtonElement;
const rehearseButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-rehearse-fight]"));

const SONG_LENGTH_CHOICES: Array<[seconds: number, text: string]> = [
  [15, "15 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [180, "3 minutes"],
  [0, "Until the next pull"]
];

let moments: FightMoments | null = null;
let fight: FightMusicState | null = null;
let momentSaveTimer: number | undefined;

const MOMENTS: MomentOptions[] = [
  { id: "kill", title: "Boss kill", about: "Plays when the boss dies." },
  {
    id: "wipe",
    title: "Wipe",
    about: "Plays when the raid dies. Pulls under 15 seconds are treated as resets and stay quiet."
  }
];

async function loadMoments(): Promise<void> {
  const api = window.wowPullPlaylist.fightMusic;
  api.onState(showFight);
  stopSongButton.addEventListener("click", () => {
    if (isKeyOn()) {
      void window.wowPullPlaylist.keyMusic.stopSong().catch(showKeyError);
      return;
    }
    void (fight?.rehearsal ? api.stopRehearsal() : api.stopSong()).catch(showMomentError);
  });
  rehearseButtons.forEach((button) => {
    button.addEventListener("click", () => void rehearse(button.dataset.rehearseFight as "kill" | "wipe"));
  });

  const loaded = await api.get();
  moments = loaded.moments;
  showFight(loaded.state);
  renderMoments();
}

function getMomentElement(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

/* Page */

function renderMoments(): void {
  if (!moments) {
    return;
  }
  momentList.replaceChildren(...MOMENTS.map(createMomentRow));
  updateTryButtons();
}

function createMomentRow(options: MomentOptions): HTMLElement {
  const moment = (moments as FightMoments)[options.id];
  const cue = createCue({
    id: `moment-${options.id}`,
    encounterName: options.title,
    listed: true,
    selection: moment.selection
  });
  const tryButton = createButton("Try it", () => void tryMoment(options.id));
  tryButton.dataset.tryMoment = options.id;
  return createCueRow(cue, {
    emptyText: "Silence",
    intro: createMomentIntro(options),
    actions: [tryButton],
    onChange: () => {
      moment.selection = cue.selection;
      updateTryButtons();
      scheduleMomentSave();
    },
    onClear: () => {
      moment.selection = cue.selection;
      renderMoments();
      scheduleMomentSave();
    }
  });
}

function createMomentIntro(options: MomentOptions): HTMLElement[] {
  const about = document.createElement("p");
  about.className = "muted";
  about.textContent = options.about;
  const moment = (moments as FightMoments)[options.id];
  return [about, createLengthPicker(SONG_LENGTH_CHOICES, moment, scheduleMomentSave)];
}

function createLengthPicker(
  choices: Array<[seconds: number, text: string]>,
  moment: FightMoments[FightMomentId],
  save: () => void
): HTMLElement {
  const picker = document.createElement("select");
  choices.forEach(([seconds, name]) => picker.append(new Option(name, String(seconds))));
  picker.value = String(moment.seconds);
  picker.addEventListener("change", () => {
    moment.seconds = Number(picker.value);
    save();
  });
  return createLabel("Stops after", picker);
}

function updateTryButtons(): void {
  momentList.querySelectorAll<HTMLButtonElement>("[data-try-moment]").forEach((button) => {
    const id = button.dataset.tryMoment as FightMomentId;
    button.textContent = (fight?.isPreview && fight.cue === id) ? "Stop" : "Try it";
    button.disabled = !moments || !hasConfiguredPlaylistSelection(moments[id].selection);
  });
}

async function tryMoment(id: FightMomentId): Promise<void> {
  try {
    if ((fight?.isPreview && fight.cue === id)) {
      await window.wowPullPlaylist.fightMusic.stopSong();
      return;
    }
    await saveMoments();
    await window.wowPullPlaylist.fightMusic.preview(id);
  } catch (error) {
    showMomentError(error);
  }
}

async function rehearse(outcome: "kill" | "wipe"): Promise<void> {
  try {
    if (!hasConfiguredPlaylistSelection(defaultCue.selection)) {
      throw new Error("Pick a default song on the Setlist first.");
    }
    momentNote.textContent = "";
    await saveSettings();
    await saveMoments();
    await window.wowPullPlaylist.fightMusic.rehearse(outcome);
  } catch (error) {
    showMomentError(error);
  }
}

function scheduleMomentSave(): void {
  window.clearTimeout(momentSaveTimer);
  momentSaveTimer = window.setTimeout(() => {
    void saveMoments().catch(() => undefined);
  }, SAVE_DELAY_MS);
}

async function saveMoments(): Promise<void> {
  window.clearTimeout(momentSaveTimer);
  if (!moments) {
    return;
  }
  try {
    await window.wowPullPlaylist.fightMusic.save(moments);
    setSaveNote("Saved", false);
  } catch (error) {
    const message = `Not saved: ${getErrorMessage(error)}`;
    setSaveNote(message, true);
    throw new Error(message);
  }
}

function showMomentError(error: unknown): void {
  momentNote.textContent = getErrorMessage(error);
}

/* Stage */

function showFight(state: FightMusicState): void {
  fight = state;
  updateTryButtons();
  rehearseButtons.forEach((button) => {
    button.disabled = state.rehearsal || state.phase === "live";
  });
  updateStage();
}

/** Runs after updateStage, and replaces what it wrote when the fight has more to say. */
function updateFightStage(): void {
  const { style, dataset } = document.body;
  delete dataset.moment;
  style.removeProperty("--fight");
  stopSongButton.hidden = !fight || !(fight.cue || fight.rehearsal);
  // A narrow window has room for two buttons.
  testButton.hidden = !stopSongButton.hidden;
  stopSongButton.textContent = fight?.rehearsal ? "End rehearsal" : "Stop song";
  if (!fight) {
    return;
  }

  if (fight.cue && fight.isPreview) {
    dataset.mood = "playing";
    dataset.moment = fight.cue;
    stageTitle.textContent = fight.cue === "kill" ? "Boss kill" : "Wipe";
    stageCopy.textContent = `Trying out ${getMomentSong(fight.cue)}`;
  } else if (fight.outcome) {
    const length = formatFightLength(fight.durationMs);
    dataset.mood = fight.cue ? "playing" : "ready";
    dataset.moment = fight.outcome;
    style.setProperty("--fight", String(1 - (fight.healthPercent ?? 100) / 100));
    stageTitle.textContent =
      fight.outcome === "kill" ? `${fight.encounterName || "Boss"} is dead` : getWipeTitle(fight.healthPercent);
    stageCopy.textContent = [
      fight.outcome === "wipe" && fight.encounterName ? `${fight.encounterName}, ${length}.` : `${length}.`,
      fight.cue ? `Playing ${getMomentSong(fight.cue)}` : "Music starts on the next boss pull."
    ].join(" ");
  } else if (fight.rehearsal) {
    const isLive = fight.phase === "live";
    dataset.mood = isLive ? "playing" : "ready";
    stageTitle.textContent = "Rehearsal";
    stageCopy.textContent = isLive ? `Playing ${getSongName(defaultCue.selection)}` : "Loading your songs.";
  }
  stageTitle.classList.toggle("long", (stageTitle.textContent ?? "").length > 18);
}

function getMomentSong(id: FightMomentId): string {
  return moments ? getSongName(moments[id].selection) : "";
}

function getWipeTitle(healthPercent: number | null): string {
  return healthPercent === null ? "Wipe" : `Wipe at ${Math.ceil(healthPercent)}%`;
}

function formatFightLength(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
