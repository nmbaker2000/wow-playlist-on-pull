const COMBAT_LOG_FILE_NAME = /^WoWCombatLog(?:-\d{6}_\d{6})?\.txt$/i;

export function isCombatLogFileName(fileName: string): boolean {
  return COMBAT_LOG_FILE_NAME.test(fileName);
}
