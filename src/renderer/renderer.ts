type PlaylistProviderId = "youtube" | "local" | "desktop-app" | "stream";
type DesktopAppId = "spotify" | "apple-music" | "last-used";
type PlaylistProviderAccountActionId = "youtube-login";
type PlaylistSelectionSource = "manual" | "account" | "local";
type AppTheme = "dark" | "light";
type View = "setlist" | "moments" | "keys" | "share" | "recap" | "setup";
type WantedSong = import("../main/sharing").SharingState["wanted"][number];

interface PlaylistRule {
  id: string;
  label: string;
  providerId: PlaylistProviderId;
  playlistUrlOrId: string;
  selection: PlaylistSelection;
  encounterId?: string;
  encounterName?: string;
  isDefault: boolean;
}

interface PlaylistRuleSettings {
  providerId: PlaylistProviderId;
  playlistUrlOrId: string;
  selection: PlaylistSelection;
}

interface LocalMediaSelection {
  filePaths: string[];
  folderPaths: string[];
}

interface PlaylistSelection {
  providerId: PlaylistProviderId;
  playlistId?: string;
  playlistTitle?: string;
  playlistUrlOrId: string;
  source: PlaylistSelectionSource;
  shuffleEnabled: boolean;
  localMedia?: LocalMediaSelection;
  desktopApp?: DesktopAppId;
}

interface ProviderPlaylistOption {
  providerId: PlaylistProviderId;
  playlistId: string;
  playlistTitle: string;
  thumbnailUrl?: string;
  privacyStatus?: string;
  videoCount?: number;
}

interface CombatLogCandidate {
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  clientFolder: string;
}

interface YouTubePrivacyStatus {
  initializationState: "pending" | "ready" | "failed";
  blockingEnabled: boolean;
  lastError: string | null;
  cacheStatus: "unknown" | "fresh" | "expired" | "rebuilt";
  blockedRequestCounts: Record<string, number>;
}

interface ProviderAccount {
  providerId: PlaylistProviderId;
  providerLabel: string;
  actionId: PlaylistProviderAccountActionId;
  label: string;
  statusLabel: string;
  actionLabel: string;
  logoutLabel: string;
  canLogout: boolean;
  signedIn: boolean;
  libraryStatusLabel?: string;
  libraryConnected?: boolean;
  libraryCanDisconnect?: boolean;
  privacyStatusLabel?: string;
  privacyStatus?: YouTubePrivacyStatus;
}

interface EncounterInfo {
  encounterId: string;
  encounterName?: string;
  difficultyId?: number;
  groupSize?: number;
}

interface ProviderOption {
  id: PlaylistProviderId;
  label: string;
}

interface Raid {
  name: string;
  season: string;
  bosses: RaidBoss[];
}

type SavedSettings = Awaited<ReturnType<Window["wowPullPlaylist"]["getState"]>>["settings"];

interface RaidBoss {
  name: string;
  /** Other names the combat log or an older setlist may use. */
  aliases?: string[];
}

/** One line of the setlist: a boss and the song that plays for it. */
interface Cue {
  id: string;
  encounterId: string;
  encounterName: string;
  /** The boss is in RAIDS, so it is always on the setlist. */
  listed: boolean;
  /** Seen in the combat log, so its encounter ID is known to be right. */
  seen: boolean;
  selection: PlaylistSelection;
}

/** Changes to a cue row for songs that are not for a boss. */
interface CueRowOptions {
  emptyText: string;
  /** Shown above the song choice. */
  intro: HTMLElement[];
  actions: HTMLElement[];
  onChange: () => void;
  onClear: () => void;
}

const stageTitle = getElement<HTMLElement>("#stageTitle");
const stageCopy = getElement<HTMLElement>("#stageCopy");
const listenButton = getElement<HTMLButtonElement>("#listen");
const testButton = getElement<HTMLButtonElement>("#testPlaylist");
const playbackVolumeInput = getElement<HTMLInputElement>("#playbackVolume");
const playbackVolumeValue = getElement<HTMLOutputElement>("#playbackVolumeValue");
const statusText = getElement<HTMLElement>("#statusText");
const saveNote = getElement<HTMLElement>("#saveNote");
const setlist = getElement<HTMLElement>("#setlist");
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-view]"));
const pages = Array.from(document.querySelectorAll<HTMLElement>("[data-page]"));
const logPathInput = getElement<HTMLInputElement>("#logPath");
const selectLogButton = getElement<HTMLButtonElement>("#selectLog");
const discoverLogsButton = getElement<HTMLButtonElement>("#discoverLogs");
const discoveredLogs = getElement<HTMLUListElement>("#discoveredLogs");
const youtubeOAuthClientIdInput = getElement<HTMLInputElement>("#youtubeOAuthClientId");
const toggleOAuthClientIdButton = getElement<HTMLButtonElement>("#toggleOAuthClientId");
const youtubeOAuthClientSecretInput = getElement<HTMLInputElement>("#youtubeOAuthClientSecret");
const toggleOAuthClientSecretButton = getElement<HTMLButtonElement>("#toggleOAuthClientSecret");
const providerAccountContainers = Array.from(document.querySelectorAll<HTMLElement>("[data-provider-accounts]"));
const preloadEnabledInput = getElement<HTMLInputElement>("#preloadEnabled");
const themeInputs = Array.from(document.querySelectorAll<HTMLInputElement>("input[name='theme']"));
const eventList = getElement<HTMLUListElement>("#eventList");

const DEFAULT_CUE_ID = "default";
const SAVE_DELAY_MS = 400;
const DESKTOP_APPS: Record<DesktopAppId, string> = {
  spotify: "Spotify",
  "apple-music": "Apple Music",
  "last-used": "Whichever app played last"
};

let isWatching = false;
let livePull: EncounterInfo | null = null;
let providers: ProviderOption[] = [];
let defaultCue: Cue = createCue({ id: DEFAULT_CUE_ID });
let bossCues: Cue[] = [];
/** Bosses from before Midnight. Kept off the setlist, but songs saved for them still play. */
let olderCues: Cue[] = [];
/** Songs from a shared setlist that did not travel, so they still have to be picked. */
let wantedSongs: WantedSong[] = [];
let openCueId: string | null = null;
let awaitingProviderSignIn = false;
let currentTheme: AppTheme = "dark";
let saveTimer: number | undefined;
const providerPlaylistOptions = new Map<PlaylistProviderId, ProviderPlaylistOption[]>();

/** Midnight raids that are live, newest season first. Add new raids here as they open. */
const RAIDS: Raid[] = [
  {
    name: "The Venomous Abyss",
    season: "Season 2",
    bosses: [
      { name: "Nek'zali the Soulcoiler" },
      { name: "Entombed Sentinels" },
      { name: "The Lost Explorers" },
      { name: "Vashnik the Malignant" },
      { name: "Sszorak" },
      { name: "The Twin Fangs" },
      { name: "The Coiled Altar" },
      { name: "Ula'tek" }
    ]
  },
  {
    name: "The Unbinding of Kith'ix",
    season: "Season 2",
    bosses: [
      { name: "Kith'ix" }
    ]
  },
  {
    name: "The Tidebound Grotto",
    season: "Season 2",
    bosses: [
      { name: "Nymrissa Wavecaller" }
    ]
  },
  {
    name: "The Voidspire",
    season: "Season 1",
    bosses: [
      { name: "Imperator Averzian" },
      { name: "Vorasius" },
      { name: "Fallen-King Salhadaar", aliases: ["Fallen-King Shalhadaar"] },
      { name: "Vaelgor & Ezzorak" },
      { name: "Lightblinded Vanguard" },
      { name: "Crown of the Cosmos" }
    ]
  },
  {
    name: "The Dreamrift",
    season: "Season 1",
    bosses: [
      { name: "Chimaerus, the Undreamt God" }
    ]
  },
  {
    name: "March on Quel'Danas",
    season: "Season 1",
    bosses: [
      { name: "Belo'ren, Child of Al'ar" },
      { name: "Midnight Falls", aliases: ["L'ura"] }
    ]
  },
  {
    name: "Sporefall",
    season: "Season 1",
    bosses: [
      { name: "Rotmire" }
    ]
  }
];

/** Dimensius, the last boss of the last raid before Midnight. Encounter IDs only go up. */
const LAST_OLDER_ENCOUNTER_ID = 3135;

void bootstrap();

async function bootstrap(): Promise<void> {
  const { settings, ...state } = await window.wowPullPlaylist.getState();
  providers = state.providers;
  isWatching = state.isWatching;
  wantedSongs = (await window.wowPullPlaylist.sharing.getState()).wanted;
  loadCues(settings);

  setTheme(settings.theme);
  logPathInput.value = settings.logPath ?? "";
  youtubeOAuthClientIdInput.value = settings.youtubeOAuthClientId;
  youtubeOAuthClientSecretInput.value = settings.youtubeOAuthClientSecret;
  playbackVolumeInput.value = String(Math.round(normalizeVolume(settings.playbackVolume) * 100));
  updatePlaybackVolumeValue();
  preloadEnabledInput.checked = settings.preloadEnabled;
  setUpPullFeel(settings.pullFeel, showError);
  renderProviderAccounts(state.providerAccounts);
  renderSetlist();
  updateStage();

  viewButtons.forEach((button) => {
    button.addEventListener("click", () => showView(button.dataset.view as View));
  });
  listenButton.addEventListener("click", () => void takeNextStep());
  testButton.addEventListener("click", () => void testPlaylist());
  testButton.dataset.rehearse = DEFAULT_CUE_ID;
  playbackVolumeInput.addEventListener("input", changePlaybackVolume);
  selectLogButton.addEventListener("click", () => void selectLog());
  discoverLogsButton.addEventListener("click", () => void discoverCombatLogs());
  preloadEnabledInput.addEventListener("change", scheduleSave);
  toggleOAuthClientIdButton.addEventListener("click", () => {
    toggleSecretInput(youtubeOAuthClientIdInput, toggleOAuthClientIdButton);
  });
  toggleOAuthClientSecretButton.addEventListener("click", () => {
    toggleSecretInput(youtubeOAuthClientSecretInput, toggleOAuthClientSecretButton);
  });
  for (const input of [youtubeOAuthClientIdInput, youtubeOAuthClientSecretInput]) {
    input.addEventListener("change", () => {
      void saveProviderCredentials().catch(showError);
    });
  }
  themeInputs.forEach((input) => {
    input.addEventListener("change", () => {
      if (input.checked) {
        void saveTheme(input.value as AppTheme);
      }
    });
  });

  window.wowPullPlaylist.onPullEvent((event) => {
    livePull =
      event.type === "pull-started"
        ? { encounterId: event.encounterId ?? "", encounterName: event.encounterName }
        : null;
    setStatus("");
    updateStage();
  });
  window.wowPullPlaylist.onActivityEvent((event) => {
    addEvent(event.message, event.timestamp);
  });
  window.wowPullPlaylist.onWatchError((message) => {
    setStatus(`Combat log problem: ${message}`);
  });
  window.wowPullPlaylist.onLogPath(setLogPath);
  window.wowPullPlaylist.onProviderAccounts((accounts) => {
    renderProviderAccounts(accounts);
    reconcileProviderSignInStatus(accounts);
  });
  window.wowPullPlaylist.onSeenEncounters((encounters) => {
    if (mergeSeenEncounters(encounters)) {
      renderSetlist();
      updateStage();
      // Songs picked before the first pull are matched by name. Save the ID so it is exact from now on.
      scheduleSave();
    }
  });

  await loadMoments();
  await loadKeys();
  await refreshConnectedPlaylistLibraries(state.providerAccounts);
}

function getElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing element: ${selector}`);
  }
  return element;
}

function showView(view: View): void {
  document.body.dataset.view = view;
  viewButtons.forEach((button) => {
    if (button.dataset.view === (view === "share" ? "setlist" : view)) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });
  pages.forEach((page) => {
    page.hidden = page.dataset.page !== view;
  });
}

/* Stage */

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

function getErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

/* Setlist */

/** Fills the setlist from saved settings. */
function loadCues(settings: Pick<SavedSettings, "defaultPlaylist" | "playlistRules" | "seenEncounters">): void {
  defaultCue = createCue({ id: DEFAULT_CUE_ID, selection: settings.defaultPlaylist.selection });
  bossCues = RAIDS.flatMap((raid) =>
    raid.bosses.map((boss) => createCue({ encounterName: boss.name, listed: true }))
  );
  olderCues = [];
  settings.playlistRules.forEach(addSavedRule);
  mergeSeenEncounters(settings.seenEncounters);
  for (const { slot } of wantedSongs) {
    if (slot.kind === "boss" && !isOlderEncounter(slot.encounterId ?? "") && !bossCues.some((cue) => isSlotOfCue(slot, cue))) {
      bossCues.push(createCue(slot));
    }
  }
}

function isSlotOfCue(slot: WantedSong["slot"], cue: Cue): boolean {
  switch (slot.kind) {
    case "default":
      return cue.id === DEFAULT_CUE_ID;
    case "moment":
    case "key":
      return cue.id === `${slot.kind}-${slot.id}`;
    case "dungeon":
      return cue.id === `key-dungeon-${slot.challengeId}`;
    case "dungeon-boss":
      return cue.id === `key-dungeon-boss-${slot.encounterId}`;
  }
  // Rows on the other pages can have the name of a raid boss too.
  if (/^(moment|key)-/.test(cue.id)) {
    return false;
  }
  return slot.encounterId && cue.encounterId
    ? slot.encounterId === cue.encounterId
    : Boolean(slot.encounterName) && isSameBoss(cue, slot.encounterName ?? "");
}

function createCue(input: Partial<Cue>): Cue {
  return {
    id: input.id ?? createRuleId(),
    encounterId: input.encounterId ?? "",
    encounterName: input.encounterName ?? "",
    listed: input.listed ?? false,
    seen: input.seen ?? false,
    selection: input.selection ?? createEmptySelection("youtube", false)
  };
}

function createEmptySelection(providerId: PlaylistProviderId, shuffleEnabled: boolean): PlaylistSelection {
  if (providerId === "desktop-app") {
    return { ...createManualSelection(providerId, "", shuffleEnabled), desktopApp: "spotify" };
  }

  return providerId === "local"
    ? createLocalMediaSelection({ filePaths: [], folderPaths: [] }, shuffleEnabled)
    : createManualSelection(providerId, "", shuffleEnabled);
}

function addSavedRule(rule: PlaylistRule): void {
  const listed = bossCues.find(
    (cue) =>
      cue.listed && !hasConfiguredPlaylistSelection(cue.selection) && isSameBoss(cue, rule.encounterName ?? "")
  );
  if (listed) {
    listed.id = rule.id;
    listed.encounterId = rule.encounterId ?? "";
    listed.selection = rule.selection;
    return;
  }

  const cue = createCue(rule);
  (isOlderEncounter(cue.encounterId) ? olderCues : bossCues).push(cue);
}

function isOlderEncounter(encounterId: string): boolean {
  return encounterId !== "" && Number(encounterId) <= LAST_OLDER_ENCOUNTER_ID;
}

/** Adds bosses from the combat log to the setlist. Returns whether anything changed. */
function mergeSeenEncounters(encounters: EncounterInfo[]): boolean {
  let changed = false;
  for (const encounter of encounters) {
    if (isOlderEncounter(encounter.encounterId)) {
      continue;
    }
    const existing =
      bossCues.find((cue) => cue.encounterId === encounter.encounterId) ??
      bossCues.find(
        (cue) => !cue.encounterId && encounter.encounterName && isSameBoss(cue, encounter.encounterName)
      );
    if (!existing) {
      bossCues.push(createCue({ ...encounter, seen: true }));
      changed = true;
    } else if (!existing.seen) {
      existing.seen = true;
      existing.encounterId = encounter.encounterId;
      existing.encounterName ||= encounter.encounterName ?? "";
      changed = true;
    }
  }
  return changed;
}

function isSameBoss(cue: Cue, name: string): boolean {
  const boss = RAIDS.flatMap((raid) => raid.bosses).find((item) => item.name === cue.encounterName);
  return [cue.encounterName, ...(boss?.aliases ?? [])].some((item) => isSameName(item, name));
}

/** Same rule as the main process: punctuation is ignored and a title may be missing. */
function isSameName(left: string, right: string): boolean {
  const [short, long] = [normalizeBossName(left), normalizeBossName(right)].sort((a, b) => a.length - b.length);
  return short !== "" && (long === short || long.startsWith(`${short} `));
}

/** Every page where a song can be picked. */
function renderSongPages(): void {
  renderSetlist();
  renderMoments();
  renderKeySongs();
  updateStage();
}

function renderSetlist(): void {
  const seasons = Array.from(new Set(RAIDS.map((raid) => raid.season))).map((season) => {
    const column = document.createElement("div");
    RAIDS.filter((raid) => raid.season === season).forEach((raid) => {
      const cues = raid.bosses.flatMap((boss) =>
        bossCues.filter((cue) => cue.listed && cue.encounterName === boss.name)
      );
      column.append(createRaidSection(raid.name, season, cues));
    });
    return column;
  });

  const otherCues = bossCues.filter((cue) => !cue.listed);
  if (otherCues.length > 0) {
    seasons[0].prepend(createRaidSection("Other bosses", "", otherCues));
  }

  const columns = document.createElement("div");
  columns.className = "seasons";
  columns.append(...seasons);
  setlist.replaceChildren(createCueRow(defaultCue), createSetlistButtons(), columns);
}

function createSetlistButtons(): HTMLElement {
  const buttons = document.createElement("div");
  buttons.className = "buttons setlist-buttons";
  const share = createButton("Share or load a setlist", () => void Share.open());
  share.id = "openShare";
  const add = createButton("Add a boss", addBoss);
  add.id = "addEncounter";
  buttons.append(share, add);
  return buttons;
}

function createRaidSection(name: string, season: string, cues: Cue[]): HTMLElement {
  const section = document.createElement("section");
  section.className = "raid";
  const heading = document.createElement("h3");
  for (const text of [name, season]) {
    const item = document.createElement("span");
    item.textContent = text;
    heading.append(item);
  }
  section.append(heading, ...cues.map((cue) => createCueRow(cue)));
  return section;
}

function openCue(id: string): void {
  openCueId = id;
  renderSetlist();
  updateStage();
  const row = Array.from(setlist.querySelectorAll<HTMLElement>(".cue")).find((item) => item.dataset.cueId === id);
  row?.scrollIntoView({ block: "center" });
  row?.querySelector<HTMLElement>(".cue-editor input:not([type='radio'])")?.focus();
}

function addBoss(): void {
  const cue = createCue({});
  bossCues.push(cue);
  openCue(cue.id);
}

function createCueRow(cue: Cue, options?: CueRowOptions): HTMLElement {
  const row = document.createElement("div");
  row.className = "cue";
  row.dataset.cueId = cue.id;

  const line = document.createElement("button");
  line.type = "button";
  line.className = "cue-line";
  const boss = document.createElement("span");
  boss.className = "cue-boss";
  const song = document.createElement("span");
  song.className = "cue-song";
  line.append(boss, song);
  const wanted = wantedSongs.find(({ slot }) => isSlotOfCue(slot, cue));
  const wantedNote = document.createElement("div");
  wantedNote.className = "wanted-note";

  const updateLine = () => {
    const isWanted = wanted !== undefined && wantedSongs.includes(wanted) && !hasConfiguredPlaylistSelection(cue.selection);
    row.dataset.wanted = String(isWanted);
    wantedNote.hidden = !isWanted;
    boss.textContent =
      cue === defaultCue
        ? "Default song"
        : cue.encounterName || (cue.encounterId ? `Encounter ${cue.encounterId}` : "New boss");
    const isEmpty = !hasConfiguredPlaylistSelection(cue.selection);
    row.dataset.empty = String(isEmpty);
    song.textContent = !isEmpty
      ? `${getSongName(cue.selection)}${cue.selection.shuffleEnabled ? ", shuffled" : ""}`
      : isWanted
        ? `Pick yours: ${wanted.title}`
        : options?.emptyText ?? (cue === defaultCue ? "Pick a song" : "Default");
  };
  updateLine();

  const editor = createCueEditor(cue, () => {
    updateLine();
    if (options) {
      options.onChange();
      return;
    }
    updateStage();
    scheduleSave();
  }, options);
  if (wanted) {
    const text = document.createElement("p");
    text.textContent = `The shared setlist has ${wanted.title} here. That song could not come along, so pick your own copy.`;
    wantedNote.append(
      text,
      createButton("Skip it", () => {
        void window.wowPullPlaylist.sharing
          .forgetWanted(wanted.key)
          .then((state) => {
            wantedSongs = state.wanted;
            updateLine();
          })
          .catch(showError);
      })
    );
    editor.prepend(wantedNote);
  }
  const showEditor = (isOpen: boolean) => {
    editor.hidden = !isOpen;
    line.setAttribute("aria-expanded", String(isOpen));
  };
  showEditor(openCueId === cue.id);
  line.addEventListener("click", () => {
    const isOpen = editor.hidden;
    openCueId = isOpen ? cue.id : null;
    showEditor(isOpen);
  });

  row.append(line, editor);
  return row;
}

function createCueEditor(cue: Cue, onChange: () => void, options?: CueRowOptions): HTMLElement {
  const editor = document.createElement("div");
  editor.className = "cue-editor";

  if (cue !== defaultCue && !cue.listed) {
    const names = document.createElement("div");
    names.className = "cue-names";
    const nameInput = createInput("As it appears in game", cue.encounterName);
    nameInput.addEventListener("input", () => {
      cue.encounterName = nameInput.value.trim();
      onChange();
    });
    const idInput = createInput("Optional", cue.encounterId);
    idInput.readOnly = cue.seen;
    idInput.addEventListener("input", () => {
      cue.encounterId = idInput.value.trim();
      onChange();
    });
    names.append(createLabel("Boss name", nameInput), createLabel("Encounter ID", idInput));
    editor.append(names);
  }

  const source = document.createElement("div");
  source.className = "choice";
  source.setAttribute("role", "radiogroup");
  source.setAttribute("aria-label", "Where the song comes from");
  const fields = document.createElement("div");
  fields.className = "cue-fields";
  const selectionsByProvider = new Map<PlaylistProviderId, PlaylistSelection>();

  // A moment plays while the pull song waits, and a music app can only do one of the two.
  for (const provider of providers.filter((item) => !options || item.id !== "desktop-app")) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "radio";
    input.name = `source-${cue.id}`;
    input.checked = cue.selection.providerId === provider.id;
    input.addEventListener("change", () => {
      // Keep the other source's choice, so switching back and forth loses nothing.
      selectionsByProvider.set(cue.selection.providerId, cue.selection);
      cue.selection = {
        ...(selectionsByProvider.get(provider.id) ?? createEmptySelection(provider.id, false)),
        shuffleEnabled: cue.selection.shuffleEnabled
      };
      renderCueFields(fields, cue, onChange);
      onChange();
    });
    label.append(input, provider.id === "local" ? "My own files" : provider.label);
    source.append(label);
  }
  renderCueFields(fields, cue, onChange);

  const foot = document.createElement("div");
  foot.className = "cue-foot";
  const shuffleLabel = document.createElement("label");
  shuffleLabel.className = "check";
  const shuffleInput = document.createElement("input");
  shuffleInput.type = "checkbox";
  shuffleInput.checked = cue.selection.shuffleEnabled;
  shuffleInput.addEventListener("change", () => {
    cue.selection = { ...cue.selection, shuffleEnabled: shuffleInput.checked };
    onChange();
  });
  shuffleLabel.append(shuffleInput, "Shuffle");
  foot.append(shuffleLabel);

  if (cue !== defaultCue) {
    const actions = document.createElement("div");
    actions.className = "cue-actions";
    actions.append(
      ...(options?.actions ?? [createRehearseButton(cue.id, "Test song", () => cue.selection, showError)]),
      createButton(cue.listed || cue.seen ? "Clear song" : "Remove boss", () => {
        if (cue.listed || cue.seen) {
          cue.selection = createEmptySelection(cue.selection.providerId, false);
        } else {
          bossCues = bossCues.filter((item) => item !== cue);
        }
        if (options) {
          options.onClear();
          return;
        }
        renderSetlist();
        updateStage();
        scheduleSave();
      })
    );
    foot.append(actions);
  }

  editor.append(...(options?.intro ?? []), source, fields, foot);
  return editor;
}

function renderCueFields(fields: HTMLElement, cue: Cue, onChange: () => void): void {
  fields.replaceChildren();

  if (cue.selection.providerId === "local") {
    const summary = document.createElement("strong");
    const nameInput = createInput("", cue.selection.playlistTitle ?? "");
    nameInput.maxLength = 80;
    const nameLabel = createLabel("Playlist name", nameInput);
    const songs = createSongList(() => getLocalMedia(cue.selection), showError);
    const updateFields = () => {
      songs.refresh();
      summary.textContent = getLocalMediaSummary(getLocalMedia(cue.selection));
      nameInput.placeholder = getLocalMediaName(getLocalMedia(cue.selection));
      nameLabel.hidden = !hasConfiguredPlaylistSelection(cue.selection);
    };
    updateFields();
    nameInput.addEventListener("input", () => {
      cue.selection = { ...cue.selection, playlistTitle: nameInput.value.trim() || undefined };
      onChange();
    });
    const setLocalMedia = (localMedia: LocalMediaSelection) => {
      // The file dialog may outlive this row, or the cue may have moved to another source.
      if (cue.selection.providerId !== "local") {
        return;
      }
      const { playlistTitle, shuffleEnabled } = cue.selection;
      cue.selection = { ...createLocalMediaSelection(localMedia, shuffleEnabled), playlistTitle };
      updateFields();
      onChange();
    };
    const pick = async (mode: "files" | "folder") => {
      try {
        setLocalMedia(await window.wowPullPlaylist.selectLocalMedia(mode, getLocalMedia(cue.selection)));
      } catch (error) {
        showError(error);
      }
    };
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    buttons.append(
      createButton("Add files", () => void pick("files")),
      createButton("Add folder", () => void pick("folder")),
      createButton("Clear", () => {
        nameInput.value = "";
        cue.selection = { ...cue.selection, playlistTitle: undefined };
        setLocalMedia({ filePaths: [], folderPaths: [] });
      })
    );
    fields.append(summary, buttons, songs.element, nameLabel);
    return;
  }

  if (cue.selection.providerId === "desktop-app") {
    renderDesktopAppFields(fields, cue, onChange);
    return;
  }

  if (cue.selection.providerId === "stream") {
    const link = createInput("https://", cue.selection.playlistUrlOrId);
    link.addEventListener("input", () => {
      cue.selection = { ...cue.selection, playlistUrlOrId: link.value.trim() };
      onChange();
    });
    fields.append(
      createLabel("Stream or audio link", link),
      createSongNameField(cue, onChange),
      createHint("Internet radio (.pls, .m3u or the stream itself), or a link straight to an audio file.")
    );
    return;
  }

  const providerId = cue.selection.providerId;
  const options = [...(providerPlaylistOptions.get(providerId) ?? [])];
  const saved = cue.selection;
  if (
    saved.source === "account" &&
    saved.playlistId &&
    !options.some((option) => option.playlistId === saved.playlistId)
  ) {
    options.unshift({
      providerId,
      playlistId: saved.playlistId,
      playlistTitle: saved.playlistTitle ?? saved.playlistId
    });
  }

  const linkInput = createInput(
    "https://www.youtube.com/playlist?list=...",
    saved.source === "manual" ? saved.playlistUrlOrId : ""
  );
  const linkLabel = createLabel("YouTube link or playlist ID", linkInput);
  const useLink = () => {
    cue.selection = createManualSelection(providerId, linkInput.value.trim(), cue.selection.shuffleEnabled);
    onChange();
  };
  linkInput.addEventListener("input", useLink);

  if (options.length > 0) {
    const picker = document.createElement("select");
    picker.append(new Option("Use a link instead", ""));
    options.forEach((option) => picker.append(new Option(option.playlistTitle, option.playlistId)));
    picker.value = saved.source === "account" ? saved.playlistId ?? "" : "";
    linkLabel.hidden = picker.value !== "";
    picker.addEventListener("change", () => {
      const option = options.find((item) => item.playlistId === picker.value);
      linkLabel.hidden = Boolean(option);
      if (option) {
        cue.selection = createAccountSelection(option, cue.selection.shuffleEnabled);
        onChange();
      } else {
        useLink();
      }
    });
    fields.append(createLabel("From your playlists", picker));
  }
  fields.append(linkLabel, createStartAtField(linkInput, linkLabel, useLink));
}

function renderDesktopAppFields(fields: HTMLElement, cue: Cue, onChange: () => void): void {
  const picker = document.createElement("select");
  for (const [id, name] of Object.entries(DESKTOP_APPS)) {
    picker.append(new Option(name, id));
  }
  picker.value = cue.selection.desktopApp ?? "spotify";

  const link = createInput("Leave empty to play what is queued in Spotify", cue.selection.playlistUrlOrId);
  const linkLabel = createLabel("Spotify song or album link", link);
  const nameLabel = createSongNameField(cue, onChange);
  const hint = createHint("");
  const updateFields = () => {
    const isSpotify = cue.selection.desktopApp === "spotify";
    const hasLink = isSpotify && Boolean(cue.selection.playlistUrlOrId);
    linkLabel.hidden = !isSpotify;
    hint.textContent = hasLink
      ? "Opens the link in Spotify on the pull and pauses it after. Spotify may come to the front. Set the volume in Spotify."
      : "Resumes the app on the pull and pauses it after. Queue your music there first, and set the volume there.";
  };
  updateFields();

  picker.addEventListener("change", () => {
    const desktopApp = picker.value as DesktopAppId;
    cue.selection = {
      ...cue.selection,
      desktopApp,
      playlistUrlOrId: desktopApp === "spotify" ? link.value.trim() : ""
    };
    updateFields();
    onChange();
  });
  link.addEventListener("input", () => {
    cue.selection = { ...cue.selection, playlistUrlOrId: link.value.trim() };
    updateFields();
    onChange();
  });
  fields.append(createLabel("App", picker), linkLabel, nameLabel, hint);
}

function createSongNameField(cue: Cue, onChange: () => void): HTMLLabelElement {
  const input = createInput("Optional", cue.selection.playlistTitle ?? "");
  input.maxLength = 80;
  input.addEventListener("input", () => {
    cue.selection = { ...cue.selection, playlistTitle: input.value.trim() || undefined };
    onChange();
  });
  return createLabel("Name on the setlist", input);
}

function createHint(text: string): HTMLElement {
  const hint = document.createElement("p");
  hint.className = "muted";
  hint.textContent = text;
  return hint;
}

function createLabel(text: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.append(text, control);
  return label;
}

function createInput(placeholder: string, value: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  input.value = value;
  return input;
}

function createButton(text: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function normalizeBossName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function createRuleId(): string {
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/* Saving: every edit saves itself. */

function scheduleSave(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void saveSettings().catch(() => undefined);
  }, SAVE_DELAY_MS);
}

async function saveSettings(): Promise<void> {
  window.clearTimeout(saveTimer);
  try {
    const defaultPlaylist = toRuleSettings(defaultCue.selection);
    if (!hasConfiguredPlaylistSelection(defaultPlaylist.selection)) {
      throw new Error("pick a default song first.");
    }
    await window.wowPullPlaylist.saveSettings({
      defaultPlaylist,
      playlistRules: getPlaylistRules(),
      preloadEnabled: preloadEnabledInput.checked
    });
    setSaveNote("Saved", false);
  } catch (error) {
    const message = `Not saved: ${getErrorMessage(error)}`;
    setSaveNote(message, true);
    throw new Error(message);
  }
}

function setSaveNote(message: string, isProblem: boolean): void {
  saveNote.textContent = message;
  saveNote.dataset.problem = String(isProblem);
}

function getPlaylistRules(): PlaylistRule[] {
  return [...bossCues, ...olderCues]
    .filter((cue) => hasConfiguredPlaylistSelection(cue.selection))
    .map((cue) => {
      if (!cue.encounterId && !cue.encounterName) {
        throw new Error("give the new boss a name.");
      }
      return {
        id: cue.id,
        label: cue.encounterName || cue.encounterId,
        ...toRuleSettings(cue.selection),
        encounterId: cue.encounterId || undefined,
        encounterName: cue.encounterName || undefined,
        isDefault: false
      };
    });
}

function toRuleSettings(selection: PlaylistSelection): PlaylistRuleSettings {
  return { providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection };
}

/* Songs */

function createAccountSelection(option: ProviderPlaylistOption, shuffleEnabled: boolean): PlaylistSelection {
  return {
    providerId: option.providerId,
    playlistId: option.playlistId,
    playlistTitle: option.playlistTitle,
    playlistUrlOrId: option.playlistId,
    source: "account",
    shuffleEnabled
  };
}

function createManualSelection(
  providerId: PlaylistProviderId,
  playlistUrlOrId: string,
  shuffleEnabled: boolean
): PlaylistSelection {
  return { providerId, playlistUrlOrId, source: "manual", shuffleEnabled };
}

function createLocalMediaSelection(
  localMedia: LocalMediaSelection,
  shuffleEnabled: boolean
): PlaylistSelection {
  return {
    providerId: "local",
    playlistUrlOrId: "",
    source: "local",
    shuffleEnabled,
    localMedia
  };
}

function getLocalMedia(selection: PlaylistSelection): LocalMediaSelection {
  return selection.localMedia ?? { filePaths: [], folderPaths: [] };
}

function hasConfiguredPlaylistSelection(selection: PlaylistSelection): boolean {
  if (selection.providerId === "local") {
    const localMedia = getLocalMedia(selection);
    return localMedia.filePaths.length > 0 || localMedia.folderPaths.length > 0;
  }

  return selection.providerId === "desktop-app" || Boolean(selection.playlistUrlOrId || selection.playlistId);
}

function getSongName(selection: PlaylistSelection): string {
  if (selection.providerId === "local") {
    return selection.playlistTitle || getLocalMediaName(getLocalMedia(selection));
  }
  if (selection.providerId === "desktop-app") {
    const app = DESKTOP_APPS[selection.desktopApp ?? "spotify"];
    return selection.playlistTitle || (selection.playlistUrlOrId ? `${app} link` : app);
  }

  return (
    selection.playlistTitle || selection.playlistUrlOrId.replace(/^https?:\/\/(www\.)?/, "") || selection.playlistId || ""
  );
}

function getLocalMediaName(localMedia: LocalMediaSelection): string {
  const paths = [...localMedia.filePaths, ...localMedia.folderPaths];
  return paths.length === 1 ? getFileName(paths[0]) : getLocalMediaSummary(localMedia);
}

function getFileName(filePath: string): string {
  const name = filePath.split(/[\\/]/).filter(Boolean).pop() ?? filePath;
  return name.replace(/\.(mp3|wav|flac|m4a|aac|ogg|oga|opus|webm)$/i, "");
}

function getLocalMediaSummary(selection: LocalMediaSelection): string {
  const parts = [
    formatCount(selection.filePaths.length, "file"),
    formatCount(selection.folderPaths.length, "folder")
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(", ") : "None selected";
}

function formatCount(count: number, label: string): string {
  if (count === 0) {
    return "";
  }

  return `${count} ${label}${count === 1 ? "" : "s"}`;
}

/* Setup */

async function selectLog(): Promise<void> {
  try {
    setLogPath(await window.wowPullPlaylist.selectLog());
  } catch (error) {
    showError(error);
  }
}

function setLogPath(logPath: string | null): void {
  logPathInput.value = logPath ?? "";
  updateStage();
}

async function discoverCombatLogs(): Promise<void> {
  discoverLogsButton.disabled = true;
  showLogNote("Looking in the usual install folders...");

  try {
    renderDiscoveredLogs(await window.wowPullPlaylist.discoverCombatLogs());
  } catch (error) {
    discoveredLogs.replaceChildren();
    showError(error);
  } finally {
    discoverLogsButton.disabled = false;
  }
}

function showLogNote(message: string): void {
  const item = document.createElement("li");
  item.className = "muted";
  item.textContent = message;
  discoveredLogs.replaceChildren(item);
}

function renderDiscoveredLogs(candidates: CombatLogCandidate[]): void {
  if (candidates.length === 0) {
    showLogNote("No combat log in the usual folders. Use Browse to point at it.");
    return;
  }

  discoveredLogs.replaceChildren(
    ...candidates.map((candidate) => {
      const item = document.createElement("li");
      const button = createButton("", () => {
        void window.wowPullPlaylist
          .setLogPath(candidate.path)
          .then((logPath) => {
            setLogPath(logPath);
            discoveredLogs.replaceChildren();
          })
          .catch(showError);
      });
      button.className = "log-candidate";
      const title = document.createElement("strong");
      title.textContent = `${formatDate(candidate.modifiedAt)}, ${formatBytes(candidate.sizeBytes)}`;
      const path = document.createElement("span");
      path.textContent = candidate.path;
      button.append(title, path);
      item.append(button);
      return item;
    })
  );
}

function formatBytes(sizeBytes: number): string {
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }

  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }

  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString();
}

async function saveProviderCredentials(): Promise<void> {
  await window.wowPullPlaylist.saveOAuthCredentials({
    youtubeOAuthClientId: youtubeOAuthClientIdInput.value,
    youtubeOAuthClientSecret: youtubeOAuthClientSecretInput.value
  });
}

function toggleSecretInput(input: HTMLInputElement, button: HTMLButtonElement): void {
  const isHidden = input.type === "password";
  input.type = isHidden ? "text" : "password";
  button.textContent = isHidden ? "Hide" : "Show";
}

async function saveTheme(theme: AppTheme): Promise<void> {
  const previousTheme = currentTheme;
  setTheme(theme);

  try {
    currentTheme = await window.wowPullPlaylist.setTheme(theme);
    setTheme(currentTheme);
  } catch (error) {
    setTheme(previousTheme);
    setStatus(error instanceof Error ? error.message : String(error));
  }
}

function setTheme(theme: AppTheme): void {
  currentTheme = theme;
  document.documentElement.dataset.theme = theme;

  themeInputs.forEach((input) => {
    input.checked = input.value === theme;
  });
}

function renderProviderAccounts(accounts: ProviderAccount[]): void {
  providerAccountContainers.forEach((container) => {
    container.replaceChildren(
      ...accounts
        .filter((account) => account.providerId === container.dataset.providerAccounts)
        .map(createProviderAccountItem)
    );
  });
}

function createProviderAccountItem(account: ProviderAccount): HTMLElement {
  const item = document.createElement("div");
  item.className = "provider-account";

  const copy = document.createElement("div");
  const status = document.createElement("strong");
  status.textContent = `${account.label}: ${account.statusLabel}`;
  const detail = document.createElement("p");
  detail.className = "muted";
  detail.textContent = [account.libraryStatusLabel, account.privacyStatusLabel]
    .filter(Boolean)
    .map((text) => `${text}.`)
    .join(" ");
  copy.append(status, detail);

  const actions = document.createElement("div");
  actions.className = "buttons";
  actions.append(createButton(account.actionLabel, () => void openProviderAccount(account.actionId)));
  if (account.canLogout) {
    actions.append(createButton(account.logoutLabel, () => void clearProviderAccount(account.providerId)));
  }
  if (account.libraryStatusLabel) {
    actions.append(
      createButton(account.libraryConnected ? "Refresh playlists" : "Connect playlists", () => {
        void (account.libraryConnected
          ? refreshProviderPlaylists(account.providerId)
          : connectProviderLibrary(account.providerId));
      })
    );
  }
  if (account.libraryCanDisconnect) {
    actions.append(
      createButton("Disconnect playlists", () => void disconnectProviderLibrary(account.providerId))
    );
  }

  item.append(copy, actions);
  return item;
}

async function openProviderAccount(actionId: PlaylistProviderAccountActionId): Promise<void> {
  try {
    awaitingProviderSignIn = true;
    renderProviderAccounts(await window.wowPullPlaylist.openProviderAccount(actionId));
    setStatus("Finish signing in in the window that opened.");
  } catch (error) {
    showError(error);
  }
}

async function clearProviderAccount(providerId: PlaylistProviderId): Promise<void> {
  try {
    renderProviderAccounts(await window.wowPullPlaylist.clearProviderAccount(providerId));
    setStatus("Signed out.");
  } catch (error) {
    showError(error);
  }
}

function reconcileProviderSignInStatus(accounts: ProviderAccount[]): void {
  if (!awaitingProviderSignIn) {
    return;
  }

  awaitingProviderSignIn = false;
  setStatus(accounts.some((account) => account.signedIn) ? "Signed in." : "Sign-in window closed.");
}

async function connectProviderLibrary(providerId: PlaylistProviderId): Promise<void> {
  try {
    await saveProviderCredentials();
    await window.wowPullPlaylist.connectProviderLibrary(providerId);
    await refreshProviderPlaylists(providerId);
    renderProviderAccounts(await getFreshProviderAccounts());
  } catch (error) {
    showError(error);
  }
}

async function refreshProviderPlaylists(providerId: PlaylistProviderId): Promise<void> {
  try {
    const playlists = await window.wowPullPlaylist.listProviderPlaylists(providerId);
    providerPlaylistOptions.set(providerId, playlists);
    setStatus(playlists.length > 0 ? `${formatCount(playlists.length, "playlist")} loaded.` : "No playlists found.");
  } catch (error) {
    providerPlaylistOptions.delete(providerId);
    showError(error);
  }
  renderSongPages();
}

async function disconnectProviderLibrary(providerId: PlaylistProviderId): Promise<void> {
  try {
    await window.wowPullPlaylist.disconnectProviderLibrary(providerId);
    providerPlaylistOptions.delete(providerId);
    renderProviderAccounts(await getFreshProviderAccounts());
    renderSongPages();
    setStatus("Playlists disconnected.");
  } catch (error) {
    showError(error);
  }
}

async function refreshConnectedPlaylistLibraries(accounts: ProviderAccount[]): Promise<void> {
  await Promise.all(
    accounts
      .filter((account) => account.libraryConnected)
      .map((account) => refreshProviderPlaylists(account.providerId))
  );
  // Loading playlists at launch is routine, so only a problem is worth a message.
  if (accounts.every((account) => !account.libraryConnected || providerPlaylistOptions.has(account.providerId))) {
    setStatus("");
  }
}

async function getFreshProviderAccounts(): Promise<ProviderAccount[]> {
  const state = await window.wowPullPlaylist.getState();
  return state.providerAccounts;
}

function addEvent(message: string, timestamp: string): void {
  const item = document.createElement("li");
  item.dataset.warning = String(/warning|error/i.test(message));
  const time = document.createElement("span");
  time.textContent = timestamp;
  const copy = document.createElement("strong");
  copy.textContent = normalizeActivityMessage(message);
  item.append(time, copy);
  eventList.prepend(item);

  while (eventList.children.length > 20) {
    eventList.lastElementChild?.remove();
  }
}

function normalizeActivityMessage(message: string): string {
  if (message === "Watching combat log") {
    return "Started listening";
  }
  if (message === "Stopped watching") {
    return "Stopped listening";
  }
  return message;
}
