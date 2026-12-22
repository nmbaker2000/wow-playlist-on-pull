/* The Setup page: the combat log, the theme and the activity list. */

const logPathInput = getElement<HTMLInputElement>("#logPath");
const selectLogButton = getElement<HTMLButtonElement>("#selectLog");
const discoverLogsButton = getElement<HTMLButtonElement>("#discoverLogs");
const discoveredLogs = getElement<HTMLUListElement>("#discoveredLogs");
const preloadEnabledInput = getElement<HTMLInputElement>("#preloadEnabled");
const themeInputs = Array.from(document.querySelectorAll<HTMLInputElement>("input[name='theme']"));
const eventList = getElement<HTMLUListElement>("#eventList");
let currentTheme: AppTheme = "dark";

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
