import { validateHeaderValue } from "node:http";

// nginx $arg_* selects the first raw, case-insensitive match, without form decoding.
const promoted = [["tk", /(?:^|&)tk=([^&]*)/i], ["x-api-key", /(?:^|&)apiKey=([^&]*)/i],
  ["accept-language", /(?:^|&)locale=([^&]*)/i]];

// Development routes follow docker/gateway/nginx.conf.template at the public root.
export function nativeServer(env) {
  const java = `http://127.0.0.1:${env.SERVER_PORT}`;
  const workbench = `http://127.0.0.1:${env.PORT}`;
  const proxy = (target, rewrite) => ({
    target, rewrite, changeOrigin: false, ws: true, timeout: 0, proxyTimeout: 0,
    configure(instance) {
      instance.on("proxyRes", (upstream, _request, response) => {
        if (!upstream.headers["content-type"]?.startsWith("text/event-stream")) return;
        // The browser registers subscriptions using the connection ID before any events arrive.
        globalThis.queueMicrotask(() => {
          if (!response.destroyed && !response.headersSent) response.flushHeaders();
        });
      });
      instance.on("proxyReq", (request, incoming, response) => {
        const at = incoming.url.indexOf("?");
        const query = at < 0 ? "" : incoming.url.slice(at + 1);
        for (const [header, pattern] of promoted) {
          if (incoming.headers[header]) continue;
          const value = pattern.exec(query)?.[1];
          if (!value) continue;
          try { validateHeaderValue(header, value); }
          catch { response.writeHead(400).end(); request.destroy(); return; }
          request.setHeader(header, value);
        }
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
