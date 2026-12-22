/* What a song is and what it is called, whichever place it comes from. */

const DESKTOP_APPS: Record<DesktopAppId, string> = {
  spotify: "Spotify",
  "apple-music": "Apple Music",
  "last-used": "Whichever app played last"
};

function createEmptySelection(providerId: PlaylistProviderId, shuffleEnabled: boolean): PlaylistSelection {
  if (providerId === "desktop-app") {
    return { ...createManualSelection(providerId, "", shuffleEnabled), desktopApp: "spotify" };
  }

  return providerId === "local"
    ? createLocalMediaSelection({ filePaths: [], folderPaths: [] }, shuffleEnabled)
    : createManualSelection(providerId, "", shuffleEnabled);
}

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

function toRuleSettings(selection: PlaylistSelection): PlaylistRuleSettings {
  return { providerId: selection.providerId, playlistUrlOrId: selection.playlistUrlOrId, selection };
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
