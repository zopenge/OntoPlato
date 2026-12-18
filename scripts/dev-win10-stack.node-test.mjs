import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createPipe } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { test } from "node:test";
import { loadWin10Config } from "./dev-win10.mjs";

test("service credentials persist in the native data root and callbacks follow the selected ports", async t => {
  const { serviceEnvironment, services } = await import("./dev-win10-stack.mjs");
  const root = mkdtempSync(join(tmpdir(), "native 服务-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, ".env"), "DATABASE_URL=stale\nAGENT_CHANNEL_PROVIDERS=bad\n");
  const config = loadWin10Config(root, {
    WIN10_JAVA_HOME: "jdk", AGENT_RUNTIME_PYTHON: "python.exe", GIT_BASH: "bash.exe", CODEX_EXE: "codex.exe",
    PORT: "35567", SERVER_PORT: "35568", JAVA_DEBUG_PORT: "35569", AGENT_DEBUG_PORT: "35570", WORKBENCH_DEBUG_PORT: "35571",
  });
  mkdirSync(config.dirs.data, { recursive: true });
  writeFileSync(join(config.dirs.data, "postgres.password"), "local-test-value\n");
  const first = serviceEnvironment(config);
  const second = serviceEnvironment(config);
  assert.ok(first.AGENT_RUNTIME_SERVICE_TOKEN);
  assert.equal(first.AGENT_RUNTIME_SERVICE_TOKEN, second.AGENT_RUNTIME_SERVICE_TOKEN);
  assert.equal(first.POSTGRES_PASSWORD, "local-test-value");
  assert.equal(first.EPISTEME_PYTHON, join(root, "python.exe"));
  assert.equal(first.DATABASE_URL, undefined);
  assert.equal(existsSync(join(root, ".secrets")), false);
  assert.ok(existsSync(join(root, "data/win10/.secrets/auth.env")));
  assert.deepEqual(JSON.parse(first.AGENT_CHANNEL_PROVIDERS).map(p => p.url), [
    "http://127.0.0.1:35567/internal/agent-channel", "http://127.0.0.1:35568/platform/agent-channel",
  ]);
  const [java, runtime, workbench] = services(config, true);
  assert.match(java.args.join(" "), /jdwp=.*127\.0\.0\.1:35569/);
  assert.ok(runtime.args.includes("--inspect=127.0.0.1:35570"));
  assert.ok(workbench.args.includes("--inspect=127.0.0.1:35571"));
  assert.ok(services(config, false).every(s => !/jdwp|--inspect/.test(s.args.join(" "))));
});

const python = process.platform === "win32" && process.env.WIN10_TEST_PYTHON;
test("down propagates failed cleanup from the checkout control pipe", { skip: process.platform !== "win32" }, async t => {
  const { runStack } = await import("./dev-win10-stack.mjs");
  const root = mkdtempSync(join(tmpdir(), "win10-stop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = createHash("sha256").update(realpathSync.native(root).toLowerCase()).digest("hex");
  const pipe = createPipe(socket => socket.once("data", command => {
    assert.equal(command.toString().trim(), "down");
    socket.end("shutdown failed");
  }));
  pipe.listen(`\\\\.\\pipe\\ontoplato-dev-${key}`);
  await once(pipe, "listening");
  t.after(() => pipe.close());
  await assert.rejects(runStack(loadWin10Config(root, {}), "down"), /shutdown failed/);
});

test("Windows build preparation uses the selected Node and pnpm even outside PATH", { skip: process.platform !== "win32" }, async t => {
  const { buildWorkbenchPanels, buildWorkbenchSkills } = await import("./dev-command.mjs");
  const root = mkdtempSync(join(tmpdir(), "win10 tools & 空格-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const node = join(root, "node.exe"), pnpm = join(root, "custom.cmd");
  copyFileSync(process.execPath, node);
  const skills = join(root, "packages/skill-scripts");
  mkdirSync(skills, { recursive: true });
  writeFileSync(join(skills, "build.mjs"), 'import fs from "node:fs"; fs.writeFileSync("selected.txt", process.execPath);');
  buildWorkbenchSkills(root, { node });
  assert.equal(readFileSync(join(root, "selected.txt"), "utf8"), node);
  const app = join(root, "apps/workbench");
  const sdk = join(app, "node_modules/@ontomato/apps-sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(root, "package.json"), '{"name":"fixture"}');
  writeFileSync(join(app, "package.json"), "{}");
  writeFileSync(join(sdk, "build.mjs"), 'import fs from "node:fs"; fs.writeFileSync("sdk.txt", process.execPath);');
  const tsx = join(app, "node_modules/tsx");
  mkdirSync(tsx);
  writeFileSync(join(tsx, "esm.js"), "");
  writeFileSync(pnpm, "@echo off\r\necho %* > invocation.txt\r\necho []\r\n");
  assert.throws(() => buildWorkbenchPanels(root, { node, pnpm }), /Command failed/);
  assert.equal(readFileSync(join(app, "sdk.txt"), "utf8"), node);
  assert.match(readFileSync(join(root, "invocation.txt"), "utf8"), /list.*--json/);
});

test("Windows startup builds localized skills without replacing or deleting checkout edits", { skip: process.platform !== "win32" }, async t => {
  const { buildWorkbenchSkills } = await import("./dev-command.mjs");
  const { serviceEnvironment } = await import("./dev-win10-stack.mjs");
  const root = mkdtempSync(join(tmpdir(), "win10 skills-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const builder = "packages/skill-scripts/build.mjs";
  mkdirSync(join(root, "packages/skill-scripts"), { recursive: true });
  copyFileSync(join(import.meta.dirname, "..", builder), join(root, builder));
  for (const dir of ["contracts", "markdown", "skill-scripts/src", "skill-scripts/node_modules"]) {
    symlinkSync(join(import.meta.dirname, "../packages", dir), join(root, "packages", dir), "junction");
  }
  const config = loadWin10Config(root, {});
  mkdirSync(config.dirs.data, { recursive: true });
  writeFileSync(join(config.dirs.data, "postgres.password"), "fixture\n");
  const source = join(root, "skills/zh/sample"), mirror = join(root, "skills/en/sample");
  for (const dir of [source, mirror]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(source, "ontoplato.json"), "{}");
  writeFileSync(join(mirror, "ontoplato.json"), "local draft");
  writeFileSync(join(mirror, "application.yml"), "keep");
  writeFileSync(join(mirror, "SKILL.md"), "local skill");
  buildWorkbenchSkills(root, { win10: true });
  assert.equal(readFileSync(join(mirror, "ontoplato.json"), "utf8"), "local draft");
  assert.equal(readFileSync(join(mirror, "application.yml"), "utf8"), "keep");
  const staged = serviceEnvironment(config).ONTOMATO_SKILLS_DIR;
  assert.equal(readFileSync(join(staged, "en/sample/SKILL.md"), "utf8"), "local skill");
  assert.equal(readFileSync(join(staged, "en/sample/ontoplato.json"), "utf8"), "{}");
  assert.equal(existsSync(join(staged, "en/sample/application.yml")), false);
  assert.ok(existsSync(join(staged, "zh/ontoplato-report/scripts/render.cjs")));
});

test("the runtime preload cannot import a database or model from the app's .env", { skip: process.platform !== "win32" }, async t => {
  const { serviceEnvironment, services } = await import("./dev-win10-stack.mjs");
  const root = mkdtempSync(join(tmpdir(), "native-env-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = loadWin10Config(root, {});
  mkdirSync(config.dirs.data, { recursive: true });
  writeFileSync(join(config.dirs.data, "postgres.password"), "fixture\n");
  writeFileSync(join(root, ".env"), "AGENT_RUNTIME_DATABASE_URL=stale\nLLM_MODEL=stale\n");
  const runtime = services(config, false)[1];
  const dotenv = createRequire(new URL("../apps/agent-runtime/package.json", import.meta.url)).resolve("dotenv/config");
  const result = execFileSync(process.execPath, ["-r", dotenv, "-e",
    "console.log(!!process.env.AGENT_RUNTIME_DATABASE_URL || !!process.env.LLM_MODEL)"], {
    env: { ...serviceEnvironment(config), ...runtime.extra }, cwd: root, encoding: "utf8",
  });
  assert.equal(result.trim(), "false");
});
test("Workbench waits for a concurrently reloading runtime before registering skills", async t => {
  const { waitForNativeRuntime } = await import("./dev-win10-runtime-ready.mjs");
  let attempts = 0;
  const runtime = createServer((request, response) => {
    assert.equal(request.url, "/health");
    response.writeHead(++attempts === 1 ? 503 : 200).end();
  });
  runtime.listen(0, "127.0.0.1");
  await once(runtime, "listening");
  t.after(() => runtime.close());
  await waitForNativeRuntime(`http://127.0.0.1:${runtime.address().port}`);
  assert.equal(attempts, 2);
});

test("native source watch ignores installed dependencies but reloads shared TypeScript", { skip: !python, timeout: 20000 }, async t => {
  const { services } = await import("./dev-win10-stack.mjs");
  const root = mkdtempSync(join(tmpdir(), "watch 服务-"));
  const runtime = services(loadWin10Config(root, {}), false)[1];
  const modules = join(runtime.cwd, "node_modules");
  const shared = join(root, "shared.ts");
  const dependency = join(modules, "installed.mjs");
  mkdirSync(modules, { recursive: true });
  mkdirSync(join(runtime.cwd, "src"));
  symlinkSync(join(import.meta.dirname, "../apps/agent-runtime/node_modules/tsx"), join(modules, "tsx"), "junction");
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(dependency, "export default 1;");
  writeFileSync(shared, "export const message: string = 'before';");
  writeFileSync(join(runtime.cwd, "src/index.ts"), `
    import value from '../node_modules/installed.mjs';
    import { message } from '../../../shared.ts';
    console.log('started', value, message);
    setTimeout(() => console.log('stable', value, message), 1250);
    setInterval(() => {}, 10000);
  `);
  const child = spawn(python, [join(import.meta.dirname, "dev-win10-job.py"), process.execPath, ...runtime.args], {
    cwd: runtime.cwd, windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  t.after(async () => {
    child.stdin.end();
    await closed;
    rmSync(root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function nextMessage() {
    for (;;) {
      const { value, done } = await lines.next();
      if (done || /^(started|stable) /.test(value)) return value;
    }
  }
  assert.equal(await nextMessage(), "started 1 before");
  writeFileSync(dependency, "export default 2;");
  assert.equal(await nextMessage(), "stable 1 before");
  writeFileSync(shared, "export const message: string = 'after';");
  assert.equal(await nextMessage(), "started 2 after");
});

test("the Windows job reports a failed service's exit code with its control pipe still open", { skip: !python, timeout: 15000 }, async t => {
  const child = spawn(python, [join(import.meta.dirname, "dev-win10-job.py"), process.execPath, "-e", "process.exit(17)"], {
    windowsHide: true,
  });
  t.after(() => child.kill());
  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  assert.equal((await once(child, "close"))[0], 17, errors);
});

test("the Windows job closes its descendant on launcher exit", { skip: !python, timeout: 15000 }, async t => {
  const child = spawn(python, [join(import.meta.dirname, "dev-win10-job.py"), process.execPath, "-e",
    "console.log(process.pid); setInterval(()=>{}, 1000)"], { windowsHide: true });
  t.after(() => child.kill());
  const reader = createInterface({ input: child.stdout });
  const result = await reader[Symbol.asyncIterator]().next();
  const pid = Number(result.value);
  assert.ok(pid > 0);
  process.kill(pid, 0);
  const closed = once(child, "close");
  child.kill();
  await closed;
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("Windows model gateway serves both ports and stops on parent disconnect", { skip: !python, timeout: 45000 }, async t => {
  const child = spawn(python, [join(import.meta.dirname, "../packages/agent-runtime/gateway/server.py")], {
    env: { ...process.env, PYTHONUTF8: "1", LITELLM_LOCAL_MODEL_COST_MAP: "True" }, windowsHide: true,
  });
  t.after(() => child.kill());
  let errors = "";
  child.stderr.on("data", chunk => { errors += chunk; });
  const closed = once(child, "close");
  const line = await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next();
  assert.ok(line.value, errors);
  const { control, data } = JSON.parse(line.value);
  for (const port of [control, data]) {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 404);
  }
  child.stdin.end();
  assert.equal((await closed)[0], 0, errors);
});
