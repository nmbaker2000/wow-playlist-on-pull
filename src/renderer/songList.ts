/* How songs start and end on a pull: the waveforms, start points, test buttons and their settings. */

interface SongInfo {
  path: string;
  title: string;
  state: "waiting" | "ready" | "failed";
  startSeconds: number;
  isCustomStart: boolean;
  durationSeconds?: number;
  dropSeconds?: number;
  bars?: number[];
}

interface PullFeel {
  startAtDrop: boolean;
  evenLoudness: boolean;
  ending: "record" | "fade" | "cut";
  hidePlayer: boolean;
}

type ShowProblem = (error: unknown) => void;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const visibleSongLists = new Set<{ update: (song: SongInfo) => void; refresh: () => void; element: HTMLElement }>();
let rehearsingId: string | null = null;

window.wowPullPlaylist.onSongUpdated((song) => {
  for (const list of [...visibleSongLists]) {
    if (list.element.isConnected) {
      list.update(song);
    } else {
      visibleSongLists.delete(list);
    }
  }
});

window.wowPullPlaylist.onRehearsalEnded(() => setRehearsing(null));

/* Testing a song: the same button ends it, so the ending can be heard too. */

async function toggleRehearsal(id: string, selection: PlaylistSelection): Promise<void> {
  if (rehearsingId === id) {
    await window.wowPullPlaylist.stopPlaylist();
    return;
  }

  setRehearsing(id);
  try {
    await window.wowPullPlaylist.rehearse(selection);
  } catch (error) {
    setRehearsing(null);
    throw error;
  }
}

function setRehearsing(id: string | null): void {
  rehearsingId = id;
  document.querySelectorAll<HTMLElement>("[data-rehearse]").forEach(updateRehearseButton);
}

function updateRehearseButton(button: HTMLElement): void {
  button.dataset.label ??= button.textContent ?? "";
  const isOn = button.dataset.rehearse === rehearsingId;
  button.textContent = isOn ? "End test" : button.dataset.label;
  button.dataset.on = String(isOn);
}

function createRehearseButton(
  id: string,
  text: string,
  getSelection: () => PlaylistSelection,
  showProblem: ShowProblem
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.dataset.rehearse = id;
  updateRehearseButton(button);
  button.addEventListener("click", () => void toggleRehearsal(id, getSelection()).catch(showProblem));
  return button;
}

/* Songs from the person's own files, each with a waveform to pick where it starts. */

function createSongList(getMedia: () => LocalMediaSelection, showProblem: ShowProblem) {
  const element = document.createElement("div");
  element.className = "songs";
  const rows = new Map<string, ReturnType<typeof createSongRow>>();
  let isShown = false;
  let latestLoad = 0;

  const load = async () => {
    const thisLoad = ++latestLoad;
    const songs = await window.wowPullPlaylist.listSongs(getMedia());
    if (thisLoad !== latestLoad) {
      return;
    }

    rows.clear();
    for (const song of songs) {
      rows.set(song.path, createSongRow(song, showProblem));
    }
    element.replaceChildren(...[...rows.values()].map((row) => row.element));
    element.hidden = songs.length === 0;
  };

  const list = {
    element,
    update: (song: SongInfo) => rows.get(song.path)?.update(song),
    refresh: () => {
      if (isShown) {
        void load().catch(showProblem);
      }
    }
  };

  // Every boss has an editor, so wait until this one is opened before looking for its songs.
  new IntersectionObserver((entries, observer) => {
    if (entries.some((entry) => entry.isIntersecting)) {
      observer.disconnect();
      isShown = true;
      visibleSongLists.add(list);
      list.refresh();
    }
  }).observe(element);

  return list;
}

function createSongRow(initial: SongInfo, showProblem: ShowProblem) {
  let song = initial;
  const element = document.createElement("div");
  element.className = "song";

  const title = document.createElement("span");
  title.className = "song-title";
  title.textContent = song.title;
  title.title = song.path;
  const start = document.createElement("span");
  start.className = "song-start";
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "Reset";
  const test = createRehearseButton(
    song.path,
    "Test",
    () => ({
      providerId: "local",
      playlistUrlOrId: "",
      source: "local",
      shuffleEnabled: false,
      localMedia: { filePaths: [song.path], folderPaths: [] }
    }),
    showProblem
  );

  const wave = document.createElement("div");
  wave.className = "wave";
  const shape = document.createElementNS(SVG_NAMESPACE, "svg");
  shape.setAttribute("preserveAspectRatio", "none");
  shape.setAttribute("aria-hidden", "true");
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.step = "0.1";
  slider.setAttribute("aria-label", `Where ${song.title} starts`);
  wave.append(shape, slider);
  element.append(title, start, reset, test, wave);

  const showStart = (seconds: number) => {
    const share = song.durationSeconds ? Math.min(1, seconds / song.durationSeconds) : 0;
    wave.style.setProperty("--start", String(share));
    slider.setAttribute("aria-valuetext", formatSongTime(seconds));
    if (song.state !== "ready") {
      start.textContent = song.state === "failed" ? "Starts at 0:00" : "Finding the drop";
    } else if (seconds < 0.05) {
      start.textContent = "From the top";
    } else {
      const isAtDrop = Math.abs(seconds - (song.dropSeconds ?? 0)) < 0.05;
      start.textContent = `${isAtDrop ? "Drops" : "Starts"} at ${formatSongTime(seconds)}`;
    }
  };
  const update = (next: SongInfo) => {
    song = next;
    element.dataset.state = song.state;
    reset.hidden = !song.isCustomStart;
    wave.hidden = song.state !== "ready";
    if (song.bars && song.durationSeconds) {
      drawSongShape(shape, song.bars);
      slider.max = String(song.durationSeconds);
      slider.value = String(song.startSeconds);
    }
    showStart(song.startSeconds);
  };
  const saveStart = (seconds: number | null) => {
    void window.wowPullPlaylist.setSongStart(song.path, seconds).then(update).catch(showProblem);
  };

  slider.addEventListener("input", () => showStart(Number(slider.value)));
  slider.addEventListener("change", () => saveStart(Number(slider.value)));
  reset.addEventListener("click", () => saveStart(null));
  update(song);
  return { element, update };
}

function drawSongShape(shape: SVGSVGElement, bars: number[]): void {
  shape.setAttribute("viewBox", `0 0 ${bars.length} 100`);
  const line = bars
    .map((bar, index) => {
      const height = Math.max(3, bar);
      return `M${index + 0.2} ${50 - height / 2}h.6v${height}h-.6z`;
    })
    .join("");
  // Drawn twice: the part that is skipped is dim, and the part that plays is bright.
  shape.replaceChildren(
    ...["skipped", "played"].map((name) => {
      const path = document.createElementNS(SVG_NAMESPACE, "path");
      path.setAttribute("class", name);
      path.setAttribute("d", line);
      return path;
    })
  );
}

function formatSongTime(seconds: number): string {
  const whole = Math.floor(seconds + 0.1);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/* A start time for a single YouTube video. It lives in the link itself, the way YouTube shares it. */

function createStartAtField(linkInput: HTMLInputElement, linkLabel: HTMLElement, onChange: () => void): HTMLElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "0:00";
  input.inputMode = "numeric";
  const label = document.createElement("label");
  label.className = "start-at";
  label.append("Start the video at", input);

  const update = () => {
    const url = readVideoLink(linkInput.value);
    label.hidden = linkLabel.hidden || !url;
    const seconds = url ? readLinkStart(url) : 0;
    input.value = seconds > 0 ? formatSongTime(seconds) : "";
  };
  linkInput.addEventListener("input", update);
  new MutationObserver(update).observe(linkLabel, { attributeFilter: ["hidden"] });
  input.addEventListener("change", () => {
    const url = readVideoLink(linkInput.value);
    const seconds = parseSongTime(input.value);
    if (url && seconds !== null) {
      url.searchParams.delete("start");
      url.searchParams.delete("t");
      if (seconds > 0) {
        url.searchParams.set("t", `${seconds}s`);
      }
      linkInput.value = url.toString();
      onChange();
    }
    update();
  });
  update();
  return label;
}

/** A link to one video. A playlist link has no single start. */
function readVideoLink(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    const isVideo = url.searchParams.has("v") || /^\/(embed|shorts)\/./.test(url.pathname) || url.hostname === "youtu.be";
    return isVideo && !url.searchParams.has("list") ? url : null;
  } catch {
    return null;
  }
}

function readLinkStart(url: URL): number {
  const text = url.searchParams.get("t") ?? url.searchParams.get("start") ?? "";
  const match = text.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  const [hours = 0, minutes = 0, seconds = 0] = (match ?? []).slice(1).map((part) => Number(part ?? 0));
  return hours * 3600 + minutes * 60 + seconds;
}

/** Reads 75, 1:15 or 1:02:03. Returns null for anything else. */
function parseSongTime(value: string): number | null {
  const text = value.trim();
  if (text === "") {
    return 0;
  }
  if (!/^\d+(:[0-5]?\d){0,2}$/.test(text)) {
    return null;
  }
  return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/* Settings */

function setUpPullFeel(saved: PullFeel, showProblem: ShowProblem): void {
  const group = document.querySelector<HTMLElement>("#pullFeel");
  const inputs = Array.from(group?.querySelectorAll<HTMLInputElement>("input") ?? []);
  let feel = saved;

  for (const input of inputs) {
    const name = input.name as keyof PullFeel;
    input.checked = input.type === "radio" ? feel.ending === input.value : Boolean(feel[name]);
    input.addEventListener("change", () => {
      feel = { ...feel, [name]: input.type === "radio" ? input.value : input.checked };
      void window.wowPullPlaylist
        .setPullFeel(feel)
        .then(() => visibleSongLists.forEach((list) => list.refresh()))
        .catch(showProblem);
    });
  }
}
