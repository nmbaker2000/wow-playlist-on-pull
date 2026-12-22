import type { PlaylistProviderId } from "./playlistProviders";
import { withTimeout } from "./withTimeout";
import { configureYouTubeSessionPrivacy } from "./youtubeSessionPrivacy";

/** The filter lists may be slow to download. A pull cannot wait for them any longer than this. */
const YOUTUBE_PRIVACY_WAIT_MS = 8_000;
let youtubePrivacyReady: Promise<void> | null = null;

/** Sets up request blocking for YouTube once, and tells when it is done. */
export function prepareYouTubePrivacy(): Promise<void> {
  youtubePrivacyReady ??= configureYouTubeSessionPrivacy();
  return youtubePrivacyReady;
}

export async function waitForYouTubePrivacy(): Promise<void> {
  await withTimeout(prepareYouTubePrivacy(), YOUTUBE_PRIVACY_WAIT_MS, "The filter lists are slow").catch(() => undefined);
}

export async function waitForProviderPrivacy(providerId: PlaylistProviderId): Promise<void> {
  if (providerId === "youtube") {
    await waitForYouTubePrivacy();
  }
}
