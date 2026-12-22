/* The left side: the record, the main button, the volume and the status line. */

const stageTitle = getElement<HTMLElement>("#stageTitle");
const stageCopy = getElement<HTMLElement>("#stageCopy");
const listenButton = getElement<HTMLButtonElement>("#listen");
const testButton = getElement<HTMLButtonElement>("#testPlaylist");
const playbackVolumeInput = getElement<HTMLInputElement>("#playbackVolume");
const playbackVolumeValue = getElement<HTMLOutputElement>("#playbackVolumeValue");
const statusText = getElement<HTMLElement>("#statusText");
let isWatching = false;
let livePull: EncounterInfo | null = null;

/** The main button always does the next thing needed to get music on the pull. */
async function takeNextStep(): Promise<void> {
  if (isWatching) {
    await stopWatching();
  } else if (!logPathInput.value) {
    showView("setup");
    selectLogButton.focus();
  } else if (!hasConfiguredPlaylistSelection(defaultCue.selection)) {
    showView("setlist");
    openCue(DEFAULT_CUE_ID);
  } else {
    await startWatching();
  }
}

function updateStage(): void {
  const isLive = isWatching && livePull !== null;
  document.body.dataset.mood = isLive ? "playing" : isWatching ? "ready" : "off";

  if (isLive) {
    const cue = findLiveCue() ?? defaultCue;
    stageTitle.textContent = livePull?.encounterName || "Boss pull";
    stageCopy.textContent = `Playing ${getSongName(cue.selection)}`;
    listenButton.textContent = "Stop listening";
  } else if (isWatching) {
    stageTitle.textContent = "Listening";
    stageCopy.textContent = `Music starts on the next boss pull${hasKeySongs() ? " or key" : ""}.`;
    listenButton.textContent = "Stop listening";
  } else {
    stageTitle.textContent = "Not listening";
    if (!logPathInput.value) {
      stageCopy.textContent = "Choose your combat log to get started.";
      listenButton.textContent = "Choose combat log";
    } else if (!hasConfiguredPlaylistSelection(defaultCue.selection)) {
      stageCopy.textContent = "Pick a default song to play on every pull.";
      listenButton.textContent = "Pick a song";
    } else {
      stageCopy.textContent = "Start before the next pull.";
      listenButton.textContent = "Start listening";
    }
  }
  stageTitle.classList.toggle("long", (stageTitle.textContent ?? "").length > 18);

  const liveId = isLive ? (findLiveCue() ?? defaultCue).id : null;
  setlist.querySelectorAll<HTMLElement>(".cue").forEach((row) => {
    row.dataset.playing = String(row.dataset.cueId === liveId);
  });
  updateFightStage();
  updateKeyStage();
}

/** The boss cue that the main process picks for the current pull: by ID first, then by name. */
function findLiveCue(): Cue | undefined {
  const pull = livePull;
  if (!pull) {
    return undefined;
  }
  const playable = [...bossCues, ...olderCues].filter((cue) => hasConfiguredPlaylistSelection(cue.selection));
  return (
    playable.find((cue) => pull.encounterId && cue.encounterId === pull.encounterId) ??
    playable.find((cue) => pull.encounterName && isSameName(cue.encounterName, pull.encounterName))
  );
}

async function startWatching(): Promise<void> {
  try {
    await saveSettings();
    await window.wowPullPlaylist.startWatching();
    isWatching = true;
    livePull = null;
    setStatus("");
    updateStage();
  } catch (error) {
    showError(error);
  }
}

async function stopWatching(): Promise<void> {
  try {
    await window.wowPullPlaylist.stopWatching();
    isWatching = false;
    livePull = null;
    setStatus("");
    updateStage();
  } catch (error) {
    showError(error);
  }
}

async function testPlaylist(): Promise<void> {
  try {
    await saveSettings();
    await toggleRehearsal(DEFAULT_CUE_ID, defaultCue.selection);
  } catch (error) {
    showError(error);
  }
}

function changePlaybackVolume(): void {
  updatePlaybackVolumeValue();
  void window.wowPullPlaylist.setPlaybackVolume(getPlaybackVolume()).catch(showError);
}

function getPlaybackVolume(): number {
  return normalizeVolume(Number(playbackVolumeInput.value) / 100);
}

function updatePlaybackVolumeValue(): void {
  playbackVolumeValue.value = `${Math.round(getPlaybackVolume() * 100)}%`;
}

function normalizeVolume(volume: number): number {
  if (!Number.isFinite(volume)) {
    return 1;
  }

  return Math.min(1, Math.max(0, volume));
}

function setStatus(message: string): void {
  statusText.textContent = message;
}

function showError(error: unknown): void {
  setStatus(getErrorMessage(error));
}
