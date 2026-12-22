/* Accounts on the Setup page, and the playlists that come with them. */

const youtubeOAuthClientIdInput = getElement<HTMLInputElement>("#youtubeOAuthClientId");
const toggleOAuthClientIdButton = getElement<HTMLButtonElement>("#toggleOAuthClientId");
const youtubeOAuthClientSecretInput = getElement<HTMLInputElement>("#youtubeOAuthClientSecret");
const toggleOAuthClientSecretButton = getElement<HTMLButtonElement>("#toggleOAuthClientSecret");
const providerAccountContainers = Array.from(document.querySelectorAll<HTMLElement>("[data-provider-accounts]"));
let awaitingProviderSignIn = false;
const providerPlaylistOptions = new Map<PlaylistProviderId, ProviderPlaylistOption[]>();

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
