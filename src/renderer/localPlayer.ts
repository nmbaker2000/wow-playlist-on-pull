interface LocalMediaTrack {
  title: string;
  originalPath: string;
  fileUrl: string;
  /** A radio station. It has no start and no end. */
  live?: boolean;
  /** Where the song starts. The first second if left out. */
  startSeconds?: number;
  /** Evens out loudness between songs. */
  gainDb?: number;
}

interface LocalPlayerQueueInput {
  /** In playing order. The main process has already shuffled them. */
  tracks: LocalMediaTrack[];
  playlistTitle?: string;
  shuffleEnabled: boolean;
  preloadOnly: boolean;
  /** Start over after the last song. */
  repeat: boolean;
  volume: number;
}

const audio = document.querySelector<HTMLAudioElement>("#audio");
const title = document.querySelector<HTMLElement>("#title");
const pathText = document.querySelector<HTMLElement>("#path");
const counter = document.querySelector<HTMLElement>("#counter");
const source = document.querySelector<HTMLElement>("#source");
const queueState = document.querySelector<HTMLElement>("#queueState");
const shuffleState = document.querySelector<HTMLElement>("#shuffleState");
const startsAt = document.querySelector<HTMLElement>("#startsAt");

/** Long enough to hide the click of starting mid-song, short enough to still hit. */
const ATTACK_SECONDS = 0.03;

let queue: LocalMediaTrack[] = [];
let currentIndex = 0;
let currentShuffleEnabled = false;
let playlistTitle = "";
let reconnectTimer: number | undefined;

const STREAM_RETRY_MS = 2_000;
/** A lost connection often gives no error: the station just goes quiet. */
const STREAM_SILENCE_MS = 12_000;
let lastStationTime = 0;
let stationSilentSince = Date.now();
let output: { context: AudioContext; gain: GainNode } | null = null;
let failedInARow = 0;
/** Music should be on, even if a broken song is in the way right now. */
let isOn = false;
let isRepeating = true;
/** The queue is over once it comes back to this song. */
let firstIndex = 0;
const playedPaths = new Set<string>();

function loadQueue(input: LocalPlayerQueueInput): void {
  setVolume(input.volume);
  currentShuffleEnabled = input.shuffleEnabled;
  playlistTitle = input.playlistTitle ?? "";
  queue = [...input.tracks];
  connectOutput();
  currentIndex = 0;
  firstIndex = 0;
  isRepeating = input.repeat;
  updateQueueMeta();
  if (input.preloadOnly && queue[0]?.live) {
    // A live stream cannot be loaded ahead. playFromStart() joins it on the pull.
    return;
  }
  loadCurrentTrack();

  if (input.preloadOnly) {
    void output?.context.suspend();
    return;
  }

  play();
}

/** Plays what loadQueue made ready. The first time, the song is already loaded and waiting at its start. */
function playFromStart(): void {
  if (isOn) {
    currentIndex = currentShuffleEnabled ? (currentIndex + 1) % queue.length : 0;
    firstIndex = currentIndex;
  }
  if (isOn || audio?.error || queue[currentIndex]?.live) {
    failedInARow = 0;
    loadCurrentTrack();
  }
  play();
}

/** Takes over new start points and volumes for songs that are already in the queue. */
function updateTracks(tracks: LocalMediaTrack[]): void {
  const updates = new Map(tracks.map((track) => [track.originalPath, track]));
  queue = queue.map((track) => ({ ...track, ...updates.get(track.originalPath) }));
  if (audio && !isOn) {
    audio.currentTime = queue[currentIndex]?.startSeconds ?? 0;
  }
}

/** Only an audio graph can make a quiet song louder. Web streams are left out, since a graph would silence them. */
function connectOutput(): void {
  if (!audio || output || !queue.every((track) => track.fileUrl.startsWith("file:"))) {
    return;
  }

  const context = new AudioContext();
  const gain = context.createGain();
  context.createMediaElementSource(audio).connect(gain).connect(context.destination);
  output = { context, gain };
}

function play(): void {
  isOn = true;
  const track = queue[currentIndex];
  if (!audio || !track) {
    return;
  }

  if (output) {
    const { context, gain } = output;
    const level = 10 ** ((track.gainDb ?? 0) / 20);
    void context.resume();
    gain.gain.cancelScheduledValues(context.currentTime);
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.linearRampToValueAtTime(level, context.currentTime + ATTACK_SECONDS);
  }
  void audio.play().catch(() => undefined);
}

function loadCurrentTrack(): void {
  if (!audio || queue.length === 0) {
    if (title) {
      title.textContent = "No local cue loaded";
    }
    updateQueueMeta();
    return;
  }

  const track = queue[currentIndex];
  audio.src = track.fileUrl;
  if (title) {
    title.textContent = track.title;
  }
  if (pathText) {
    pathText.textContent = track.originalPath;
  }
  if (counter) {
    counter.textContent = `${currentIndex + 1} of ${queue.length}`;
  }
  updateQueueMeta();
  audio.load();
  audio.currentTime = track.startSeconds ?? 0;
}

function playNextTrack(): void {
  if (queue.length === 0 || (!isRepeating && (currentIndex + 1) % queue.length === firstIndex)) {
    return;
  }

  // A long fight outlasts a short playlist, so start over instead of going quiet.
  currentIndex = (currentIndex + 1) % queue.length;
  loadCurrentTrack();
  play();
}

/** Skips a song that was deleted or cannot be played. Gives up once every song has failed. */
function skipBrokenTrack(): void {
  failedInARow += 1;
  if (failedInARow >= queue.length) {
    return;
  }

  currentIndex = (currentIndex + 1) % queue.length;
  loadCurrentTrack();
  if (isOn) {
    play();
  }
}

function setVolume(volume: number): void {
  if (!audio || !Number.isFinite(volume)) {
    return;
  }

  audio.volume = Math.min(1, Math.max(0, volume));
}

function getPlayedPaths(): string[] {
  return [...playedPaths];
}

function updateQueueMeta(): void {
  if (startsAt) {
    const seconds = Math.floor((queue[currentIndex]?.startSeconds ?? 0) + 0.1);
    startsAt.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  if (queueState) {
    queueState.textContent = `${queue.length} ${queue.length === 1 ? "track" : "tracks"}`;
  }

  if (shuffleState) {
    shuffleState.textContent = currentShuffleEnabled ? "On" : "Off";
  }

  if (source) {
    source.textContent = playlistTitle || (queue.length > 0 ? getSourceLabel(queue[currentIndex]?.originalPath ?? "") : "Local files");
  }
}

function getSourceLabel(filePath: string): string {
  if (!filePath) {
    return "Local files";
  }

  const normalized = filePath.replace(/\\/g, "/");
  const folder = normalized.split("/").slice(-2, -1)[0];
  return folder || "Local files";
}

/** Joins a station that dropped again, at its next address. */
function rejoinStation(): void {
  window.clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(() => {
    currentIndex = (currentIndex + 1) % queue.length;
    loadCurrentTrack();
    play();
  }, STREAM_RETRY_MS);
}

/** Joins a station again when it stopped sending without saying so. */
function checkStation(): void {
  if (!audio || audio.paused || !isLive() || audio.currentTime !== lastStationTime) {
    lastStationTime = audio?.currentTime ?? 0;
    stationSilentSince = Date.now();
    return;
  }
  if (Date.now() - stationSilentSince >= STREAM_SILENCE_MS) {
    stationSilentSince = Date.now();
    rejoinStation();
  }
}
window.setInterval(checkStation, 1_000);

const isLive = () => Boolean(queue[currentIndex]?.live);
audio?.addEventListener("ended", () => (isLive() ? rejoinStation() : playNextTrack()));
audio?.addEventListener("error", () => (isLive() ? rejoinStation() : skipBrokenTrack()));
audio?.addEventListener("playing", () => {
  failedInARow = 0;
  const track = queue[currentIndex];
  if (track) {
    // Move it to the end, so the order is the order they were last heard in.
    playedPaths.delete(track.originalPath);
    playedPaths.add(track.originalPath);
  }
});
for (const eventName of ["play", "pause", "ended", "emptied"]) {
  audio?.addEventListener(eventName, () => {
    document.body.dataset.mood = audio.paused || audio.ended ? "ready" : "playing";
  });
}

type LocalPlayerWindow = Window & {
  localMediaPlayer: {
    loadQueue(input: LocalPlayerQueueInput): void;
    playFromStart(): void;
    updateTracks(tracks: LocalMediaTrack[]): void;
    setVolume(volume: number): void;
    getPlayedPaths(): string[];
  };
};

(window as unknown as LocalPlayerWindow).localMediaPlayer = {
  loadQueue,
  playFromStart,
  updateTracks,
  setVolume,
  getPlayedPaths
};
