/* The Setlist page: the songs of the bosses, and saving them. Every edit saves itself. */

const setlist = getElement<HTMLElement>("#setlist");
const saveNote = getElement<HTMLElement>("#saveNote");
const DEFAULT_CUE_ID = "default";
const SAVE_DELAY_MS = 400;
let defaultCue: Cue = createCue({ id: DEFAULT_CUE_ID });
let bossCues: Cue[] = [];
/** Bosses from before Midnight. Kept off the setlist, but songs saved for them still play. */
let olderCues: Cue[] = [];
/** Songs from a shared setlist that did not travel, so they still have to be picked. */
let wantedSongs: WantedSong[] = [];
let saveTimer: number | undefined;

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

function createRuleId(): string {
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
