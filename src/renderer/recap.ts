/** The Recap page. While it is open, the record on the stage shows the pulls of the chosen night. */
namespace Recap {
  const SVG = "http://www.w3.org/2000/svg";
  const page = query<HTMLElement>("#recap");
  const grooves = query<SVGSVGElement>("#recapGrooves");

  let state: State | null = null;
  /** Null follows the newest night, so a raid in progress stays in view. */
  let chosenNightId: string | null = null;
  let note = "";

  void start();

  async function start(): Promise<void> {
    window.wowPullPlaylist.recap.onUpdated(show);
    try {
      show(await window.wowPullPlaylist.recap.getState());
    } catch (error) {
      note = getMessage(error);
      render();
    }
  }

  function show(next: State): void {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && page.contains(field)) {
      // Someone is typing the guild name while a pull ends. Draw the new pull when they are done.
      state = { ...next, guildName: field.value.trim() };
      field.addEventListener("blur", render, { once: true });
      return;
    }
    state = next;
    render();
  }

  function render(): void {
    const night = state?.nights.find((item) => item.id === chosenNightId) ?? state?.nights[0];
    renderGrooves(night);
    page.replaceChildren(...(state && night ? renderNight(state, night) : [renderEmpty()]));
  }

  function renderEmpty(): HTMLElement {
    const empty = element("div", "recap-empty");
    empty.append(
      element("h2", "", "No raid nights yet"),
      element("p", "muted", "Leave the app listening while you raid. Every pull is saved here, on this computer only."),
      element("p", "muted", "You can also fill this page now from combat logs you already have."),
      createActions(createImportButton())
    );
    return empty;
  }

  function renderNight(current: State, night: Night): HTMLElement[] {
    const top = element("header", "recap-top");
    const picker = document.createElement("select");
    picker.setAttribute("aria-label", "Raid night");
    current.nights.forEach((item) => picker.append(new Option(formatNightDate(item), item.id)));
    picker.value = night.id;
    picker.addEventListener("change", () => {
      chosenNightId = picker.value === current.nights[0].id ? null : picker.value;
      note = "";
      render();
      page.querySelector("select")?.focus({ preventScroll: true });
    });
    top.append(picker, element("h2", "", night.headline), element("p", "muted", describeNight(night)));
    if (night.luckySong) {
      top.append(renderSong("Lucky song", night.luckySong.song, `${countOf(night.luckySong.kills, "kill")}`));
    }
    top.append(
      createActions(
        createAction("Copy image", async () => {
          await window.wowPullPlaylist.recap.copyImage(await getPng(night));
          return "Copied. Paste it into Discord.";
        }),
        createAction("Save image", async () => {
          const day = new Date(night.id);
          const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
          return (await window.wowPullPlaylist.recap.saveImage(await getPng(night), `Raid night ${date}.png`)) ? "Saved." : "";
        })
      )
    );

    const longest = Math.max(...night.pulls.map((pull) => pull.durationMs));
    const list = element("div", "recap-bosses");
    list.append(...night.bosses.map((boss) => renderBoss(night, boss, longest)));
    return [top, list, renderAllNights(current, night)];
  }

  function renderBoss(night: Night, boss: BossNight, longest: number): HTMLElement {
    const row = element("section", "recap-boss");
    row.dataset.killed = String(Boolean(boss.kill));
    const name = element("h3", "", boss.bossName);
    const result = element("p", "recap-result", describeBoss(boss));
    const difficulty = element("span", "muted", getDifficulty(boss.difficultyId));
    const caption = element("p", "recap-caption");
    const restCaption = boss.kill?.song ? formatSong(boss.kill.song) : "";
    caption.textContent = restCaption;

    const pulls = element("ol", "recap-pulls");
    boss.pullIndexes.forEach((pullIndex, index) => {
      const pull = night.pulls[pullIndex];
      const item = element("li");
      item.dataset.killed = String(pull.killed);
      const text = [
        `Pull ${index + 1}, ${pull.killed ? "kill" : "wipe"} at ${formatDuration(pull.durationMs)}`,
        pull.song ? formatSong(pull.song) : ""
      ].filter(Boolean).join(". ");
      const bar = element("span", "recap-bar");
      bar.style.height = `${Math.max(8, (pull.durationMs / longest) * 100)}%`;
      item.append(bar, element("span", "sr-only", text));
      item.addEventListener("mouseenter", () => {
        caption.textContent = text;
        lightGroove(pullIndex);
      });
      item.addEventListener("mouseleave", () => {
        caption.textContent = restCaption;
        lightGroove(null);
      });
      pulls.append(item);
    });

    const heading = element("div", "recap-boss-line");
    heading.append(name, difficulty);
    row.append(heading, pulls, result, caption);
    return row;
  }

  function renderAllNights(current: State, night: Night): HTMLElement {
    const section = element("section", "recap-all");
    const { totals } = current;
    section.append(
      element("h2", "", "Every night"),
      element(
        "p",
        "muted",
        `${countOf(totals.nights, "night")}, ${countOf(totals.pulls, "pull")}, ${countOf(totals.kills, "kill")}. Saved on this computer only.`
      )
    );
    if (totals.luckySong) {
      const { song, kills, pulls } = totals.luckySong;
      section.append(renderSong("Lucky song", song, `${countOf(kills, "kill")} in ${countOf(pulls, "pull")}`));
    }
    if (totals.cursedSong) {
      section.append(
        renderSong("Cursed song", totals.cursedSong.song, `${countOf(totals.cursedSong.pulls, "pull")}, not one kill`)
      );
    }

    const guild = document.createElement("label");
    const guildInput = document.createElement("input");
    guildInput.type = "text";
    guildInput.maxLength = 40;
    guildInput.placeholder = "Pull Playlist";
    guildInput.value = current.guildName;
    guildInput.addEventListener("input", () => {
      if (state) {
        state.guildName = guildInput.value.trim();
      }
    });
    guildInput.addEventListener("change", () => {
      void window.wowPullPlaylist.recap.setGuildName(guildInput.value).catch((error) => setNote(getMessage(error)));
    });
    guild.append("Guild name on the image", guildInput);

    section.append(
      guild,
      createActions(
        createImportButton(),
        createAction("Delete this night", async () => {
          await window.wowPullPlaylist.recap.deleteNight(night.id);
          return "";
        })
      )
    );
    return section;
  }

  function renderSong(label: string, song: Song, detail: string): HTMLElement {
    const line = element("p", "recap-song");
    line.append(element("span", "muted", label), element("strong", "", formatSong(song)), element("span", "muted", detail));
    return line;
  }

  function renderGrooves(night: Night | undefined): void {
    document.body.dataset.pressed = String(Boolean(night));
    grooves.replaceChildren(
      ...(night?.grooves ?? []).map((groove, index) => {
        const circle = document.createElementNS(SVG, "circle");
        circle.setAttribute("r", String((groove.outer + groove.inner) * 50));
        circle.setAttribute("stroke-width", String((groove.outer - groove.inner) * 100));
        circle.dataset.killed = String(night?.pulls[index].killed);
        return circle;
      })
    );
  }

  function lightGroove(pullIndex: number | null): void {
    Array.from(grooves.children).forEach((circle, index) => {
      circle.classList.toggle("lit", index === pullIndex);
    });
  }

  async function getPng(night: Night): Promise<Uint8Array> {
    return new Uint8Array(await (await drawImage(night, state?.guildName ?? "")).arrayBuffer());
  }

  function createImportButton(): HTMLButtonElement {
    return createAction("Read past combat logs", async () => {
      const added = await window.wowPullPlaylist.recap.importCombatLogs();
      if (added === null) {
        return "";
      }
      return added > 0 ? `Added ${countOf(added, "pull")}.` : "No new raid pulls in there.";
    });
  }

  /** A button that shows its result, or what went wrong, next to the buttons. */
  function createAction(label: string, run: () => Promise<string>): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", async () => {
      button.disabled = true;
      setNote("");
      try {
        setNote(await run(), label);
      } catch (error) {
        setNote(getMessage(error), label);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function createActions(...buttons: HTMLButtonElement[]): HTMLElement {
    const actions = element("div", "buttons recap-actions");
    const status = element("p", "muted");
    status.setAttribute("role", "status");
    actions.append(...buttons, status);
    return actions;
  }

  /** The page may have been drawn again since the click, so find the button by its label. */
  function setNote(message: string, label?: string): void {
    note = message;
    page.querySelectorAll<HTMLElement>(".recap-actions").forEach((actions, index) => {
      const hasButton = Array.from(actions.querySelectorAll("button")).some((button) => button.textContent === label);
      const status = actions.querySelector("[role='status']");
      if (status) {
        status.textContent = hasButton || (!label && index === 0) ? note : "";
      }
    });
  }

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
    const item = document.createElement(tag);
    item.className = className;
    item.textContent = text;
    return item;
  }

  function query<T extends Element>(selector: string): T {
    const item = document.querySelector<T>(selector);
    if (!item) {
      throw new Error(`Missing element: ${selector}`);
    }
    return item;
  }

  function getMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  }
}
