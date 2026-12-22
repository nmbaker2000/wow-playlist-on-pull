import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createTcpServer, type Server } from "node:net";
import test, { type TestContext } from "node:test";
import { parseStreamPlaylist, resolveStreamTracks } from "./streamResolver";

async function listen(t: TestContext, server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function serve(t: TestContext, handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  t.after(() => server.closeAllConnections());
  return listen(t, server);
}

test("plays a radio stream live, under the station's own name, and hangs up after checking it", async (t) => {
  let closed: () => void = () => undefined;
  const hungUp = new Promise<void>((resolve) => (closed = resolve));
  const host = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "audio/mpeg", "icy-name": "Raid FM" });
    const timer = setInterval(() => response.write(Buffer.alloc(1024)), 10);
    response.on("close", () => {
      clearInterval(timer);
      closed();
    });
  });

  assert.deepEqual(await resolveStreamTracks(`${host}/live`), [
    { title: "Raid FM", originalPath: `${host}/live`, fileUrl: `${host}/live`, live: true }
  ]);
  await hungUp;
});

test("plays a linked audio file as a normal track", async (t) => {
  const host = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "audio/mpeg", "content-length": "4" });
    response.end("song");
  });

  const [track] = await resolveStreamTracks(`${host}/Boss%20Theme.mp3`);
  assert.equal(track.title, "Boss Theme");
  assert.equal(track.live, false);
  assert.equal((await resolveStreamTracks(`${host}/a.mp3`, "My name"))[0].title, "My name");
});

test("opens .pls and .m3u station files", async (t) => {
  const host = await serve(t, (request, response) => {
    const isPls = request.url === "/station.pls";
    response.writeHead(200, { "content-type": isPls ? "audio/x-scpls" : "text/plain" });
    response.end(
      isPls
        ? "[playlist]\r\nNumberOfEntries=2\r\nFile1=http://a.test/live\r\nTitle1=Main\r\nLength1=-1\r\nFile2=http://b.test/live\r\n"
        : "#EXTM3U\n#EXTINF:215,Pull, Part 2\nsongs/pull.mp3\n\nfile:///C:/secret.mp3\nhttps://c.test/live\n"
    );
  });

  assert.deepEqual(
    (await resolveStreamTracks(`${host}/station.pls`)).map(({ title, fileUrl, live }) => ({ title, fileUrl, live })),
    [
      { title: "Main", fileUrl: "http://a.test/live", live: true },
      { title: "b.test", fileUrl: "http://b.test/live", live: true }
    ]
  );
  assert.deepEqual(
    (await resolveStreamTracks(`${host}/station.m3u`)).map(({ title, fileUrl, live }) => ({ title, fileUrl, live })),
    [
      { title: "Pull, Part 2", fileUrl: `${host}/songs/pull.mp3`, live: false },
      { title: "c.test", fileUrl: "https://c.test/live", live: true }
    ]
  );
});

test("says what is wrong with a link that cannot play", async (t) => {
  const host = await serve(t, (request, response) => {
    response.writeHead(request.url === "/gone" ? 404 : 200, { "content-type": "text/html" });
    response.end("<html></html>");
  });

  await assert.rejects(resolveStreamTracks(`${host}/gone`), /answered with error 404/);
  await assert.rejects(resolveStreamTracks(`${host}/page`), /opens a web page, not audio/);
  await assert.rejects(resolveStreamTracks("http://127.0.0.1:1/live"), /Could not reach 127\.0\.0\.1:1/);
  await assert.rejects(resolveStreamTracks("file:///C:/song.mp3"), /starts with https/);
  assert.throws(() => parseStreamPlaylist("#EXTM3U\n#EXT-X-TARGETDURATION:6\na.ts", host), /HLS/);
});

test("accepts old radio servers that do not answer in proper HTTP", async (t) => {
  const host = await listen(
    t,
    createTcpServer((socket) => {
      socket.on("error", () => undefined);
      socket.end("ICY 200 OK\r\nicy-name:Old FM\r\ncontent-type:audio/mpeg\r\n\r\n");
    })
  );

  assert.equal((await resolveStreamTracks(`${host}/`))[0].live, true);
});
