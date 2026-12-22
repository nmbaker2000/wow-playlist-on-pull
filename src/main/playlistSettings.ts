import { randomUUID } from "node:crypto";
import { getPlaylistProvider } from "./playlistProviders";
import {
  migratePlaylistRuleSettings,
  normalizePlaylistSelection,
  type PlaylistRule,
  type PlaylistRuleSettings
} from "./playlistRules";

export function validatePlaylistSettings(
  defaultPlaylist: PlaylistRuleSettings,
  playlistRules: PlaylistRule[]
): void {
  validatePlaylistInput(defaultPlaylist, "Default playlist");

  for (const rule of playlistRules) {
    validatePlaylistInput(rule, `Boss cue "${rule.label || rule.encounterName || rule.encounterId || "unnamed"}"`);
    if (!rule.encounterId?.trim() && !rule.encounterName?.trim()) {
      throw new Error("Each encounter playlist needs an encounter ID or name.");
    }
  }
}

export function normalizePlaylistSettings(settings: PlaylistRuleSettings): PlaylistRuleSettings {
  const migrated = migratePlaylistRuleSettings(settings);
  const selection = normalizePlaylistSelection(
    migrated.selection,
    migrated.providerId,
    migrated.playlistUrlOrId
  );

  return {
    providerId: selection.providerId,
    playlistUrlOrId: selection.playlistUrlOrId,
    selection
  };
}

export function normalizePlaylistRule(rule: PlaylistRule): PlaylistRule {
  const settings = normalizePlaylistSettings(rule);

  return {
    id: rule.id.trim() || randomUUID(),
    label: rule.label.trim() || rule.encounterName?.trim() || rule.encounterId?.trim() || "Encounter playlist",
    providerId: settings.providerId,
    playlistUrlOrId: settings.playlistUrlOrId,
    selection: settings.selection,
    encounterId: rule.encounterId?.trim() || undefined,
    encounterName: rule.encounterName?.trim() || undefined,
    isDefault: false
  };
}

function validatePlaylistInput(settings: PlaylistRuleSettings, context: string): void {
  const normalized = migratePlaylistRuleSettings(settings);
  try {
    getPlaylistProvider(normalized.providerId).buildPlaybackUrl(normalized.selection);
  } catch (error) {
    const provider = getPlaylistProvider(normalized.providerId);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${context} (${provider.label}): ${message}`);
  }
}
