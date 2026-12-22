/* The Moments page, and what the record shows during a fight. Loads before renderer.ts and shares its helpers. */

type FightMomentId = "bloodlust" | "finalPush" | "kill" | "wipe";
type FightMoments = import("../main/fightMoments").FightMoments;
type FightMusicState = import("../main/fightMusic").FightMusicState;

interface MomentOptions {
  id: FightMomentId;
  title: () => string;
  about: string;
  /** Shown while the moment has no song. */
  emptyText: string;
}

const momentList = getMomentElement("#momentList");
const momentNote = getMomentElement("#momentNote");
const stopSongButton = getMomentElement("#stopSong") as HTMLButtonElement;
const rehearseButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-rehearse-fight]"));

const FINAL_PUSH_CHOICES = [5, 10, 15, 20, 30];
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
  {
    id: "bloodlust",
    title: () => "Bloodlust",
    about: "Plays for the 40 seconds Bloodlust lasts, then the pull song picks up where it was. Heroism, Time Warp, drums and the rest count too.",
    emptyText: "Pull song plays on"
  },
  {
    id: "finalPush",
    title: () => `Last ${moments?.finalPush.healthPercent ?? 10}%`,
    about: "Plays when the boss is nearly dead, until the fight ends. Needs Advanced Combat Logging, in the game under Options, System, Network.",
    emptyText: "Pull song plays on"
  },
  {
    id: "kill",
    title: () => "Boss kill",
    about: "Plays when the boss dies.",
    emptyText: "Silence"
  },
  {
    id: "wipe",
    title: () => "Wipe",
    about: "Plays when the raid dies. Pulls under 15 seconds are treated as resets and stay quiet.",
    emptyText: "Silence"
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
    encounterName: options.title(),
    listed: true,
    selection: moment.selection
  });
  const tryButton = createButton("Try it", () => void tryMoment(options.id));
  tryButton.dataset.tryMoment = options.id;
  return createCueRow(cue, {
    emptyText: options.emptyText,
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
  if (!moments || options.id === "bloodlust") {
    return [about];
  }

  if (options.id === "finalPush") {
    const { finalPush } = moments;
    const choices = FINAL_PUSH_CHOICES.map((percent): [number, string] => [percent, `${percent}% health`]);
    return [
      about,
      createNumberPicker("Starts at", choices, finalPush.healthPercent, (percent) => {
        finalPush.healthPercent = percent;
        renderMoments();
        scheduleMomentSave();
      })
    ];
  }

  const moment = moments[options.id];
  return [
    about,
    createNumberPicker("Stops after", SONG_LENGTH_CHOICES, moment.seconds, (seconds) => {
      moment.seconds = seconds;
      scheduleMomentSave();
    })
  ];
}

function createNumberPicker(
  text: string,
  choices: Array<[value: number, text: string]>,
  value: number,
  onPick: (value: number) => void
): HTMLElement {
  const picker = document.createElement("select");
  choices.forEach(([choice, name]) => picker.append(new Option(name, String(choice))));
  picker.value = String(value);
  picker.addEventListener("change", () => {
    onPick(Number(picker.value));
  });
  return createLabel(text, picker);
}

function updateTryButtons(): void {
  momentList.querySelectorAll<HTMLButtonElement>("[data-try-moment]").forEach((button) => {
    const id = button.dataset.tryMoment as FightMomentId;
    button.textContent = fight?.preview === id ? "Stop" : "Try it";
    button.disabled = !moments || !hasConfiguredPlaylistSelection(moments[id].selection);
  });
}

async function tryMoment(id: FightMomentId): Promise<void> {
  try {
    if (fight?.preview === id) {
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
  const isMomentSong = fight !== null && fight.cue !== "none" && fight.cue !== "pull";
  delete dataset.moment;
  style.removeProperty("--fight");
  stopSongButton.hidden = !fight || !(isMomentSong || fight.rehearsal);
  // A narrow window has room for two buttons.
  testButton.hidden = !stopSongButton.hidden;
  stopSongButton.textContent = fight?.rehearsal ? "End rehearsal" : "Stop song";
  if (!fight || !(fight.phase !== "idle" || fight.preview || fight.rehearsal)) {
    return;
  }

  if (fight.preview) {
    dataset.mood = "playing";
    dataset.moment = fight.preview;
    stageTitle.textContent = MOMENTS.find((moment) => moment.id === fight?.preview)?.title() ?? "";
    stageCopy.textContent = `Trying out ${getMomentSong(fight.preview)}`;
  } else if (fight.phase === "idle") {
    stageTitle.textContent = "Rehearsal";
    stageCopy.textContent = "Loading your songs.";
  } else if (fight.phase === "live") {
    dataset.mood = "playing";
    if (fight.bloodlust) {
      dataset.moment = "bloodlust";
    } else if (fight.cue === "finalPush") {
      dataset.moment = "finalPush";
    }
    if (fight.healthPercent !== null) {
      style.setProperty("--fight", String(1 - fight.healthPercent / 100));
    }
    stageTitle.textContent = fight.encounterName || "Boss pull";
    const health = fight.healthPercent === null ? "" : `${Math.ceil(fight.healthPercent)}% left. `;
    stageCopy.textContent = `${fight.bloodlust ? "Bloodlust. " : ""}${health}Playing ${getFightSong(fight)}`;
  } else if (fight.phase === "ended" && fight.outcome) {
    dataset.mood = isMomentSong ? "playing" : "ready";
    dataset.moment = fight.outcome;
    style.setProperty("--fight", String(1 - (fight.healthPercent ?? 100) / 100));
    stageTitle.textContent =
      fight.outcome === "kill" ? `${fight.encounterName || "Boss"} is dead` : getWipeTitle(fight.healthPercent);
    const length = `${fight.outcome === "wipe" && fight.encounterName ? `${fight.encounterName}, ` : ""}${formatFightLength(fight.durationMs)}`;
    stageCopy.textContent = isMomentSong
      ? `${length}. Playing ${getMomentSong(fight.outcome)}`
      : `${length}. Music starts on the next boss pull.`;
  }
  stageTitle.classList.toggle("long", (stageTitle.textContent ?? "").length > 18);
}

function getFightSong(state: FightMusicState): string {
  return state.cue === "bloodlust" || state.cue === "finalPush"
    ? getMomentSong(state.cue)
    : getSongName((findLiveCue() ?? defaultCue).selection);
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
