/* One line of a song page: who the song is for, what plays, and the editor below it. */

let openCueId: string | null = null;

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
