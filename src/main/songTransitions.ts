import { normalizePlaybackVolume } from "./playerVolume";

/**
 * Scripts that run inside a player window. Each new fade or watch replaces the one before it,
 * so quick changes in a fight cannot leave two of them fighting over the volume.
 */

/** Fades out and pauses where the song is, so it can carry on later. */
export function createHoldScript(fadeMs: number): string {
  return createFadeScript({ from: null, to: 0, fadeMs, before: "", after: "media.pause();" });
}

/** Carries on from where createHoldScript stopped, unless the song had already ended. */
export function createResumeScript(volume: number, fadeMs: number): string {
  return createFadeScript({
    from: 0,
    to: normalizePlaybackVolume(volume),
    fadeMs,
    before: "if (!media.ended) media.play().catch(() => undefined);",
    after: ""
  });
}

/** Resolves true once the song has ended and nothing follows it, or false when a fade out replaces it. */
export function createWatchEndScript(): string {
  return `(() => new Promise((resolve) => {
    window.songWatchStop?.();
    let endedChecks = 0;
    const finish = (value) => {
      clearInterval(timer);
      window.songWatchStop = undefined;
      resolve(value);
    };
    const timer = setInterval(() => {
      const media = document.querySelector("video, audio");
      endedChecks = media && media.ended ? endedChecks + 1 : 0;
      if (endedChecks >= 3) finish(true);
    }, 400);
    window.songWatchStop = () => finish(false);
  }))();`;
}

export function createStopWatchScript(): string {
  return "window.songWatchStop?.(); undefined;";
}

function createFadeScript(input: {
  from: number | null;
  to: number;
  fadeMs: number;
  before: string;
  after: string;
}): string {
  return `(() => new Promise((resolve) => {
    window.songFadeStop?.();
    const media = document.querySelector("video, audio");
    if (!media) {
      resolve(false);
      return;
    }
    const from = ${JSON.stringify(input.from)} ?? media.volume;
    const to = ${JSON.stringify(input.to)};
    const startedAt = Date.now();
    const finish = (value) => {
      clearInterval(timer);
      window.songFadeStop = undefined;
      resolve(value);
    };
    media.volume = from;
    ${input.before}
    const timer = setInterval(() => {
      const progress = Math.min(1, (Date.now() - startedAt) / ${JSON.stringify(Math.max(1, input.fadeMs))});
      media.volume = from + (to - from) * progress;
      if (progress === 1) {
        ${input.after}
        finish(true);
      }
    }, 30);
    window.songFadeStop = () => finish(false);
  }))();`;
}
