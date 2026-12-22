/** Reads the start time from a YouTube link: t=75, t=75s, t=1m15s, or start=75. */
export function getYouTubeStartSeconds(value: string): number {
  let text: string | null;
  try {
    const { searchParams } = new URL(value.trim());
    text = searchParams.get("t") ?? searchParams.get("start");
  } catch {
    return 0;
  }

  const match = text?.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (!match) {
    return 0;
  }
  const [hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return hours * 3600 + minutes * 60 + seconds;
}

/** Resolves with the videos a playlist page shows, in order, or with none after five seconds. */
export function createPlaylistVideosScript(playlistId: string): string {
  return `(() => new Promise((resolve) => {
    const readVideoIds = () => {
      const ids = new Set();
      for (const link of document.querySelectorAll("a[href*='/watch?']")) {
        try {
          const url = new URL(link.href);
          const videoId = url.searchParams.get("v");
          if (videoId && url.searchParams.get("list") === ${JSON.stringify(playlistId)}) {
            ids.add(videoId);
          }
        } catch {
          // Ignore malformed links rendered by YouTube experiments.
        }
      }
      return [...ids];
    };
    const startedAt = Date.now();
    const check = () => {
      const ids = readVideoIds();
      if (ids.length > 0 || Date.now() - startedAt > 5000) {
        resolve(ids);
        return;
      }
      setTimeout(check, 250);
    };
    check();
  }))();`;
}

export function createPlayPlaylistVideoScript(playlistId: string, videoId: string): string {
  return `(() => {
    for (const link of document.querySelectorAll("a[href*='/watch?']")) {
      try {
        const url = new URL(link.href);
        if (url.searchParams.get("v") === ${JSON.stringify(videoId)} && url.searchParams.get("list") === ${JSON.stringify(playlistId)}) {
          link.click();
          return true;
        }
      } catch {
        // Ignore malformed links rendered by YouTube experiments.
      }
    }
    return false;
  })();`;
}
