/** Raw measurements of one song, made by the analyzer page. One entry in `power` and `bass` per block. */
export interface SongMeasurement {
  durationSeconds: number;
  blockSeconds: number;
  /** Mean square of the song, weighted for how loud it sounds (ITU-R BS.1770). */
  power: number[];
  /** Mean square of the part below 150 Hz. */
  bass: number[];
  /** Highest sample, where 1 is full scale. */
  peak: number;
}

export interface SongAnalysis {
  durationSeconds: number;
  /** Where the song hits. */
  dropSeconds: number;
  /** Integrated loudness in LUFS. */
  loudness: number;
  peak: number;
  /** The song's shape for drawing, 0 to 100. */
  bars: number[];
}

/** YouTube plays at this loudness too, so files and videos match. */
export const TARGET_LOUDNESS = -14;
const MAX_BOOST_DB = 9;
const PEAK_CEILING_DB = -1;
const SILENCE_DB = -70;
const BAR_COUNT = 160;

const SECONDS_BEFORE_DROP = 4;
const SECONDS_AFTER_DROP = 6;
/** The smallest jump that counts as a drop. */
const MIN_DROP_SCORE = 6;
/** A drop must reach nearly the loudest level in the song. */
const DROP_LEVEL_MARGIN_DB = 3;

export function analyzeSong(measurement: SongMeasurement): SongAnalysis {
  return {
    durationSeconds: measurement.durationSeconds,
    dropSeconds: findDrop(measurement),
    loudness: measureLoudness(measurement),
    peak: measurement.peak,
    bars: createBars(measurement)
  };
}

/** The gain that brings a song to the target. A boost never pushes the song into clipping. */
export function getLoudnessGainDb(analysis: Pick<SongAnalysis, "loudness" | "peak">): number {
  if (analysis.loudness <= SILENCE_DB) {
    return 0;
  }

  const headroom = Math.max(0, PEAK_CEILING_DB - 20 * Math.log10(Math.max(analysis.peak, 1e-6)));
  return Math.min(TARGET_LOUDNESS - analysis.loudness, headroom, MAX_BOOST_DB);
}

/**
 * Finds the moment where the song goes from held back to full force. The bass coming back counts
 * as well as the loudness, because a build-up is often loud but thin. Of several similar drops the
 * first one wins. A song that is loud from the start has no drop, so it starts at its first sound.
 */
export function findDrop({ power, bass, blockSeconds, durationSeconds }: SongMeasurement): number {
  const before = Math.round(SECONDS_BEFORE_DROP / blockSeconds);
  const after = Math.round(SECONDS_AFTER_DROP / blockSeconds);
  const powerMean = createRangeMean(power);
  const bassMean = createRangeMean(bass);

  const levels: number[] = [];
  for (let index = 0; index + after <= power.length; index += 1) {
    levels.push(toDb(powerMean(index, index + after)));
  }
  const loudest = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.95)] ?? SILENCE_DB;
  const firstSound = Math.max(0, power.findIndex((value) => toDb(value) > loudest - 25)) * blockSeconds;

  const lastStart = Math.min(levels.length - 1, (durationSeconds * 0.7) / blockSeconds);
  const candidates: Array<{ index: number; score: number }> = [];
  for (let index = Math.round(1 / blockSeconds); index <= lastStart; index += 1) {
    if (levels[index] < loudest - DROP_LEVEL_MARGIN_DB) {
      continue;
    }
    const from = Math.max(0, index - before);
    const loudRise = levels[index] - toDb(powerMean(from, index));
    const bassRise = toDb(bassMean(index, index + after)) - toDb(bassMean(from, index));
    candidates.push({ index, score: clamp(loudRise, 0, 12) + 0.75 * clamp(bassRise, 0, 12) });
  }

  const best = candidates.reduce((highest, { score }) => Math.max(highest, score), 0);
  const first = candidates.find(({ score }) => score >= best * 0.65);
  if (!first || best < MIN_DROP_SCORE) {
    return firstSound;
  }

  // The averages look ahead, so they rise up to six seconds before the hit. Find the hit itself: first
  // over whole seconds, so that a single drum beat cannot win, and then to the block.
  const findSharpestRise = (from: number, to: number, seconds: number): number => {
    const step = Math.round(seconds / blockSeconds);
    let sharpest = -Infinity;
    let position = from;
    for (let index = Math.max(step, from); index <= to; index += 1) {
      const rise =
        toDb(powerMean(index, index + step)) - toDb(powerMean(index - step, index)) +
        toDb(bassMean(index, index + step)) - toDb(bassMean(index - step, index));
      if (rise > sharpest) {
        sharpest = rise;
        position = index;
      }
    }
    return position;
  };
  const near = Math.round(0.25 / blockSeconds);
  const hit = findSharpestRise(first.index, first.index + after, 1);
  const drop = findSharpestRise(hit - near, hit + near, 0.1);
  // One block early, so the first hit is never clipped.
  return Math.max(0, drop - 1) * blockSeconds;
}

/** Integrated loudness: 400 ms windows, ignoring silence and passages far below the average. */
export function measureLoudness({ power, blockSeconds }: Pick<SongMeasurement, "power" | "blockSeconds">): number {
  const size = Math.max(1, Math.round(0.4 / blockSeconds));
  const hop = Math.max(1, Math.round(0.1 / blockSeconds));
  const mean = createRangeMean(power);
  const windows: number[] = [];
  for (let index = 0; index + size <= power.length; index += hop) {
    windows.push(mean(index, index + size));
  }

  const audible = windows.filter((value) => toDb(value) > SILENCE_DB);
  const gate = toDb(average(audible)) - 10;
  return toDb(average(audible.filter((value) => toDb(value) > gate)));
}

function createBars({ power, durationSeconds, blockSeconds }: SongMeasurement): number[] {
  const mean = createRangeMean(power);
  // Only the first part of a very long file is measured. The bars still span the whole song.
  const totalBlocks = Math.max(power.length, durationSeconds / blockSeconds);
  const levels = Array.from({ length: BAR_COUNT }, (_item, index) => {
    const from = Math.floor((index * totalBlocks) / BAR_COUNT);
    const to = Math.max(from + 1, Math.floor(((index + 1) * totalBlocks) / BAR_COUNT));
    return Math.sqrt(mean(from, to));
  });
  const highest = Math.max(...levels, 1e-6);
  return levels.map((level) => Math.round((level / highest) * 100));
}

/** Returns a function that gives the mean of any range in constant time. */
function createRangeMean(values: number[]): (from: number, to: number) => number {
  const sums = new Float64Array(values.length + 1);
  values.forEach((value, index) => {
    sums[index + 1] = sums[index] + value;
  });
  return (from, to) => {
    const end = Math.min(to, values.length);
    return end > from ? (sums[end] - sums[from]) / (end - from) : 0;
  };
}

function average(values: number[]): number {
  return values.length > 0 ? values.reduce((total, value) => total + value, 0) / values.length : 0;
}

function toDb(power: number): number {
  return Math.max(SILENCE_DB, -0.691 + 10 * Math.log10(Math.max(power, 1e-12)));
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
