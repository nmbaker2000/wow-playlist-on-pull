/** The picture of one raid night that can be shared: the night's record above its boss list. */
namespace Recap {
  export type State = import("../main/recap").RecapState;
  export type Night = import("../main/recap/raidNights").RaidNight;
  export type BossNight = import("../main/recap/raidNights").BossNight;
  export type Song = import("../main/recap/raidPull").RaidSong;

  const WIDTH = 1600;
  const MARGIN = 110;
  const TITLE_FONT = '"Bodoni Moda", "Bodoni MT", Didot, Georgia, serif';
  /**
   * Bodoni thins its hairlines as text gets bigger, and they vanish when a chat app shrinks the image.
   * Titles are set at this size and scaled up, which keeps the sturdier small letters.
   */
  const TITLE_SIZE = 18;
  const TITLE = `500 ${TITLE_SIZE}px ${TITLE_FONT}`;
  const BODY_FONT = '"Instrument Sans", "Segoe UI", system-ui, sans-serif';
  const BLACK = "#0a0909";
  const IVORY = "#f3eeea";
  const ASH = "#a69d99";
  const RED = "#b3122b";
  const RED_LIT = "#ff5d6c";

  const RECORD = { x: 1010, y: 560, radius: 700 };
  const HEADLINE_TOP = 1390;
  const HEADLINE_SIZE = 128;
  const BOSS_ROW = 168;

  export async function drawImage(night: Night, guildName: string): Promise<Blob> {
    // A canvas falls back to another font unless each one is loaded first.
    await Promise.all([TITLE, `400 32px ${BODY_FONT}`, `600 32px ${BODY_FONT}`].map((font) => document.fonts.load(font)));

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("The recap image could not be drawn.");
    }

    const headline = wrapText(context, night.headline, TITLE, ((WIDTH - MARGIN * 2) * TITLE_SIZE) / HEADLINE_SIZE);
    const columns = night.bosses.length > 4 ? 2 : 1;
    const rows = Math.ceil(night.bosses.length / columns);
    const listTop = HEADLINE_TOP + (headline.length - 1) * 136 + 170;
    canvas.width = WIDTH;
    canvas.height = listTop + rows * BOSS_ROW + 130;

    context.fillStyle = BLACK;
    context.fillRect(0, 0, canvas.width, canvas.height);
    drawRecord(context, night, guildName);

    context.textAlign = "left";
    context.fillStyle = IVORY;
    headline.forEach((line, index) => writeTitle(context, line, MARGIN, HEADLINE_TOP + index * 136, HEADLINE_SIZE));
    write(
      context,
      `${formatNightDate(night)}. ${describeNight(night)}`,
      MARGIN,
      listTop - 90,
      `400 36px ${BODY_FONT}`,
      ASH
    );

    const columnWidth = (WIDTH - MARGIN * 2 - (columns - 1) * 70) / columns;
    night.bosses.forEach((boss, index) => {
      const x = MARGIN + Math.floor(index / rows) * (columnWidth + 70);
      const top = listTop + (index % rows) * BOSS_ROW;
      drawBoss(context, boss, x, top, columnWidth);
      if (columns === 1) {
        drawPulls(context, night, boss, top + BOSS_ROW - 26);
      }
    });

    write(
      context,
      "Each band on the record is a pull, first pull at the rim. Red bands are kills.",
      MARGIN,
      canvas.height - 64,
      `400 28px ${BODY_FONT}`,
      ASH
    );

    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The recap image could not be made."))), "image/png");
    });
  }

  function drawRecord(context: CanvasRenderingContext2D, night: Night, guildName: string): void {
    const { x, y, radius } = RECORD;
    context.save();
    context.translate(x, y);

    const glow = context.createRadialGradient(0, 0, radius * 0.97, 0, 0, radius * 1.42);
    glow.addColorStop(0, "rgb(214 24 54 / 46%)");
    glow.addColorStop(0.3, "rgb(214 24 54 / 20%)");
    glow.addColorStop(0.65, "rgb(214 24 54 / 6%)");
    glow.addColorStop(1, "rgb(214 24 54 / 0%)");
    context.fillStyle = glow;
    fillCircle(context, radius * 1.42);

    context.fillStyle = "#0c0b0b";
    fillCircle(context, radius);
    context.lineWidth = 1.6;
    context.strokeStyle = "#1f1c1c";
    for (let groove = radius * 0.4; groove < radius * 0.955; groove += 4) {
      strokeCircle(context, groove);
    }
    context.lineWidth = 3;
    context.strokeStyle = "#35302f";
    strokeCircle(context, radius - 2);

    night.grooves.forEach((groove, index) => {
      context.lineWidth = (groove.outer - groove.inner) * radius;
      context.strokeStyle = night.pulls[index].killed ? "rgb(222 28 58 / 82%)" : "rgb(243 238 234 / 11%)";
      strokeCircle(context, ((groove.outer + groove.inner) / 2) * radius);
    });

    // Fine lines over the bands keep them looking like grooves instead of paint.
    context.lineWidth = 1;
    context.strokeStyle = "rgb(0 0 0 / 30%)";
    for (let groove = radius * 0.42; groove < radius * 0.955; groove += 4) {
      strokeCircle(context, groove);
    }

    // The same fixed light as the record in the app. Canvas angles start at 3 o'clock, CSS at 12.
    const sheen = context.createConicGradient(((28 - 90) * Math.PI) / 180, 0, 0);
    const stops: Array<[number, number]> = [[0, 0], [17, 0.3], [40, 0], [168, 0], [194, 0.2], [222, 0], [262, 0], [280, 0.07], [300, 0], [360, 0]];
    stops.forEach(([degrees, alpha]) => sheen.addColorStop(degrees / 360, `rgb(255 226 222 / ${alpha})`));
    context.fillStyle = sheen;
    fillCircle(context, radius);

    context.fillStyle = "#080707";
    fillCircle(context, radius * 0.4);
    context.fillStyle = RED;
    fillCircle(context, radius * 0.37);
    context.lineWidth = 1.5;
    context.strokeStyle = "rgb(243 238 234 / 35%)";
    strokeCircle(context, radius * 0.333);
    strokeCircle(context, radius * 0.1);
    context.fillStyle = BLACK;
    fillCircle(context, radius * 0.018);

    context.textAlign = "center";
    context.fillStyle = IVORY;
    const name = guildName || "Pull Playlist";
    writeTitle(context, name, 0, -radius * 0.145, fitTitle(context, name, 54, radius * 0.48));
    writeTitle(context, new Date(night.id).toLocaleDateString(undefined, { dateStyle: "medium" }), 0, radius * 0.19, 32);
    context.restore();
  }

  function drawBoss(context: CanvasRenderingContext2D, boss: BossNight, x: number, top: number, width: number): void {
    context.fillStyle = "#2b2726";
    context.fillRect(x, top, width, 1.5);
    context.textAlign = "left";
    context.fillStyle = boss.kill ? IVORY : ASH;
    writeTitle(context, boss.bossName, x, top + 60, fitTitle(context, boss.bossName, 48, width));
    const detail = `${describeBoss(boss)}${boss.difficultyId ? `, ${getDifficulty(boss.difficultyId)}` : ""}`;
    write(context, detail, x, top + 102, `400 30px ${BODY_FONT}`, ASH);
    if (boss.kill?.song) {
      const font = `600 30px ${BODY_FONT}`;
      write(context, clipText(context, formatSong(boss.kill.song), font, width), x, top + 142, font, RED_LIT);
    }
  }

  /** One bar per pull at the right edge, as tall as the pull was long. */
  function drawPulls(context: CanvasRenderingContext2D, night: Night, boss: BossNight, bottom: number): void {
    const longest = Math.max(...night.pulls.map((pull) => pull.durationMs));
    const step = Math.min(18, 620 / boss.pullIndexes.length);
    const left = WIDTH - MARGIN - boss.pullIndexes.length * step;
    boss.pullIndexes.forEach((pullIndex, index) => {
      const pull = night.pulls[pullIndex];
      const height = Math.max(8, (pull.durationMs / longest) * 110);
      context.fillStyle = pull.killed ? RED_LIT : "#746b68";
      context.beginPath();
      context.roundRect(left + index * step, bottom - height, step * 0.78, height, [3, 3, 0, 0]);
      context.fill();
    });
  }

  function write(context: CanvasRenderingContext2D, text: string, x: number, baseline: number, font: string, color: string): void {
    context.textAlign = "left";
    context.font = font;
    context.fillStyle = color;
    context.fillText(text, x, baseline);
  }

  function writeTitle(context: CanvasRenderingContext2D, text: string, x: number, baseline: number, size: number): void {
    context.save();
    context.translate(x, baseline);
    context.scale(size / TITLE_SIZE, size / TITLE_SIZE);
    context.font = TITLE;
    context.fillText(text, 0, 0);
    context.restore();
  }

  function wrapText(context: CanvasRenderingContext2D, text: string, font: string, width: number): string[] {
    context.font = font;
    const lines: string[] = [];
    for (const word of text.split(" ")) {
      const line = lines.length > 0 ? `${lines[lines.length - 1]} ${word}` : word;
      if (lines.length > 0 && context.measureText(line).width <= width) {
        lines[lines.length - 1] = line;
      } else {
        lines.push(word);
      }
    }
    return lines;
  }

  function clipText(context: CanvasRenderingContext2D, text: string, font: string, width: number): string {
    context.font = font;
    if (context.measureText(text).width <= width) {
      return text;
    }
    let clipped = text;
    while (clipped && context.measureText(`${clipped}…`).width > width) {
      clipped = clipped.slice(0, -1);
    }
    return `${clipped.trimEnd()}…`;
  }

  /** The wanted size, or the largest that fits the width. */
  function fitTitle(context: CanvasRenderingContext2D, text: string, size: number, width: number): number {
    context.font = TITLE;
    return Math.min(size, (width * TITLE_SIZE) / context.measureText(text).width);
  }

  function fillCircle(context: CanvasRenderingContext2D, radius: number): void {
    context.beginPath();
    context.arc(0, 0, radius, 0, Math.PI * 2);
    context.fill();
  }

  function strokeCircle(context: CanvasRenderingContext2D, radius: number): void {
    context.beginPath();
    context.arc(0, 0, radius, 0, Math.PI * 2);
    context.stroke();
  }

  /* Words shared by the image and the page. */

  export function describeNight(night: Night): string {
    const kills = night.kills === 0 ? "no kills" : countOf(night.kills, "kill");
    return `${countOf(night.pulls.length, "pull")}, ${kills}, ${formatLongDuration(night.combatMs)} in combat.`;
  }

  export function describeBoss(boss: BossNight): string {
    if (boss.kill) {
      return `Killed on pull ${boss.kill.pullNumber} in ${formatDuration(boss.kill.durationMs)}`;
    }
    return `${countOf(boss.pullIndexes.length, "wipe")}, longest ${formatDuration(boss.longestMs)}`;
  }

  export function formatNightDate(night: Night): string {
    return new Date(night.id).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  }

  export function formatSong(song: Song): string {
    return song.artist && !song.title.includes(song.artist) ? `${song.title}, ${song.artist}` : song.title;
  }

  export function getDifficulty(difficultyId: number): string {
    return { 14: "Normal", 15: "Heroic", 16: "Mythic", 17: "Raid Finder" }[difficultyId] ?? "";
  }

  export function formatDuration(durationMs: number): string {
    const seconds = Math.floor(durationMs / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  export function countOf(count: number, label: string): string {
    return `${count} ${label}${count === 1 ? "" : "s"}`;
  }

  function formatLongDuration(durationMs: number): string {
    const minutes = Math.max(1, Math.round(durationMs / 60_000));
    const hours = Math.floor(minutes / 60);
    return [hours > 0 ? `${hours} h` : "", minutes % 60 > 0 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ");
  }
}
