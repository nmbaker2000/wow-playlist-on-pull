/** The Share page: a code of this setlist for guildmates, and a careful way to load theirs. */
namespace Share {
  type Preview = import("../main/sharing").SharePreview;
  type IncomingItem = Preview["items"][number];
  type OutgoingItem = Awaited<ReturnType<Window["wowPullPlaylist"]["sharing"]["listSongs"]>>[number];
  type Slot = IncomingItem["slot"];

  const DISCORD_LIMIT = 2_000;
  const GROUPS = ["Raid", "After a fight", "Mythic+"] as const;
  type Group = (typeof GROUPS)[number];
  const MOMENT_NAMES = { kill: "Boss kill", wipe: "Wipe" };
  const KEY_NAMES = { run: "The run", boss: "Every boss", timed: "In time", overtime: "Over time" };

  const api = window.wowPullPlaylist.sharing;
  const pasted = getElement<HTMLTextAreaElement>("#shareText");
  const openFileButton = getElement<HTMLButtonElement>("#openShareFile");
  const note = getElement<HTMLElement>("#shareNote");
  const preview = getElement<HTMLElement>("#sharePreview");
  const lastImport = getElement<HTMLElement>("#lastImport");
  const mine = getElement<HTMLElement>("#shareMine");
  const nameInput = getElement<HTMLInputElement>("#shareName");
  const songs = getElement<HTMLElement>("#shareSongs");
  const copyButton = getElement<HTMLButtonElement>("#copyShare");
  const saveButton = getElement<HTMLButtonElement>("#saveShare");
  const size = getElement<HTMLElement>("#shareSize");

  let outgoing: OutgoingItem[] = [];
  /** Songs that were ticked off. Kept while the app is open, so a second share starts the same way. */
  const leftOut = new Set<string>();
  const checkedBefore = new Set<string>();
  /** Goes up with every preview or message, so a slow answer cannot replace a newer one. */
  let latestRead = 0;
  let latestMessage = 0;

  pasted.addEventListener("input", () => void readPasted());
  openFileButton.addEventListener("click", () => void openFile());
  nameInput.addEventListener("input", () => void updateMessage());
  copyButton.addEventListener("click", () => {
    void run(size, async () => {
      await api.copyMessage(nameInput.value, getSharedKeys());
      size.textContent = "Copied. Paste it in Discord.";
    });
  });
  saveButton.addEventListener("click", () => {
    void run(size, async () => {
      if (await api.saveFile(nameInput.value, getSharedKeys())) {
        size.textContent = "Saved. Send the file to your guild.";
      }
    });
  });

  export async function open(): Promise<void> {
    showView("share");
    setNote("");
    await run(note, async () => {
      await saveSongs();
      await refresh();
    });
    await readPasted();
  }

  async function refresh(): Promise<void> {
    const state = await api.getState();
    showLastImport(state.lastImport);
    outgoing = (await api.listSongs()).filter(
      ({ slot }) => slot.kind !== "boss" || !isOlderEncounter(slot.encounterId ?? "")
    );
    renderMine();
  }

  /* Loading someone else's setlist */

  async function openFile(): Promise<void> {
    await run(note, async () => {
      const text = await api.openFile();
      if (text !== null) {
        pasted.value = text;
        await readPasted();
      }
    });
  }

  async function readPasted(): Promise<void> {
    const thisRead = ++latestRead;
    const text = pasted.value;
    if (!text.trim()) {
      closePreview();
      return;
    }

    try {
      const shared = await api.read(text);
      if (thisRead === latestRead) {
        setNote("");
        renderPreview(shared, text);
      }
    } catch (error) {
      if (thisRead === latestRead) {
        closePreview();
        setNote(getErrorMessage(error), true);
      }
    }
  }

  function closePreview(): void {
    preview.replaceChildren();
    mine.hidden = false;
  }

  function renderPreview(shared: Preview, text: string): void {
    // Songs that replace one of yours start unticked.
    const chosen = new Set(shared.items.flatMap((item, index) => (item.state === "new" ? [index] : [])));
    const toPick = shared.items.filter((item) => item.state === "pick" && !item.current).map(({ slot }) => slot);
    const noPlace = shared.items.filter((item) => item.state === "no-place").length;
    const replacing = shared.items.filter((item) => item.state === "replaces").length;

    const title = document.createElement("h3");
    title.textContent = shared.name || "Shared setlist";
    const summary = document.createElement("p");
    summary.className = "muted";
    summary.textContent = [
      `${formatCount(shared.items.length, "song")}.`,
      replacing > 0
        ? `${replacing === 1 ? "One would replace a song" : `${replacing} would replace songs`} you picked. Tick what you want to replace.`
        : "",
      toPick.length > 0
        ? `${toPick.length === 1 ? "One" : toPick.length} cannot be shared and ${toPick.length === 1 ? "is" : "are"} yours to pick.`
        : "",
      noPlace > 0
        ? `${noPlace === 1 ? "One is" : `${noPlace} are`} for dungeons that this version of the app does not have.`
        : ""
    ]
      .filter(Boolean)
      .join(" ");

    const add = createButton("", () => {
      add.disabled = true;
      void run(note, () => load(text, [...chosen], toPick)).finally(updateAdd);
    });
    add.className = "primary";
    const updateAdd = () => {
      add.disabled = chosen.size === 0 && toPick.length === 0;
      add.textContent =
        chosen.size > 0 ? `Add ${formatCount(chosen.size, "song")}` : toPick.length > 0 ? "Show me what to pick" : "Nothing chosen";
    };
    updateAdd();

    const list = createGroups(
      shared.items.map((item, index) => {
        const canChoose = item.state === "new" || item.state === "replaces";
        const selection = item.selection;
        return {
          slot: item.slot,
          song: selection ? getSongName(selection) : item.title ?? "",
          note: describeIncoming(item),
          isTicked: canChoose ? chosen.has(index) : null,
          onTick: (isTicked) => {
            if (isTicked) {
              chosen.add(index);
            } else {
              chosen.delete(index);
            }
            updateAdd();
          },
          action: selection ? createRehearseButton(`shared-${latestRead}-${index}`, "Try it", () => selection, showNoteError) : undefined
        };
      })
    );

    const buttons = document.createElement("div");
    buttons.className = "buttons";
    buttons.append(
      add,
      createButton("Cancel", () => {
        pasted.value = "";
        void readPasted();
      })
    );
    preview.replaceChildren(title, summary, list, buttons);
    mine.hidden = true;
  }

  function describeIncoming(item: IncomingItem): string {
    if (item.state === "no-place") {
      return "Your version of the app does not have this dungeon.";
    }
    if (!item.selection) {
      return item.current
        ? `This song cannot be shared. Yours stays: ${getSongName(item.current)}`
        : "This song cannot be shared. Pick your own copy after loading.";
    }

    const source = describeSource(item.selection);
    if (item.state === "same") {
      return `${source}. You already have it.`;
    }
    return item.current ? `${source}. Replaces ${getSongName(item.current)}` : source;
  }

  function describeSource(selection: PlaylistSelection): string {
    if (selection.providerId === "stream") {
      return `Radio or link from ${new URL(selection.playlistUrlOrId).host}`;
    }
    if (selection.providerId === "desktop-app") {
      const app = DESKTOP_APPS[selection.desktopApp ?? "spotify"];
      return selection.playlistUrlOrId ? `${app} link` : `${app}, with whatever you have queued there`;
    }
    return selection.playlistUrlOrId.includes("list=") ? "YouTube playlist" : "YouTube video";
  }

  async function load(text: string, indexes: number[], toPick: Slot[]): Promise<void> {
    await saveSongs();
    await api.apply(text, indexes);
    pasted.value = "";
    await reloadSongs();
    await readPasted();
    const added = indexes.length > 0 ? `Added ${formatCount(indexes.length, "song")}.` : "";
    const pages = [...new Set(toPick.map(getPageName))].join(" and ");
    const pick =
      toPick.length > 0
        ? `${toPick.length === 1 ? "One song is" : `${toPick.length} songs are`} marked under ${pages} for you to pick.`
        : "";
    setNote([added, pick].filter(Boolean).join(" "));
  }

  function showLastImport(latest: { name: string; importedAt: string; songCount: number } | null): void {
    lastImport.hidden = latest === null;
    if (!latest) {
      lastImport.replaceChildren();
      return;
    }

    const text = document.createElement("p");
    text.textContent = `Last loaded: ${latest.name || "a shared setlist"}, ${formatCount(latest.songCount, "song") || "only songs to pick"}, ${formatDate(latest.importedAt)}.`;
    const undo = createButton("Undo", () => {
      undo.disabled = true;
      void run(note, async () => {
        await saveSongs();
        const keptCount = await api.undo();
        await reloadSongs();
        await readPasted();
        setNote(
          keptCount > 0
            ? `Undone. ${keptCount === 1 ? "One song you changed since was" : `${keptCount} songs you changed since were`} left alone.`
            : "Undone. Your setlist is as it was."
        );
      }).finally(() => {
        undo.disabled = false;
      });
    });
    lastImport.replaceChildren(text, undo);
  }

  /** Shows what the main process saved. */
  async function reloadSongs(): Promise<void> {
    wantedSongs = (await api.getState()).wanted;
    loadCues((await window.wowPullPlaylist.getState()).settings);
    moments = (await window.wowPullPlaylist.fightMusic.get()).moments;
    keySongs = (await window.wowPullPlaylist.keyMusic.get()).songs;
    renderSongPages();
    await refresh();
  }

  /** Saves edits that are still waiting, because loading a setlist reads the songs back from the saved ones. */
  async function saveSongs(): Promise<void> {
    await saveMoments();
    await saveKeySongs();
    if (hasConfiguredPlaylistSelection(defaultCue.selection)) {
      await saveSettings();
      return;
    }

    // Without a default song nothing is saved, so boss songs picked by now would get lost.
    const { settings } = await window.wowPullPlaylist.getState();
    const list = (rules: PlaylistRule[]) => JSON.stringify(rules.map(({ id, playlistUrlOrId }) => [id, playlistUrlOrId]).sort());
    if (list(getPlaylistRules()) !== list(settings.playlistRules)) {
      throw new Error("Pick a default song on the Setlist first, so the songs you picked are saved.");
    }
  }

  /* Sharing this setlist */

  function renderMine(): void {
    outgoing.forEach((item) => {
      if (!checkedBefore.has(item.key) && isPrivatePlaylist(item)) {
        leftOut.add(item.key);
      }
      checkedBefore.add(item.key);
    });
    songs.replaceChildren(
      createGroups(
        outgoing.map((item) => ({
          slot: item.slot,
          song: item.selection ? getSongName(item.selection) : item.song.title ?? "",
          note: isPrivatePlaylist(item)
            ? "This playlist is private on YouTube, so it will not play for others."
            : item.note ?? (item.selection ? describeSource(item.selection) : ""),
          isTicked: !leftOut.has(item.key),
          onTick: (isTicked) => {
            if (isTicked) {
              leftOut.delete(item.key);
            } else {
              leftOut.add(item.key);
            }
            void updateMessage();
          }
        }))
      )
    );
    void updateMessage();
  }

  function isPrivatePlaylist({ song }: OutgoingItem): boolean {
    return (
      song.type === "youtube" &&
      (providerPlaylistOptions.get("youtube") ?? []).some(
        (option) => option.playlistId === song.list && option.privacyStatus === "private"
      )
    );
  }

  function getSharedKeys(): string[] {
    return outgoing.map((item) => item.key).filter((key) => !leftOut.has(key));
  }

  async function updateMessage(): Promise<void> {
    const thisMessage = ++latestMessage;
    const keys = getSharedKeys();
    copyButton.disabled = saveButton.disabled = keys.length === 0;
    if (keys.length === 0) {
      size.textContent = outgoing.length === 0 ? "Pick some songs on the Setlist first." : "Tick at least one song.";
      return;
    }

    await run(size, async () => {
      const { length } = await api.createMessage(nameInput.value, keys);
      if (thisMessage === latestMessage) {
        size.textContent =
          length <= DISCORD_LIMIT
            ? "Fits in one Discord message."
            : "Too long for one Discord message. Save it as a file and send that.";
      }
    });
  }

  /* Shared pieces */

  interface RowOptions {
    slot: Slot;
    song: string;
    note: string;
    /** Null when there is nothing to choose. */
    isTicked: boolean | null;
    onTick: (isTicked: boolean) => void;
    action?: HTMLElement;
  }

  /** Rows under a heading for each part of the app, with a button that ticks or clears the whole part. */
  function createGroups(items: RowOptions[]): HTMLElement {
    const list = document.createElement("div");
    const groups = GROUPS.map((name) => ({ name, items: items.filter(({ slot }) => getGroup(slot) === name) })).filter(
      (group) => group.items.length > 0
    );
    for (const group of groups) {
      const rows = group.items.map(createRow);
      const section = document.createElement("section");
      if (groups.length > 1) {
        section.append(createGroupHeading(group.name, rows));
      }
      section.append(...rows);
      list.append(section);
    }
    return list;
  }

  function createGroupHeading(name: Group, rows: HTMLElement[]): HTMLElement {
    const heading = document.createElement("div");
    heading.className = "share-group";
    const title = document.createElement("h3");
    title.textContent = name;
    heading.append(title);
    const ticks = rows.flatMap((row) => Array.from(row.querySelectorAll<HTMLInputElement>("input:enabled")));
    if (ticks.length > 0) {
      const areAllTicked = () => ticks.every((tick) => tick.checked);
      const toggle = createButton("", () => {
        const isTicked = !areAllTicked();
        ticks.filter((tick) => tick.checked !== isTicked).forEach((tick) => tick.click());
      });
      const update = () => {
        toggle.textContent = areAllTicked() ? "Untick all" : "Tick all";
        toggle.setAttribute("aria-label", `${toggle.textContent}: ${name}`);
      };
      ticks.forEach((tick) => tick.addEventListener("change", update));
      update();
      heading.append(toggle);
    }
    return heading;
  }

  function createRow({ slot, song, note: about, isTicked, onTick, action }: RowOptions): HTMLElement {
    const row = document.createElement("div");
    row.className = "share-row";
    const label = document.createElement("label");
    const tick = document.createElement("input");
    tick.type = "checkbox";
    tick.checked = isTicked === true;
    tick.disabled = isTicked === null;
    row.dataset.ticked = String(tick.checked);
    tick.addEventListener("change", () => {
      row.dataset.ticked = String(tick.checked);
      onTick(tick.checked);
    });
    const boss = document.createElement("span");
    boss.className = "cue-boss";
    boss.textContent = getSlotName(slot);
    const text = document.createElement("span");
    text.className = "share-song";
    const songName = document.createElement("span");
    songName.textContent = song;
    const detail = document.createElement("span");
    detail.className = "muted";
    detail.textContent = about;
    text.append(songName, detail);
    label.append(tick, boss, text);
    row.append(label, ...(action ? [action] : []));
    return row;
  }

  function getSlotName(slot: Slot): string {
    if (slot.kind === "default") {
      return "Default song";
    }
    if (slot.kind === "boss") {
      return slot.encounterName || `Encounter ${slot.encounterId}`;
    }
    if (slot.kind === "moment") {
      return MOMENT_NAMES[slot.id];
    }
    if (slot.kind === "key") {
      return KEY_NAMES[slot.id];
    }
    return slot.name || (slot.kind === "dungeon" ? `Dungeon ${slot.challengeId}` : `Encounter ${slot.encounterId}`);
  }

  function getGroup(slot: Slot): Group {
    if (slot.kind === "default" || slot.kind === "boss") {
      return "Raid";
    }
    return slot.kind === "moment" ? "After a fight" : "Mythic+";
  }

  /** The page where the song can be picked. */
  function getPageName(slot: Slot): string {
    return { Raid: "Setlist", "After a fight": "Moments", "Mythic+": "Keys" }[getGroup(slot)];
  }

  function setNote(message: string, isProblem = false): void {
    note.textContent = message;
    note.dataset.problem = String(isProblem);
  }

  function showNoteError(error: unknown): void {
    setNote(getErrorMessage(error), true);
  }

  async function run(target: HTMLElement, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      if (target === note) {
        showNoteError(error);
      } else {
        target.textContent = getErrorMessage(error);
      }
    }
  }
}
