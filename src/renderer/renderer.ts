type PlaylistProviderId = "youtube" | "local";
type PlaylistProviderAccountActionId = "youtube-login";
type PlaylistSelectionSource = "manual" | "account" | "local";
type AppTheme = "dark" | "light";
type View = "setlist" | "setup";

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

interface EncounterCatalogEntry {
  expansion: string;
  raid: string;
  bossNames: string[];
  encounterIds?: string[];
}

/** One line of the setlist: a boss and the song that plays for it. */
interface Cue {
  id: string;
  encounterId: string;
  encounterName: string;
  /** Seen in the combat log, so its encounter ID is known to be right. */
  seen: boolean;
  selection: PlaylistSelection;
}

interface RaidGroup {
  expansion: string;
  raid: string;
  cues: Cue[];
}

const stageTitle = getElement<HTMLElement>("#stageTitle");
const stageCopy = getElement<HTMLElement>("#stageCopy");
const listenButton = getElement<HTMLButtonElement>("#listen");
const testButton = getElement<HTMLButtonElement>("#testPlaylist");
const playbackVolumeInput = getElement<HTMLInputElement>("#playbackVolume");
const playbackVolumeValue = getElement<HTMLOutputElement>("#playbackVolumeValue");
const statusText = getElement<HTMLElement>("#statusText");
const saveNote = getElement<HTMLElement>("#saveNote");
const addEncounterButton = getElement<HTMLButtonElement>("#addEncounter");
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

let isWatching = false;
let livePull: EncounterInfo | null = null;
let providers: ProviderOption[] = [];
let defaultCue: Cue = createCue({ id: DEFAULT_CUE_ID });
let bossCues: Cue[] = [];
let openCueId: string | null = null;
let awaitingProviderSignIn = false;
let currentTheme: AppTheme = "dark";
let saveTimer: number | undefined;
const providerPlaylistOptions = new Map<PlaylistProviderId, ProviderPlaylistOption[]>();

const CUSTOM_ENCOUNTER_EXPANSION = "";
const CUSTOM_ENCOUNTER_RAID = "Other bosses";
const ENCOUNTER_CATALOG: EncounterCatalogEntry[] = [
  {
    expansion: "Midnight",
    raid: "Voidspire",
    bossNames: [
      "Imperator Averzian",
      "Vorasius",
      "Fallen-King Salhadaar",
      "Fallen-King Shalhadaar",
      "Vaelgor & Ezzorak",
      "Lightblinded Vanguard",
      "Crown of the Cosmos"
    ]
  },
  {
    expansion: "Midnight",
    raid: "Dreamrift",
    bossNames: ["Chimaerus", "Chimaerus the Undreamt God"]
  },
  {
    expansion: "Midnight",
    raid: "March on Quel'Danas",
    bossNames: ["Belo'ren, Child of Al'ar", "Belo'ren", "Midnight Falls", "L'ura"]
  },
  {
    expansion: "The War Within",
    raid: "Manaforge Omega",
    bossNames: [
      "Plexus Sentinel",
      "Loom'ithar",
      "Soulbinder Naazindhri",
      "Forgeweaver Araz",
      "The Soul Hunters",
      "Fractillus",
      "Nexus-King Salhadaar",
      "Dimensius, the All-Devouring"
    ]
  },
  {
    expansion: "The War Within",
    raid: "Liberation of Undermine",
    bossNames: [
      "Vexie and the Geargrinders",
      "Cauldron of Carnage",
      "Rik Reverb",
      "Stix Bunkjunker",
      "Sprocketmonger Lockenstock",
      "The One-Armed Bandit",
      "Mug'Zee, Heads of Security",
      "Chrome King Gallywix"
    ]
  },
  {
    expansion: "The War Within",
    raid: "Nerub-ar Palace",
    bossNames: [
      "Ulgrax the Devourer",
      "The Bloodbound Horror",
      "Sikran, Captain of the Sureki",
      "Sikran",
      "Rasha'nan",
      "Broodtwister Ovi'nax",
      "Eggtender Ovi'nax",
      "Nexus-Princess Ky'veza",
      "The Silken Court",
      "Queen Ansurek"
    ]
  },
  {
    expansion: "Dragonflight",
    raid: "Amirdrassil, the Dream's Hope",
    bossNames: [
      "Gnarlroot",
      "Igira the Cruel",
      "Volcoross",
      "Council of Dreams",
      "Larodar, Keeper of the Flame",
      "Nymue, Weaver of the Cycle",
      "Smolderon",
      "Tindral Sageswift, Seer of the Flame",
      "Fyrakk the Blazing"
    ]
  },
  {
    expansion: "Dragonflight",
    raid: "Aberrus, the Shadowed Crucible",
    bossNames: [
      "Kazzara, the Hellforged",
      "The Amalgamation Chamber",
      "The Forgotten Experiments",
      "Assault of the Zaqali",
      "Rashok, the Elder",
      "The Vigilant Steward, Zskarn",
      "Magmorax",
      "Echo of Neltharion",
      "Scalecommander Sarkareth"
    ]
  },
  {
    expansion: "Dragonflight",
    raid: "Vault of the Incarnates",
    bossNames: [
      "Eranog",
      "Terros",
      "The Primal Council",
      "Sennarth, The Cold Breath",
      "Dathea, Ascended",
      "Kurog Grimtotem",
      "Broodkeeper Diurna",
      "Raszageth the Storm-Eater"
    ]
  }
];

void bootstrap();

async function bootstrap(): Promise<void> {
  const { settings, ...state } = await window.wowPullPlaylist.getState();
  providers = state.providers;
  isWatching = state.isWatching;
  defaultCue = createCue({ id: DEFAULT_CUE_ID, selection: settings.defaultPlaylist.selection });
  bossCues = settings.playlistRules.map((rule) =>
    createCue({
      id: rule.id,
      encounterId: rule.encounterId,
      encounterName: rule.encounterName,
      selection: rule.selection
    })
  );
  mergeSeenEncounters(settings.seenEncounters);

  setTheme(settings.theme);
  logPathInput.value = settings.logPath ?? "";
  youtubeOAuthClientIdInput.value = settings.youtubeOAuthClientId;
  youtubeOAuthClientSecretInput.value = settings.youtubeOAuthClientSecret;
  playbackVolumeInput.value = String(Math.round(normalizeVolume(settings.playbackVolume) * 100));
  updatePlaybackVolumeValue();
  preloadEnabledInput.checked = settings.preloadEnabled;
  renderProviderAccounts(state.providerAccounts);
  renderSetlist();
  updateStage();

  viewButtons.forEach((button) => {
    button.addEventListener("click", () => showView(button.dataset.view as View));
  });
  listenButton.addEventListener("click", () => void takeNextStep());
  testButton.addEventListener("click", () => void testPlaylist());
  playbackVolumeInput.addEventListener("input", changePlaybackVolume);
  addEncounterButton.addEventListener("click", addBoss);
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
  window.wowPullPlaylist.onProviderAccounts((accounts) => {
    renderProviderAccounts(accounts);
    reconcileProviderSignInStatus(accounts);
  });
  window.wowPullPlaylist.onSeenEncounters((encounters) => {
    if (mergeSeenEncounters(encounters)) {
      renderSetlist();
      updateStage();
    }
  });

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
  viewButtons.forEach((button) => {
    if (button.dataset.view === view) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });
  pages.forEach((page) => {
    page.hidden = page.dataset.page !== view;
  });
  addEncounterButton.hidden = view !== "setlist";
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
  document.body.dataset.mood = isLive ? "roar" : isWatching ? "awake" : "asleep";

  if (isLive) {
    const cue = findLiveCue() ?? defaultCue;
    stageTitle.textContent = livePull?.encounterName || "Boss pull";
    stageCopy.textContent = `Playing ${getSongName(cue.selection)}`;
    listenButton.textContent = "Stop listening";
  } else if (isWatching) {
    stageTitle.textContent = "Listening";
    stageCopy.textContent = "Music starts on the next boss pull.";
    listenButton.textContent = "Stop listening";
  } else {
    stageTitle.textContent = "Asleep";
    if (!logPathInput.value) {
      stageCopy.textContent = "Show me your combat log so I can hear the pull.";
      listenButton.textContent = "Choose combat log";
    } else if (!hasConfiguredPlaylistSelection(defaultCue.selection)) {
      stageCopy.textContent = "Pick a song so there is something to play.";
      listenButton.textContent = "Pick a song";
    } else {
      stageCopy.textContent = "Wake me before the next pull.";
      listenButton.textContent = "Start listening";
    }
  }
  stageTitle.classList.toggle("long", (stageTitle.textContent ?? "").length > 12);

  const liveId = isLive ? (findLiveCue() ?? defaultCue).id : null;
  setlist.querySelectorAll<HTMLElement>(".cue").forEach((row) => {
    row.dataset.playing = String(row.dataset.cueId === liveId);
  });
}

/** The boss cue that the main process picks for the current pull: by ID first, then by name. */
function findLiveCue(): Cue | undefined {
  const pull = livePull;
  if (!pull) {
    return undefined;
  }
  const playable = bossCues.filter((cue) => hasConfiguredPlaylistSelection(cue.selection));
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
    setStatus(`Testing ${getSongName(defaultCue.selection)}`);
    await window.wowPullPlaylist.testPlaylist();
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

function createCue(input: Partial<Cue>): Cue {
  return {
    id: input.id ?? createRuleId(),
    encounterId: input.encounterId ?? "",
    encounterName: input.encounterName ?? "",
    seen: input.seen ?? false,
    selection: input.selection ?? createEmptySelection("youtube", false)
  };
}

function createEmptySelection(providerId: PlaylistProviderId, shuffleEnabled: boolean): PlaylistSelection {
  return providerId === "local"
    ? createLocalMediaSelection({ filePaths: [], folderPaths: [] }, shuffleEnabled)
    : createManualSelection(providerId, "", shuffleEnabled);
}

/** Adds bosses from the combat log to the setlist. Returns whether anything changed. */
function mergeSeenEncounters(encounters: EncounterInfo[]): boolean {
  let changed = false;
  for (const encounter of encounters) {
    const existing =
      bossCues.find((cue) => cue.encounterId === encounter.encounterId) ??
      bossCues.find(
        (cue) => !cue.encounterId && encounter.encounterName && isSameName(cue.encounterName, encounter.encounterName)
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

function isSameName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

function renderSetlist(): void {
  setlist.replaceChildren(createCueRow(defaultCue));

  if (bossCues.length === 0) {
    const note = document.createElement("p");
    note.className = "setlist-note";
    note.textContent = "Bosses join the setlist the first time you pull them. You can also add one now.";
    setlist.append(note);
    return;
  }

  for (const group of groupCuesByRaid(bossCues)) {
    const section = document.createElement("section");
    section.className = "raid";
    const heading = document.createElement("h3");
    const raid = document.createElement("span");
    raid.textContent = group.raid;
    const expansion = document.createElement("span");
    expansion.textContent = group.expansion;
    heading.append(raid, expansion);
    section.append(heading, ...group.cues.map(createCueRow));
    setlist.append(section);
  }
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

function createCueRow(cue: Cue): HTMLElement {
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

  const updateLine = () => {
    boss.textContent =
      cue === defaultCue
        ? bossCues.length > 0 ? "Every other boss" : "Every boss"
        : cue.encounterName || (cue.encounterId ? `Encounter ${cue.encounterId}` : "New boss");
    const isEmpty = !hasConfiguredPlaylistSelection(cue.selection);
    row.dataset.empty = String(isEmpty);
    song.textContent = !isEmpty
      ? `${getSongName(cue.selection)}${cue.selection.shuffleEnabled ? ", shuffled" : ""}`
      : cue === defaultCue ? "Pick a song" : "Same as every other boss";
  };
  updateLine();

  const editor = createCueEditor(cue, () => {
    updateLine();
    updateStage();
    scheduleSave();
  });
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

function createCueEditor(cue: Cue, onChange: () => void): HTMLElement {
  const editor = document.createElement("div");
  editor.className = "cue-editor";

  if (cue !== defaultCue) {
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

  for (const provider of providers) {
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
    foot.append(
      createButton(cue.seen ? "Clear song" : "Remove boss", () => {
        if (cue.seen) {
          cue.selection = createEmptySelection(cue.selection.providerId, false);
        } else {
          bossCues = bossCues.filter((item) => item !== cue);
        }
        renderSetlist();
        updateStage();
        scheduleSave();
      })
    );
  }

  editor.append(source, fields, foot);
  return editor;
}

function renderCueFields(fields: HTMLElement, cue: Cue, onChange: () => void): void {
  fields.replaceChildren();

  if (cue.selection.providerId === "local") {
    const summary = document.createElement("strong");
    summary.textContent = getLocalMediaSummary(getLocalMedia(cue.selection));
    const setLocalMedia = (localMedia: LocalMediaSelection) => {
      // The file dialog may outlive this row, or the cue may have moved to another source.
      if (cue.selection.providerId !== "local") {
        return;
      }
      cue.selection = createLocalMediaSelection(localMedia, cue.selection.shuffleEnabled);
      summary.textContent = getLocalMediaSummary(localMedia);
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
      createButton("Clear", () => setLocalMedia({ filePaths: [], folderPaths: [] }))
    );
    fields.append(summary, buttons);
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
  fields.append(linkLabel);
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

function groupCuesByRaid(cues: Cue[]): RaidGroup[] {
  const groups = new Map<string, RaidGroup>();
  for (const cue of cues) {
    const place = findRaid(cue);
    const key = `${place.expansion}\n${place.raid}`;
    const group = groups.get(key) ?? { ...place, cues: [] };
    group.cues.push(cue);
    groups.set(key, group);
  }

  return Array.from(groups.values()).sort(
    (left, right) => getRaidSortIndex(left.expansion, left.raid) - getRaidSortIndex(right.expansion, right.raid)
  );
}

function findRaid(cue: Cue): Pick<RaidGroup, "expansion" | "raid"> {
  const name = normalizeCatalogName(cue.encounterName);
  const match = ENCOUNTER_CATALOG.find(
    (entry) =>
      Boolean(cue.encounterId && entry.encounterIds?.includes(cue.encounterId)) ||
      entry.bossNames.some((bossName) => normalizeCatalogName(bossName) === name)
  );
  return match
    ? { expansion: match.expansion, raid: match.raid }
    : { expansion: CUSTOM_ENCOUNTER_EXPANSION, raid: CUSTOM_ENCOUNTER_RAID };
}

function getRaidSortIndex(expansion: string, raid: string): number {
  const index = ENCOUNTER_CATALOG.findIndex((entry) => entry.expansion === expansion && entry.raid === raid);
  return index === -1 ? ENCOUNTER_CATALOG.length : index;
}

function normalizeCatalogName(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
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
      throw new Error("pick a song for every other boss first.");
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
  return bossCues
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

  return Boolean(selection.playlistUrlOrId || selection.playlistId);
}

function getSongName(selection: PlaylistSelection): string {
  if (selection.providerId === "local") {
    const { filePaths, folderPaths } = getLocalMedia(selection);
    const paths = [...filePaths, ...folderPaths];
    return paths.length === 1 ? getFileName(paths[0]) : getLocalMediaSummary({ filePaths, folderPaths });
  }

  return (
    selection.playlistTitle || selection.playlistUrlOrId.replace(/^https?:\/\/(www\.)?/, "") || selection.playlistId || ""
  );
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
  renderSetlist();
  updateStage();
}

async function disconnectProviderLibrary(providerId: PlaylistProviderId): Promise<void> {
  try {
    await window.wowPullPlaylist.disconnectProviderLibrary(providerId);
    providerPlaylistOptions.delete(providerId);
    renderProviderAccounts(await getFreshProviderAccounts());
    renderSetlist();
    updateStage();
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
