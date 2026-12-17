import { request, validateHeaderValue } from "node:http";

// Vite 5's proxy bypass is synchronous. Authorize each application request before
// streaming its original body to the route selected by the data engine.
export function nativeAppEntries(env) {
  const allowed = JSON.parse(env.ONTOMATO_APP_UPSTREAMS || "{}");
  return {
    name: "win10-app-entries",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith("/apps/")) return next();
        const fail = status => {
          if (res.destroyed) return;
          if (res.headersSent) res.destroy();
          else res.writeHead(status, { "Cache-Control": "no-store" }).end();
        };
        const prefix = /^\/apps\/app-[a-z0-9-]+(?=\/|\?|$)/.exec(req.url)?.[0];
        if (!prefix) return fail(403);
        const credential = /(?:^|;\s*)ontomato_app_entry=([^;]*)/.exec(req.headers.cookie || "")?.[1];
        if (!credential) return fail(401);
        const client = new globalThis.AbortController();
        res.once("close", () => client.abort());
        const checkSignal = () => globalThis.AbortSignal.any([client.signal, globalThis.AbortSignal.timeout(10000)]);
        try {
          const check = await globalThis.fetch(`http://127.0.0.1:${env.SERVER_PORT}/internal/app-entry`, {
            headers: { "X-App-Credential": credential, "X-App-Request-Uri": req.url },
            redirect: "error", signal: checkSignal(),
          });
          await check.body?.cancel();
          if (!check.ok) return fail([401, 403].includes(check.status) ? check.status : 502);
          const kind = check.headers.get("x-app-route-kind");
          const target = kind === "hosted" ? `http://127.0.0.1:${env.PORT}` : check.headers.get("x-app-upstream");
          if (kind === "connected") {
            const verify = (endpoint, header) => globalThis.fetch(`http://127.0.0.1:${env.SERVER_PORT}/sso/${endpoint}`, {
              method: "POST", headers: { [header]: credential, "X-Requested-With": "XMLHttpRequest" },
              redirect: "error", signal: checkSignal(),
            });
            let identity = await verify("verify", "tk");
            // Only an unrecognized token can be an API key. A domainless user is already authenticated.
            if (identity.status === 401) {
              await identity.body?.cancel();
              identity = await verify("verifyByApiKey", "x-api-key");
            }
            if (!identity.ok) {
              await identity.body?.cancel();
              return fail([401, 403].includes(identity.status) ? identity.status : 502);
            }
            const verified = await identity.json();
            const domain = verified?.data?.domainId;
            if (verified?.success !== true || !verified.data?.id || domain == null ||
                !Array.isArray(allowed[domain]) || !allowed[domain].includes(target)) return fail(403);
          } else if (kind !== "hosted") return fail(403);
          const path = check.headers.get("x-app-proxy-path");
          if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(target) || !path?.startsWith("/")) return fail(502);
          if (res.destroyed) return;
          let headers;
          try { headers = { ...req.headers, ...promotedHeaders(req) }; }
          catch { return fail(400); }
          const address = req.socket.remoteAddress;
          const upstream = request(target, { method: req.method, path, signal: client.signal,
            headers: { ...headers, "x-forwarded-prefix": prefix,
              "x-forwarded-host": req.headers.host, "x-forwarded-proto": "http",
              "x-requested-with": "XMLHttpRequest", "x-real-ip": address,
              "x-forwarded-for": headers["x-forwarded-for"] ? `${headers["x-forwarded-for"]}, ${address}` : address,
            } }, response => {
            res.writeHead(response.statusCode, { ...response.headers, "cache-control": "no-store" });
            if (response.headers["content-type"]?.toLowerCase().startsWith("text/event-stream")) res.flushHeaders();
            response.on("error", () => res.destroy()).pipe(res);
          });
          upstream.on("error", () => fail(502));
          req.pipe(upstream);
        } catch { fail(502); }
      });
    },
  };
}

// nginx $arg_* selects the first raw, case-insensitive match, without form decoding.
const promoted = [["tk", /(?:^|&)tk=([^&]*)/i], ["x-api-key", /(?:^|&)apiKey=([^&]*)/i],
  ["accept-language", /(?:^|&)locale=([^&]*)/i]];

function promotedHeaders(incoming) {
  const at = incoming.url.indexOf("?");
  const query = at < 0 ? "" : incoming.url.slice(at + 1);
  const headers = {};
  for (const [header, pattern] of promoted) {
    if (incoming.headers[header]) continue;
    const value = pattern.exec(query)?.[1];
    if (!value) continue;
    validateHeaderValue(header, value);
    headers[header] = value;
  }
  return headers;
}

// Development routes follow docker/gateway/nginx.conf.template at the public root.
export function nativeServer(env) {
  const java = `http://127.0.0.1:${env.SERVER_PORT}`;
  const workbench = `http://127.0.0.1:${env.PORT}`;
  const proxy = (target, rewrite) => ({
    target, rewrite, changeOrigin: false, ws: true, timeout: 0, proxyTimeout: 0,
    configure(instance) {
      instance.on("proxyRes", (upstream, _request, response) => {
        if (!upstream.headers["content-type"]?.toLowerCase().startsWith("text/event-stream")) return;
        // The browser registers subscriptions using the connection ID before any events arrive.
        globalThis.queueMicrotask(() => {
          if (!response.destroyed && !response.headersSent) response.flushHeaders();
        });
      });
      instance.on("proxyReq", (request, incoming, response) => {
        try {
          for (const [header, value] of Object.entries(promotedHeaders(incoming))) request.setHeader(header, value);
        } catch { response.writeHead(400).end(); request.destroy(); return; }
        request.setHeader("X-Forwarded-Prefix", "");
      });
    },
  });
  return {
    host: "127.0.0.1", port: Number(env.DEV_WEB_PORT), strictPort: true,
    hmr: { host: "127.0.0.1", path: "__hmr/workbench" },
    proxy: {
      "^/(?:internal|api/data-query/internal|data-agent/internal)(?:/|\\?|$)": {
        target: java, bypass(_req, res) { res.writeHead(404).end(); return false; },
      },
      "^/api/data-query(?:/|\\?|$)": proxy(java, path => path.replace(/^\/api\/data-query\/?/, "/")),
      "^/api/auth/(?:publicKey|doLogin|verify|verifyByApiKey|verifyTicket|logout)(?:\\?|$)":
        proxy(java, path => path.replace(/^\/api\/auth\//, "/sso/")),
      "/data-agent/": proxy(java, path => path.replace(/^\/data-agent\//, "/")),
      "^/(?:api|mcp)(?:/|\\?|$)": proxy(workbench),
      "/config.js": proxy(workbench),
      "/apps-sdk/": proxy(workbench),
    },
  };
}
