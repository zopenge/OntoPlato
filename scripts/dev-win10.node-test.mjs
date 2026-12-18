import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./dev-win10.mjs", import.meta.url));
const windows = process.platform === "win32";

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), "dev 工具 & paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("a malformed configured port stops preflight with its key before tool probes", () => {
  const result = spawnSync(process.execPath, [entry, "check"], {
    env: { ...process.env, DEV_WEB_PORT: "28080x" }, encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DEV_WEB_PORT/);
});

test("native callbacks follow port overrides without importing another stack's connection settings", async t => {
  const { loadWin10Config } = await import("./dev-win10.mjs");
  const root = checkout(t);
  writeFileSync(join(root, ".env"), "PORT=7000\nPOSTGRES_PORT=invalid\n");
  writeFileSync(join(root, ".env.win10"), [
    "PORT=31111", "SERVER_PORT=31112", "AGENT_RUNTIME_PORT=31113", "DEV_WEB_PORT=31114",
    "WIN10_JAVA_HOME='tools/本地 JDK'", "DATABASE_URL=other", "AGENT_RUNTIME_ROOT=outside",
  ].join("\r\n"));
  const inherited = Object.freeze({ port: "31115", AGENT_RUNTIME_DATABASE_URL: "stale", POSTGRES_HOST: "other" });
  const { env, dirs, tools, webUrl } = loadWin10Config(root, inherited);
  assert.equal(env.AGENT_RUNTIME_CALLBACK_URL, "http://127.0.0.1:31115");
  assert.equal(env.WORKBENCH_INTERNAL_URL, env.AGENT_RUNTIME_CALLBACK_URL);
  assert.equal(env.AGENT_RUNTIME_URL, "http://127.0.0.1:31113");
  assert.equal(env.DATA_QUERY_BASE_URL, "http://127.0.0.1:31112");
  assert.equal(env.ONTOMATO_QUERY_CALLBACK_URL, env.DATA_QUERY_BASE_URL);
  assert.equal(webUrl, "http://127.0.0.1:31114");
  assert.equal(env.POSTGRES_HOST, "127.0.0.1");
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.AGENT_RUNTIME_DATABASE_URL, undefined);
  assert.equal(tools.javaHome, join(root, "tools", "本地 JDK"));
  assert.equal(env.AGENT_RUNTIME_ROOT, join(root, "data", "win10", "agent-runtime"));
  assert.equal(dirs.postgres, join(root, "data", "win10", "postgres"));
  assert.equal(existsSync(join(root, "data")), false);
});

test("connected apps use only the explicit checkout-local upstream mapping", async t => {
  const { loadWin10Config } = await import("./dev-win10.mjs");
  const root = checkout(t);
  const inherited = { ONTOMATO_APP_UPSTREAMS: '{"5":["https://other.example.com"]}' };
  assert.equal(loadWin10Config(root, inherited).env.ONTOMATO_APP_UPSTREAMS, undefined);
  const mapping = '{"42":["http://127.0.0.1:38089"]}';
  writeFileSync(join(root, ".env.win10"), `ONTOMATO_APP_UPSTREAMS='${mapping}'\n`);
  assert.equal(loadWin10Config(root, inherited).env.ONTOMATO_APP_UPSTREAMS, mapping);
});

test("reject ambiguous, empty and out-of-range port assignments", async t => {
  const { loadWin10Config, checkWin10Ports } = await import("./dev-win10.mjs");
  const root = checkout(t);
  for (const value of ["", "0", "65536", "1e4", "-1", "42.5"]) {
    assert.throws(() => loadWin10Config(root, { POSTGRES_PORT: value }), /POSTGRES_PORT/);
  }
  const { ports } = loadWin10Config(root, { PORT: "32100", SERVER_PORT: "032100" });
  await assert.rejects(checkWin10Ports(ports, false), /(?=.*\bPORT\b)(?=.*SERVER_PORT)(?=.*32100)/);
});

test("a busy debug port only blocks debug checks and the original listener stays up", async () => {
  const { checkWin10Ports } = await import("./dev-win10.mjs");
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  try {
    await checkWin10Ports({ JAVA_DEBUG_PORT: port }, false);
    await assert.rejects(checkWin10Ports({ JAVA_DEBUG_PORT: port }, true), new RegExp(`JAVA_DEBUG_PORT.*${port}`));
    assert.ok(server.listening);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  await checkWin10Ports({ PORT: port }, false);
  await checkWin10Ports({ PORT: port }, false);
});

test("one check identifies every occupied port so the developer can fix them together", async t => {
  const { checkWin10Ports } = await import("./dev-win10.mjs");
  const listeners = [createServer(), createServer()];
  t.after(() => listeners.forEach(server => server.close()));
  const [web, postgres] = await Promise.all(listeners.map(async server => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server.address().port;
  }));
  await assert.rejects(checkWin10Ports({ DEV_WEB_PORT: web, POSTGRES_PORT: postgres }), error => {
    assert.match(error.message, new RegExp(`DEV_WEB_PORT.*${web}`));
    assert.match(error.message, new RegExp(`POSTGRES_PORT.*${postgres}`));
    return true;
  });
});

test("missing explicit installations report all repair keys without falling back to PATH", async t => {
  const { loadWin10Config, checkWin10Tools } = await import("./dev-win10.mjs");
  const root = checkout(t);
  const keys = ["WIN10_JAVA_HOME", "PG_BIN", "NODE_EXE", "PNPM_EXE", "GIT_BASH", "CODEX_EXE", "AGENT_RUNTIME_PYTHON"];
  const config = loadWin10Config(root, Object.fromEntries(keys.map(key => [key, "absent.exe"])));
  const { errors } = checkWin10Tools(config);
  for (const key of keys) assert.ok(errors.some(error => error.includes(key)), key);
  assert.match(errors.join("\n"), /pnpm install/);
  assert.equal(existsSync(join(root, "data")), false);
});

test("Codex installed as an npm shim is detected on PATH and by explicit path", { skip: !windows }, async t => {
  const { loadWin10Config, checkWin10Tools } = await import("./dev-win10.mjs");
  const root = checkout(t);
  const shim = join(root, "codex.cmd");
  const version = '@echo off\r\nif "%~1"=="--version" (echo codex-cli 1.2.3 & exit /b 0)\r\n';
  writeFileSync(shim, version + 'if "%~1 %~2"=="app-server --help" echo --stdio --strict-config\r\n');
  const originalPath = process.env.PATH;
  t.after(() => { process.env.PATH = originalPath; });
  process.env.PATH = root;
  const overrides = {
    WIN10_JAVA_HOME: "absent", PG_BIN: "absent", PNPM_EXE: "absent",
    AGENT_RUNTIME_PYTHON: "absent", GIT_BASH: "absent", NODE_EXE: "absent",
  };
  const check = settings => checkWin10Tools(loadWin10Config(root, { ...overrides, ...settings }));
  const detected = check({});
  const invalid = check({ CODEX_EXE: "missing.cmd" });
  assert.ok(invalid.errors.some(line => line.includes("CODEX_EXE") && line.includes("missing.cmd")));
  process.env.PATH = "";
  const configured = check({ CODEX_EXE: shim });
  for (const result of [detected, configured]) {
    assert.ok(result.found.some(line => line.includes("codex-cli 1.2.3") && line.includes(shim)),
      result.errors.find(line => line.includes("CODEX_EXE")));
  }
  writeFileSync(shim, version + 'echo --listen stdio://\r\n');
  assert.ok(check({ CODEX_EXE: shim }).errors.some(line => line.includes("CODEX_EXE") && line.includes("--stdio")));
});

test("PI preflight requires the SDK bundle loaded by the runtime adapter", async t => {
  const { loadWin10Config, checkWin10Tools } = await import("./dev-win10.mjs");
  const root = checkout(t);
  const pi = join(root, "packages/agent-runtime/src/adapters/pi/node_modules/@earendil-works/pi-coding-agent");
  mkdirSync(join(pi, "dist"), { recursive: true });
  writeFileSync(join(pi, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", main: "./dist/index.js", version: "1.4.0" }));
  writeFileSync(join(pi, "dist/index.js"), "");
  const config = loadWin10Config(root, {
    AGENT_RUNTIME_PYTHON: "absent", PG_BIN: "absent", WIN10_JAVA_HOME: "absent",
    PNPM_EXE: "absent", CODEX_EXE: "absent", GIT_BASH: "absent", NODE_EXE: "absent",
  });
  const { errors } = checkWin10Tools(config);
  assert.ok(errors.some(error => error.includes(join("bundle", "index.js"))));
  mkdirSync(join(pi, "dist/bundle"));
  writeFileSync(join(pi, "dist/bundle/index.js"), "");
  assert.ok(checkWin10Tools(config).found.some(line => line.startsWith("PI:")));
});

test("incomplete pgvector installation needs the library as well as the SQL files", async t => {
  const { checkPgvector } = await import("./dev-win10-tools.mjs");
  const root = checkout(t);
  const extension = join(root, "share", "extension");
  mkdirSync(extension, { recursive: true });
  writeFileSync(join(extension, "vector.control"), "default_version = '0.8.1'\n");
  writeFileSync(join(extension, "vector--0.8.1.sql"), "");
  assert.throws(() => checkPgvector(join(root, "bin")), /vector\.dll/);
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "lib", "vector.dll"), "");
  assert.equal(checkPgvector(join(root, "bin")), "0.8.1");
});

test("tool validation rejects a different JDK or Linux Bash", async () => {
  const { validateVersion } = await import("./dev-win10-tools.mjs");
  assert.throws(() => validateVersion("javac", "javac 17.0.7"), /21/);
  assert.throws(() => validateVersion("bash", "GNU bash, version 5.2.15(1)-release (x86_64-pc-linux-gnu)"), /Git Bash/);
  assert.throws(() => validateVersion("pnpm", "8.15.0"), /9/);
  assert.throws(() => validateVersion("postgres", "postgres (PostgreSQL) 16.3"), /17/);
  assert.doesNotThrow(() => validateVersion("javac", "javac 21.0.13.1"));
});

test("Windows workspace commands can use a standalone pnpm.exe without a batch shim", { skip: !windows }, async t => {
  const { pnpmInvocation } = await import("./pnpm-invocation.mjs");
  const root = checkout(t);
  copyFileSync(process.execPath, join(root, "pnpm.exe"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  const { command, args, verbatim } = pnpmInvocation(["--version"]);
  const result = spawnSync(command, args, {
    cwd: root, env: { ...env, PATH: root }, windowsVerbatimArguments: verbatim, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), process.version);
});

test("pnpm starts a Windows batch shim in a path with spaces, Unicode and metacharacters", { skip: !windows }, async t => {
  const { pnpmInvocation } = await import("./pnpm-invocation.mjs");
  const root = checkout(t);
  const shim = join(root, "pnpm.cmd");
  writeFileSync(shim, "@echo off\r\nnode -p \"process.argv.slice(1).join(',')\" -- %*\r\n");
  const { command, args, verbatim } = pnpmInvocation(["--filter", "!@example/app", "run", "test"], shim);
  const result = spawnSync(command, args, { windowsVerbatimArguments: verbatim, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "--filter,!@example/app,run,test");
});
