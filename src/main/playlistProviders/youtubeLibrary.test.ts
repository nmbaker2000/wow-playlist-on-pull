import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";

let encryptionAvailable = true;
let openExternal: (url: string) => Promise<void> = async () => {
  throw new Error("Unexpected browser launch");
};

// Outside Electron, require("electron") only returns the binary path, so stand in for the APIs the library uses.
const electronPath = require.resolve("electron");
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: {
    app: {
      getPath: () => {
        throw new Error("Tests must pass an explicit token path");
      }
    },
    safeStorage: {
      isEncryptionAvailable: () => encryptionAvailable,
      encryptString: (value: string) => Buffer.from([...Buffer.from(value, "utf8")].map((byte) => byte ^ 0x5a)),
      decryptString: (value: Buffer) => Buffer.from([...value].map((byte) => byte ^ 0x5a)).toString("utf8")
    },
    shell: {
      openExternal: (url: string) => openExternal(url)
    }
  }
} as unknown as NodeModule;

const {
  YouTubeOAuthTokenStore,
  YouTubePlaylistLibrary,
  buildYouTubeAuthorizationCodeTokenBody,
  buildYouTubeAuthorizationUrl,
  createYouTubeOAuthCallbackServer,
  createYouTubeOAuthPkcePair
} = require("./youtubeLibrary") as typeof import("./youtubeLibrary");

type StoredToken = Parameters<InstanceType<typeof YouTubeOAuthTokenStore>["write"]>[0];

interface RecordedRequest {
  url: URL;
  init?: RequestInit;
}

async function createStore(t: TestContext, token?: StoredToken) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "youtube-library-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, "nested", "token.enc");
  const store = new YouTubeOAuthTokenStore(tokenPath);
  if (token) {
    await store.write(token);
  }
  return { store, tokenPath };
}

function createFetch(...responses: Array<{ status?: number; body: unknown }>) {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    requests.push({ url: new URL(input), init });
    const response = responses.shift();
    assert.ok(response, `Unexpected request to ${input}`);
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function freshToken(): StoredToken {
  return { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: Date.now() + 3_600_000 };
}

function expiredToken(): StoredToken {
  return { ...freshToken(), expiresAt: Date.now() - 1 };
}

test("token store round-trips tokens without writing them in plain text", async (t) => {
  const token = freshToken();
  const { store, tokenPath } = await createStore(t, token);

  assert.deepEqual(await store.read(), token);
  const saved = await readFile(tokenPath, "utf8");
  assert.equal(saved.includes("refresh-1"), false);
  assert.equal(Buffer.from(saved, "base64").includes("refresh-1"), false);

  await store.clear();
  assert.equal(await store.read(), null);
});

test("token store refuses to save refresh tokens without secure storage", async (t) => {
  const { store } = await createStore(t);
  encryptionAvailable = false;
  t.after(() => {
    encryptionAvailable = true;
  });

  await assert.rejects(store.write(freshToken()), /Secure token storage is unavailable/);
  assert.equal(await store.read(), null);
});

test("library state follows the stored refresh token and disconnect", async (t) => {
  const { store } = await createStore(t, freshToken());
  const library = new YouTubePlaylistLibrary(store, createFetch().fetchImpl);

  assert.deepEqual(await library.getState(), {
    connected: true,
    statusLabel: "Playlist library connected",
    canDisconnect: true,
    reconnectRequired: false
  });

  const disconnected = {
    connected: false,
    statusLabel: "Playlist library not connected",
    canDisconnect: false,
    reconnectRequired: false
  };
  assert.deepEqual(await library.disconnect(), disconnected);
  assert.deepEqual(await library.getState(), disconnected);
});

test("lists account playlists across pages", async (t) => {
  const { store } = await createStore(t, freshToken());
  const { fetchImpl, requests } = createFetch(
    {
      body: {
        nextPageToken: "page-2",
        items: [
          {
            id: "PL1",
            snippet: {
              title: "Raid night",
              thumbnails: { default: { url: "default.jpg" }, medium: { url: "medium.jpg" } }
            },
            contentDetails: { itemCount: 12 },
            status: { privacyStatus: "private" }
          }
        ]
      }
    },
    { body: { items: [{ id: "PL2" }] } }
  );

  const playlists = await new YouTubePlaylistLibrary(store, fetchImpl).listAccountPlaylists();

  assert.deepEqual(playlists, [
    {
      providerId: "youtube",
      playlistId: "PL1",
      playlistTitle: "Raid night",
      thumbnailUrl: "medium.jpg",
      privacyStatus: "private",
      videoCount: 12
    },
    {
      providerId: "youtube",
      playlistId: "PL2",
      playlistTitle: "PL2",
      thumbnailUrl: undefined,
      privacyStatus: undefined,
      videoCount: undefined
    }
  ]);
  assert.equal(requests.length, 2);
  for (const { url, init } of requests) {
    assert.equal(url.origin + url.pathname, "https://www.googleapis.com/youtube/v3/playlists");
    assert.equal(url.searchParams.get("mine"), "true");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-1");
  }
  assert.equal(requests[0].url.searchParams.has("pageToken"), false);
  assert.equal(requests[1].url.searchParams.get("pageToken"), "page-2");
});

test("listing playlists requires a connected library", async (t) => {
  const { store } = await createStore(t);
  const { fetchImpl, requests } = createFetch();

  await assert.rejects(
    new YouTubePlaylistLibrary(store, fetchImpl).listAccountPlaylists(),
    /Connect your YouTube playlist library/
  );
  assert.equal(requests.length, 0);
});

test("listing playlists surfaces YouTube API errors", async (t) => {
  const { store } = await createStore(t, freshToken());
  const { fetchImpl } = createFetch({ status: 403, body: { error: { message: "Quota exceeded" } } });

  await assert.rejects(new YouTubePlaylistLibrary(store, fetchImpl).listAccountPlaylists(), /Quota exceeded/);
});

test("refreshes an expired access token and keeps the existing refresh token", async (t) => {
  const { store } = await createStore(t, expiredToken());
  const { fetchImpl, requests } = createFetch(
    { body: { access_token: "access-2", expires_in: 3600 } },
    { body: { items: [] } }
  );
  const library = new YouTubePlaylistLibrary(store, fetchImpl);
  library.setClientCredentialsProvider(() => ({ clientId: "client", clientSecret: "secret" }));

  assert.deepEqual(await library.listAccountPlaylists(), []);

  assert.equal(requests[0].url.href, "https://oauth2.googleapis.com/token");
  assert.deepEqual(Object.fromEntries(requests[0].init?.body as URLSearchParams), {
    client_id: "client",
    client_secret: "secret",
    grant_type: "refresh_token",
    refresh_token: "refresh-1"
  });
  assert.equal(new Headers(requests[1].init?.headers).get("authorization"), "Bearer access-2");
  const saved = await store.read();
  assert.equal(saved?.accessToken, "access-2");
  assert.equal(saved?.refreshToken, "refresh-1");
  assert.ok(saved.expiresAt > Date.now());
});

test("a rejected token refresh disconnects the library and asks to reconnect", async (t) => {
  const { store } = await createStore(t, expiredToken());
  const { fetchImpl } = createFetch({
    status: 400,
    body: { error: "invalid_grant", error_description: "Token has been revoked." }
  });
  const library = new YouTubePlaylistLibrary(store, fetchImpl);
  library.setClientCredentialsProvider(() => ({ clientId: "client" }));

  await assert.rejects(library.listAccountPlaylists(), /needs to be reconnected\. Token has been revoked\./);
  assert.equal((await library.getState()).connected, false);
});

test("lost internet does not disconnect the library", async (t) => {
  const { store } = await createStore(t, expiredToken());
  const library = new YouTubePlaylistLibrary(store, async () => {
    throw new TypeError("fetch failed");
  });
  library.setClientCredentialsProvider(() => ({ clientId: "client" }));

  await assert.rejects(library.listAccountPlaylists(), /fetch failed/);
  assert.equal((await library.getState()).connected, true);
});

test("connect completes the browser sign-in and stores the token", async (t) => {
  const { store } = await createStore(t);
  const { fetchImpl, requests } = createFetch({
    body: { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 }
  });
  const library = new YouTubePlaylistLibrary(store, fetchImpl);
  library.setClientCredentialsProvider(() => ({ clientId: "client" }));

  let authUrl: URL | undefined;
  const originalOpenExternal = openExternal;
  t.after(() => {
    openExternal = originalOpenExternal;
  });
  openExternal = async (url) => {
    authUrl = new URL(url);
    const callbackUrl = new URL(authUrl.searchParams.get("redirect_uri") ?? "");
    callbackUrl.searchParams.set("code", "auth-code");
    callbackUrl.searchParams.set("state", authUrl.searchParams.get("state") ?? "");
    assert.equal((await fetch(callbackUrl)).status, 200);
  };

  assert.equal((await library.connect(null)).connected, true);
  assert.equal((await store.read())?.refreshToken, "refresh-1");

  const body = requests[0].init?.body as URLSearchParams;
  assert.equal(body.get("code"), "auth-code");
  assert.equal(body.get("redirect_uri"), authUrl?.searchParams.get("redirect_uri"));
  assert.equal(
    createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url"),
    authUrl?.searchParams.get("code_challenge")
  );
});

test("PKCE pair matches the RFC 7636 example", () => {
  // Published example from RFC 7636, appendix B.
  const codeVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const fixedRandomBytes = ((size: number) => {
    assert.equal(size, 32);
    return Buffer.from(codeVerifier, "base64url");
  }) as unknown as typeof randomBytes;

  assert.deepEqual(createYouTubeOAuthPkcePair(fixedRandomBytes), {
    codeVerifier,
    codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  });
});

test("authorization URL requests offline read-only access with PKCE", () => {
  const url = buildYouTubeAuthorizationUrl({
    clientId: "client",
    redirectUri: "http://127.0.0.1:1234/oauth2callback",
    state: "state",
    codeChallenge: "challenge"
  });

  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: "client",
    redirect_uri: "http://127.0.0.1:1234/oauth2callback",
    response_type: "code",
    scope: "https://www.googleapis.com/auth/youtube.readonly",
    access_type: "offline",
    prompt: "consent",
    state: "state",
    code_challenge: "challenge",
    code_challenge_method: "S256"
  });
});

test("authorization code body includes the client secret only when configured", () => {
  const options = { code: "code", redirectUri: "http://127.0.0.1/oauth2callback", codeVerifier: "verifier" };
  const withoutSecret = buildYouTubeAuthorizationCodeTokenBody({ ...options, credentials: { clientId: "client" } });
  const withSecret = buildYouTubeAuthorizationCodeTokenBody({
    ...options,
    credentials: { clientId: "client", clientSecret: "secret" }
  });

  assert.deepEqual(Object.fromEntries(withoutSecret), {
    client_id: "client",
    code: "code",
    code_verifier: "verifier",
    grant_type: "authorization_code",
    redirect_uri: "http://127.0.0.1/oauth2callback"
  });
  assert.equal(withSecret.get("client_secret"), "secret");
});

const rejectedCallbacks = [
  { name: "a mismatched state", path: "/oauth2callback?code=code&state=wrong", error: /valid authorization code/ },
  { name: "a missing code", path: "/oauth2callback?state=expected", error: /valid authorization code/ },
  { name: "a denied sign-in", path: "/oauth2callback?error=access_denied&state=expected", error: /access_denied/ },
  { name: "an unknown path", path: "/other?code=code&state=expected", error: /invalid path/ }
];

for (const { name, path: callbackPath, error } of rejectedCallbacks) {
  test(`OAuth callback server rejects ${name}`, async (t) => {
    const server = await createYouTubeOAuthCallbackServer("expected", 10_000);
    t.after(() => server.close());
    const rejection = assert.rejects(server.waitForCode, error);

    assert.equal((await fetch(new URL(callbackPath, server.redirectUri))).status, 400);
    await rejection;
  });
}

test("OAuth callback server times out", async () => {
  const server = await createYouTubeOAuthCallbackServer("expected", 10);

  await assert.rejects(server.waitForCode, /timed out/);
});
