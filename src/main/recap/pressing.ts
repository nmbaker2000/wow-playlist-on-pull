/** One pull as a band on the record. Radii are fractions of the record's radius. */
export interface Groove {
  outer: number;
  inner: number;
}

/** The playable part of the record: inside the rim and outside the label. */
const OUTER_EDGE = 0.95;
const INNER_EDGE = 0.42;
/** A short night leaves blank vinyl instead of stretching one pull over the whole side. */
const MAX_WIDTH_PER_MINUTE = 0.018;
const GAP_SHARE = 0.16;

/**
 * Cuts a night into a record, from the rim inwards like a needle would play it.
 * A band is as wide as its pull was long, and a new boss starts after a wider gap.
 */
export function pressRecord(pulls: Array<{ durationMs: number; group: string }>): Groove[] {
  const totalMinutes = pulls.reduce((total, pull) => total + pull.durationMs, 0) / 60_000;
  if (totalMinutes <= 0) {
    return [];
  }

  const width = Math.min(OUTER_EDGE - INNER_EDGE, totalMinutes * MAX_WIDTH_PER_MINUTE);
  const gapUnits = pulls.map<number>((pull, index) =>
    index === 0 ? 0 : pull.group === pulls[index - 1].group ? 1 : 2.5
  );
  const totalGapUnits = gapUnits.reduce((total, units) => total + units, 0);
  const gap = totalGapUnits > 0 ? Math.min(0.008, (width * GAP_SHARE) / totalGapUnits) : 0;
  const perMinute = (width - gap * totalGapUnits) / totalMinutes;

  let radius = OUTER_EDGE;
  return pulls.map((pull, index) => {
    const outer = radius - gap * gapUnits[index];
    const inner = outer - (pull.durationMs / 60_000) * perMinute;
    radius = inner;
    return { outer, inner };
  });
}
