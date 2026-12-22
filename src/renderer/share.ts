/** The Share page: a code of this setlist for guildmates, and a careful way to load theirs. */
namespace Share {
  type Preview = import("../main/sharing").SharePreview;
  type IncomingItem = Preview["items"][number];
  type OutgoingItem = Awaited<ReturnType<Window["wowPullPlaylist"]["sharing"]["listSongs"]>>[number];
  type Slot = IncomingItem["slot"];

  const DISCORD_LIMIT = 2_000;
  const MOMENT_NAMES = { bloodlust: "Bloodlust", finalPush: "Last few percent", kill: "Boss kill", wipe: "Wipe" };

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
    const toPick = shared.items.filter((item) => item.state === "pick" && !item.current).length;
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
      toPick > 0 ? `${toPick === 1 ? "One" : toPick} cannot be shared and ${toPick === 1 ? "is" : "are"} yours to pick.` : ""
    ]
      .filter(Boolean)
      .join(" ");

    const add = createButton("", () => {
      add.disabled = true;
      void run(note, () => load(text, [...chosen], toPick)).finally(updateAdd);
    });
    add.className = "primary";
    const updateAdd = () => {
      add.disabled = chosen.size === 0 && toPick === 0;
      add.textContent =
        chosen.size > 0 ? `Add ${formatCount(chosen.size, "song")}` : toPick > 0 ? "Show me what to pick" : "Nothing chosen";
    };
    updateAdd();

    const list = document.createElement("div");
    list.append(
      ...shared.items.map((item, index) => {
        const canChoose = item.state === "new" || item.state === "replaces";
        const selection = item.selection;
        return createRow({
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
        });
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

  async function load(text: string, indexes: number[], toPick: number): Promise<void> {
    await saveSongs();
    await api.apply(text, indexes);
    pasted.value = "";
    await reloadSongs();
    await readPasted();
    const added = indexes.length > 0 ? `Added ${formatCount(indexes.length, "song")}.` : "";
    const pick = toPick > 0 ? `${toPick === 1 ? "One song is" : `${toPick} songs are`} marked on the setlist for you to pick.` : "";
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
    renderSetlist();
    renderMoments();
    updateStage();
    await refresh();
  }

  /** Saves edits that are still waiting, because loading a setlist reads the songs back from the saved ones. */
  async function saveSongs(): Promise<void> {
    await saveMoments();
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
      ...outgoing.map((item) =>
        createRow({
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
        })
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
    return slot.id === "finalPush" && slot.setting ? `Last ${slot.setting}%` : MOMENT_NAMES[slot.id];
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
