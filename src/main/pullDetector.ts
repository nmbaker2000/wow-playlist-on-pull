export type PullEventType = "pull-started" | "pull-ended";

export interface PullEvent {
  type: PullEventType;
  timestamp: string;
  encounterId?: string;
  encounterName?: string;
  difficultyId?: number;
  groupSize?: number;
  rawLine: string;
}

const RETAIL_RAID_DIFFICULTY_IDS = new Set([14, 15, 16, 17]);
const MAX_DUNGEON_GROUP_SIZE = 5;

export class PullDetector {
  private activePull: PullEvent | null = null;

  acceptLine(line: string): PullEvent | null {
    if (!isEncounterLine(line)) {
      return null;
    }

    const parsed = parseCombatLogLine(line);
    if (!parsed) {
      return null;
    }

    if (parsed.eventName === "ENCOUNTER_START") {
      const encounterId = parsed.fields[0];
      // A pull whose end was never logged must not block the next boss.
      if (this.activePull && encounterId === this.activePull.encounterId) {
        return null;
      }

      const encounterName = stripQuotes(parsed.fields[1]);
      const difficultyId = parseNumericField(parsed.fields[2]);
      const groupSize = parseNumericField(parsed.fields[3]);
      if (!isRaidPull(difficultyId, groupSize)) {
        return null;
      }

      this.activePull = {
        type: "pull-started",
        timestamp: parsed.timestamp,
        encounterId,
        encounterName,
        difficultyId,
        groupSize: groupSize ?? undefined,
        rawLine: line
      };
      return this.activePull;
    }

    if (parsed.eventName === "ENCOUNTER_END") {
      if (!this.activePull) {
        return null;
      }

      const encounterId = parsed.fields[0];
      if (this.activePull.encounterId && encounterId !== this.activePull.encounterId) {
        return null;
      }

      this.activePull = null;
      return {
        type: "pull-ended",
        timestamp: parsed.timestamp,
        encounterId,
        encounterName: stripQuotes(parsed.fields[1]),
        difficultyId: parseNumericField(parsed.fields[2]) ?? undefined,
        groupSize: parseNumericField(parsed.fields[3]) ?? undefined,
        rawLine: line
      };
    }

    return null;
  }

  /** Ends a pull that the log says nothing more about, such as when the game closed in the middle of it. */
  endUnfinishedPull(): PullEvent | null {
    const pull = this.activePull;
    this.activePull = null;
    return pull && { ...pull, type: "pull-ended" };
  }
}

/** Raid modes with IDs outside the usual four exist, so any group too big for a dungeon counts as a raid. */
function isRaidPull(difficultyId: number | null, groupSize: number | null): difficultyId is number {
  if (difficultyId === null) {
    return false;
  }

  return RETAIL_RAID_DIFFICULTY_IDS.has(difficultyId) || (groupSize ?? 0) > MAX_DUNGEON_GROUP_SIZE;
}

function isEncounterLine(line: string): boolean {
  return line.includes("  ENCOUNTER_START,") || line.includes("  ENCOUNTER_END,");
}

interface ParsedCombatLogLine {
  timestamp: string;
  eventName: string;
  fields: string[];
}

export function parseCombatLogLine(line: string): ParsedCombatLogLine | null {
  const separatorIndex = line.indexOf("  ");
  if (separatorIndex === -1) {
    return null;
  }

  const timestamp = line.slice(0, separatorIndex).trim();
  const payload = line.slice(separatorIndex).trim();
  const fields = splitCsvPayload(payload);
  const eventName = fields.shift();

  if (!timestamp || !eventName) {
    return null;
  }

  return { timestamp, eventName, fields };
}

function splitCsvPayload(payload: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < payload.length; index += 1) {
    const char = payload[index];

    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }

    if (char === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
      continue;
    }

    current += char;
  }

  fields.push(current.trim());
  return fields;
}

function stripQuotes(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  return value.replace(/^"|"$/g, "");
}

function parseNumericField(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
