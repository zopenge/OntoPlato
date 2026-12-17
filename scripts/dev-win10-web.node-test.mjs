import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const require = createRequire(new URL("../apps/workbench/package.json", import.meta.url));

test("native Vite proxy preserves encoded queries, authentication routes and streaming responses", { timeout: 20000 }, async t => {
  const { nativeServer, nativeAppEntries } = await import("../apps/workbench/web/win10-proxy.mjs");
  const { createServer: viteServer } = await import(pathToFileURL(join(dirname(require.resolve("vite/package.json")), "dist/node/index.js")).href);
  let domainId = "1";
  let editorRequests = 0;
  let pendingCheck;
  const backend = createServer((req, res) => {
    if (req.url === pendingCheck?.url) {
      pendingCheck.resolve(res);
      return;
    }
    if (["/sso/verify", "/sso/verifyByApiKey"].includes(req.url) && req.method === "POST") {
      if (req.url === "/sso/verify" && req.headers.tk !== "test-entry") return res.writeHead(401).end();
      if (req.url === "/sso/verifyByApiKey" && req.headers["x-api-key"] !== "test-key") return res.writeHead(401).end();
      return res.end(JSON.stringify({ success: true, data: { id: "owner", domainId } }));
    }
    if (req.url === "/internal/app-entry") {
      if (!["test-entry", "test-key"].includes(req.headers["x-app-credential"])) return res.writeHead(401).end();
      const uri = req.headers["x-app-request-uri"];
      if (!uri.startsWith("/apps/app-example/")) return res.writeHead(403).end();
      return res.writeHead(204, {
        "X-App-Route-Kind": "connected",
        "X-App-Upstream": `http://127.0.0.1:${port}`,
        "X-App-Proxy-Path": uri.slice("/apps/app-example".length),
      }).end();
    }
    if (req.url.startsWith("/editor?")) {
      editorRequests++;
      req.setEncoding("utf8");
      let text = "";
      req.on("data", data => { text += data; });
      req.on("end", () => res.end(JSON.stringify([req.method, req.url, req.headers["x-forwarded-prefix"], text])));
      return;
    }
    if (req.url.startsWith("/headers?")) {
      const app = req.headers["x-forwarded-prefix"] ? {
        host: req.headers.host, forwardedHost: req.headers["x-forwarded-host"],
        proto: req.headers["x-forwarded-proto"], requestedWith: req.headers["x-requested-with"],
        address: req.headers["x-real-ip"], forwardedFor: req.headers["x-forwarded-for"],
      } : {};
      res.end(JSON.stringify({ url: req.url, token: req.headers.tk, key: req.headers["x-api-key"], language: req.headers["accept-language"], ...app }));
      return;
    }
    if (req.url === "/api/browser-events") {
      res.writeHead(200, { "Content-Type": "Text/Event-Stream", "X-Connection-Id": "ready" });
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
  const env = { PORT: port, SERVER_PORT: port, DEV_WEB_PORT: String(webPort),
    ONTOMATO_APP_UPSTREAMS: JSON.stringify({ 1: [`http://127.0.0.1:${port}`], 2: [] }) };
  // The proxy needs real HTTP streams, but no file watcher or workspace dependency scan.
  const server = await viteServer({ configFile: false, server: { ...nativeServer(env), watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [nativeAppEntries(env)] });
  t.after(() => server.close());
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  const path = "/apps/app-example/editor?scene=a%2Fb&mode=full";
  const headersForEntry = { cookie: "other=ignore; ontomato_app_entry=test-entry" };
  assert.equal((await fetch(base + path)).status, 401);
  assert.equal((await fetch(base + "/apps/app-other/", { headers: headersForEntry })).status, 403);
  const saved = await fetch(base + path, { method: "POST", headers: headersForEntry, body: "场景" });
  assert.equal(saved.headers.get("cache-control"), "no-store");
  assert.deepEqual(await saved.json(), ["POST", "/editor?scene=a%2Fb&mode=full", "/apps/app-example", "场景"]);
  const keyHeaders = { cookie: "ontomato_app_entry=test-key" };
  const opened = await fetch(base + path, { headers: keyHeaders });
  assert.equal(opened.status, 200);
  assert.deepEqual(await opened.json(), ["GET", "/editor?scene=a%2Fb&mode=full", "/apps/app-example", ""]);
  // The same origin remains registered for domain 2 but is now allowed only in domain 1.
  domainId = "2";
  assert.equal((await fetch(base + path, { headers: headersForEntry })).status, 403);
  assert.equal((await fetch(base + path, { headers: keyHeaders })).status, 403);
  // A verified user without a domain cannot use connected applications.
  domainId = null;
  assert.equal((await fetch(base + path, { headers: headersForEntry })).status, 403);
  assert.equal((await fetch(base + path, { headers: keyHeaders })).status, 403);
  assert.equal((await fetch(base + path, { headers: { cookie: "ontomato_app_entry=wrong" } })).status, 401);
  assert.equal(editorRequests, 2);
  domainId = "1";
  for (const url of ["/internal/app-entry", "/sso/verify", "/sso/verifyByApiKey"]) {
    pendingCheck = { url, ...Promise.withResolvers() };
    const controller = new AbortController();
    const pending = fetch(base + path, { headers: keyHeaders, signal: controller.signal });
    const check = await pendingCheck.promise;
    const closed = once(check, "close", { signal: AbortSignal.timeout(2000) });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await closed;
    assert.equal(editorRequests, 2);
  }
  pendingCheck = undefined;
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
  const appHeaders = async values => (await fetch(base + "/apps/app-example/headers" + query, {
    headers: { ...headersForEntry, "accept-language": "", ...values },
  })).json();
  const forwarded = { host: new URL(base).host, forwardedHost: new URL(base).host, proto: "http",
    requestedWith: "XMLHttpRequest", address: "127.0.0.1", forwardedFor: "127.0.0.1" };
  assert.deepEqual(await appHeaders(), { url: "/headers" + query,
    token: "a+b%2B%2Fc==", key: "x%26y", language: "zh%2DCN", ...forwarded });
  assert.deepEqual(await appHeaders({ tk: "explicit", "x-api-key": "other", "accept-language": "en",
    "x-forwarded-host": "example.com", "x-forwarded-proto": "https" }), {
    url: "/headers" + query, token: "explicit", key: "other", language: "en", ...forwarded,
  });
  for (const [prefix, headers] of [["", undefined], ["/apps/app-example", headersForEntry]]) {
    const stream = await fetch(base + prefix + "/api/stream", { headers, signal: AbortSignal.timeout(2000) });
    const reader = stream.body.getReader();
    const first = await reader.read();
    assert.equal(new TextDecoder().decode(first.value), "data: first\n\n");
    await reader.cancel();
    // The client needs this ID to subscribe before the upstream sends any data.
    const idle = await fetch(base + prefix + "/api/browser-events", { headers, signal: AbortSignal.timeout(2000) });
    assert.equal(idle.headers.get("x-connection-id"), "ready");
    await idle.body.cancel();
  }
  assert.equal(server.config.server.hmr.clientPort, undefined);
});
