/* Starts the window: loads what was saved, connects the controls and switches pages. Loads after the scripts it uses. */

const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-view]"));
const pages = Array.from(document.querySelectorAll<HTMLElement>("[data-page]"));
let providers: ProviderOption[] = [];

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
