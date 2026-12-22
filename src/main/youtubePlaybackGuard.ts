export interface PlaybackSample {
  paused: boolean;
  currentTime: number;
}

export interface WaitForPlaybackStartOptions {
  sample: () => Promise<PlaybackSample | null>;
  isCancelled: () => boolean;
  wait: (ms: number) => Promise<void>;
  timeoutMs?: number;
  intervalMs?: number;
}

export type PlaybackStartResult = "started" | "stalled" | "cancelled";

/** A paused video counts as cancelled, because the person may have paused it. */
export async function waitForPlaybackStart(options: WaitForPlaybackStartOptions): Promise<PlaybackStartResult> {
  const intervalMs = options.intervalMs ?? 1000;
  const attempts = Math.ceil((options.timeoutMs ?? 15_000) / intervalMs);
  let previous: PlaybackSample | null = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await options.wait(intervalMs);
    if (options.isCancelled()) {
      return "cancelled";
    }

    const current = await options.sample();
    if (current && previous && current.currentTime > previous.currentTime) {
      return "started";
    }
    previous = current;
  }

  return options.isCancelled() || previous?.paused ? "cancelled" : "stalled";
}
