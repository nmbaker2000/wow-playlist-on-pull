/** What the music does when a pull ends: the record slows to a stop, fades out, or is cut. */
export type PullEnding = "record" | "fade" | "cut";

/** How the music starts and ends around a pull. */
export interface PullFeel {
  /** Start each local song at its drop instead of its first second. */
  startAtDrop: boolean;
  /** Play local songs at the same loudness. */
  evenLoudness: boolean;
  ending: PullEnding;
  /** Keep the player window off the screen while it plays. */
  hidePlayer: boolean;
}

const ENDINGS: PullEnding[] = ["record", "fade", "cut"];

export function createDefaultPullFeel(): PullFeel {
  return { startAtDrop: true, evenLoudness: true, ending: "record", hidePlayer: false };
}

export function normalizePullFeel(value: unknown): PullFeel {
  const defaults = createDefaultPullFeel();
  const raw = (typeof value === "object" && value !== null ? value : {}) as Partial<Record<keyof PullFeel, unknown>>;
  const readFlag = (key: "startAtDrop" | "evenLoudness" | "hidePlayer") =>
    typeof raw[key] === "boolean" ? raw[key] : defaults[key];

  return {
    startAtDrop: readFlag("startAtDrop"),
    evenLoudness: readFlag("evenLoudness"),
    ending: ENDINGS.find((ending) => ending === raw.ending) ?? defaults.ending,
    hidePlayer: readFlag("hidePlayer")
  };
}
