import { parseCombatLogLine, type PullEvent } from "../pullDetector";
import type { PullEnding } from "./pullFeelSettings";

const ENDING_MS: Record<PullEnding, number> = { record: 1_500, fade: 2_500, cut: 0 };

interface EndingWebContents {
  executeJavaScript(script: string): Promise<unknown>;
}

/** The last field of ENCOUNTER_END is 1 when the boss died. */
export function isKill(event: PullEvent): boolean {
  return event.type === "pull-ended" && parseCombatLogLine(event.rawLine)?.fields[4] === "1";
}

/** A record grinding to a halt is a wipe joke, so a kill fades out instead, and so does a song that another one follows. */
export function chooseEnding(ending: PullEnding, event?: PullEvent, isSongNext = false): PullEnding {
  return ending === "record" && (isSongNext || (event && isKill(event))) ? "fade" : ending;
}

/** Works on any player page, YouTube or local. Music that is already paused is left alone. */
export function createEndingScript(ending: PullEnding): string {
  return `(() => new Promise((resolve) => {
    const media = document.querySelector("video, audio");
    const duration = ${ENDING_MS[ending]};
    if (!media || media.paused || duration === 0) {
      resolve();
      return;
    }
    const volume = media.volume;
    const startedAt = performance.now();
    if (${ending === "record"}) {
      media.preservesPitch = false;
    }
    const timer = setInterval(() => {
      const progress = Math.min(1, (performance.now() - startedAt) / duration);
      if (${ending === "record"}) {
        const speed = Math.max(0.07, 1 - progress);
        media.playbackRate = speed;
        document.querySelector(".label")?.getAnimations?.().forEach((turn) => { turn.playbackRate = speed; });
        media.volume = volume * (1 - progress ** 4);
      } else {
        media.volume = volume * (1 - progress) ** 2;
      }
      if (progress === 1 || media.paused) {
        clearInterval(timer);
        media.pause();
        resolve();
      }
    }, 25);
  }))();`;
}

export async function playEnding(webContents: EndingWebContents, ending: PullEnding): Promise<void> {
  if (ending === "cut") {
    return;
  }

  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    webContents.executeJavaScript(createEndingScript(ending)).catch(() => undefined),
    new Promise((resolve) => {
      timer = setTimeout(resolve, ENDING_MS[ending] + 1_000);
    })
  ]);
  clearTimeout(timer);
}
