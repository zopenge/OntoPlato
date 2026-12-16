import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const require = createRequire(new URL("../apps/workbench/package.json", import.meta.url));

test("native Vite proxy preserves encoded queries, authentication routes and streaming responses", { timeout: 20000 }, async t => {
  const { nativeServer } = await import("../apps/workbench/web/win10-proxy.mjs");
  const { createServer: viteServer } = await import(pathToFileURL(join(dirname(require.resolve("vite/package.json")), "dist/node/index.js")).href);
  const backend = createServer((req, res) => {
    if (req.url.startsWith("/headers?")) {
      res.end(JSON.stringify({ url: req.url, token: req.headers.tk, key: req.headers["x-api-key"], language: req.headers["accept-language"] }));
      return;
    }
    if (req.url === "/api/browser-events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "X-Connection-Id": "ready" });
      res.flushHeaders();
      req.on("close", () => res.end());
      return;
    }
    if (req.url === "/api/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: first\n\n");
      req.on("close", () => res.end());
    } else res.end(req.url);
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  t.after(() => { backend.closeAllConnections(); backend.close(); });
  const port = String(backend.address().port);
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const webPort = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const server = await viteServer({ configFile: false, server: {
    ...nativeServer({ PORT: port, SERVER_PORT: port, DEV_WEB_PORT: String(webPort) }),
  } });
  t.after(() => server.close());
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  for (const [input, expected] of [
    ["/api/auth/publicKey?locale=en", "/sso/publicKey?locale=en"],
    ["/api/data-query/health?value=a%2Fb&value=c%26d", "/health?value=a%2Fb&value=c%26d"],
    ["/data-agent/sso/publicKey?x=1", "/sso/publicKey?x=1"],
    ["/api/health?x=1", "/api/health?x=1"],
    ["/mcp?x=1", "/mcp?x=1"],
    ["/apps-sdk/current/sdk.json", "/apps-sdk/current/sdk.json"],
  ]) assert.equal(await (await fetch(base + input)).text(), expected);
  const query = "?tk=a+b%2B%2Fc==&tk=other&apiKey=x%26y&locale=zh%2DCN";
  const headers = async (suffix, values) => (await fetch(base + "/api/data-query/headers" + suffix, { headers: values })).json();
  assert.deepEqual(await headers(query, { "accept-language": "" }), {
    url: "/headers" + query, token: "a+b%2B%2Fc==", key: "x%26y", language: "zh%2DCN",
  });
  assert.deepEqual(await headers(query, { tk: "explicit", "x-api-key": "other", "accept-language": "en" }), {
    url: "/headers" + query, token: "explicit", key: "other", language: "en",
  });
  assert.equal((await headers("?TK=first&tk=second")).token, "first");
  assert.equal((await headers("?apiKey=%E4%B8%AD%0A")).key, "%E4%B8%AD%0A");
  const stream = await fetch(base + "/api/stream");
  const reader = stream.body.getReader();
  const first = await reader.read();
  assert.equal(new TextDecoder().decode(first.value), "data: first\n\n");
  await reader.cancel();
  const idle = await fetch(base + "/api/browser-events", { signal: AbortSignal.timeout(2000) });
  assert.equal(idle.headers.get("x-connection-id"), "ready");
  await idle.body.cancel();
  assert.equal(server.config.server.hmr.clientPort, undefined);
});
