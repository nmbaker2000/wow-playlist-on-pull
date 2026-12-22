interface LocalMediaTrack {
  title: string;
  originalPath: string;
  fileUrl: string;
}

interface LocalPlayerQueueInput {
  tracks: LocalMediaTrack[];
  playlistTitle?: string;
  shuffleEnabled: boolean;
  preloadOnly: boolean;
  volume: number;
}

const audio = document.querySelector<HTMLAudioElement>("#audio");
const title = document.querySelector<HTMLElement>("#title");
const pathText = document.querySelector<HTMLElement>("#path");
const counter = document.querySelector<HTMLElement>("#counter");
const source = document.querySelector<HTMLElement>("#source");
const queueState = document.querySelector<HTMLElement>("#queueState");
const shuffleState = document.querySelector<HTMLElement>("#shuffleState");

let queue: LocalMediaTrack[] = [];
let currentIndex = 0;
let currentShuffleEnabled = false;
let playlistTitle = "";

function loadQueue(input: LocalPlayerQueueInput): void {
  setVolume(input.volume);
  currentShuffleEnabled = input.shuffleEnabled;
  playlistTitle = input.playlistTitle ?? "";
  queue = input.shuffleEnabled ? shuffleTracks(input.tracks) : [...input.tracks];
  currentIndex = 0;
  updateQueueMeta();
  loadCurrentTrack();

  if (input.preloadOnly) {
    audio?.pause();
    if (audio) {
      audio.currentTime = 0;
    }
    return;
  }

  void audio?.play();
}

function playFromStart(): void {
  currentIndex = 0;
  loadCurrentTrack();
  void audio?.play();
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
  audio.currentTime = 0;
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
}

function playNextTrack(): void {
  if (currentIndex >= queue.length - 1) {
    audio?.pause();
    return;
  }

  currentIndex += 1;
  loadCurrentTrack();
  void audio?.play();
}

function setVolume(volume: number): void {
  if (!audio || !Number.isFinite(volume)) {
    return;
  }

  audio.volume = Math.min(1, Math.max(0, volume));
}

function shuffleTracks(tracks: LocalMediaTrack[]): LocalMediaTrack[] {
  const shuffled = [...tracks];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled;
}

function updateQueueMeta(): void {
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

audio?.addEventListener("ended", playNextTrack);
for (const eventName of ["play", "pause", "ended", "emptied"]) {
  audio?.addEventListener(eventName, () => {
    document.body.dataset.mood = audio.paused || audio.ended ? "ready" : "playing";
  });
}

type LocalPlayerWindow = Window & {
  localMediaPlayer: {
    loadQueue(input: LocalPlayerQueueInput): void;
    playFromStart(): void;
    setVolume(volume: number): void;
  };
};

(window as unknown as LocalPlayerWindow).localMediaPlayer = {
  loadQueue,
  playFromStart,
  setVolume
};
