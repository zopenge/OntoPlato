import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { buildWorkbenchPanels, buildWorkbenchSkills } from "./dev-command.mjs";
import { checkWin10Ports, checkWin10Tools } from "./dev-win10.mjs";
import { resolveWin10Tools } from "./dev-win10-tools.mjs";
import { managePostgres } from "./dev-win10-postgres.mjs";
import { runtimeEnvironment } from "./dev-runtime.mjs";

const host = "127.0.0.1";

export function serviceEnvironment(config) {
  const { dirs, env } = config;
  const tools = resolveWin10Tools(config);
  const windows = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:systemroot|windir|comspec|pathext|programfiles(?:\(x86\))?|programdata|userprofile|username|appdata|localappdata|temp|tmp|homedrive|homepath|os|processor_architecture|number_of_processors)$/i.test(key)));
  return runtimeEnvironment({ root: dirs.data, loadEnvFile: false }, {
    ...windows, ...env,
    PATH: [dirname(tools.node), join(tools.javaHome, "bin"), tools.pnpm && dirname(tools.pnpm), process.env.PATH].filter(Boolean).join(";"),
    JAVA_HOME: tools.javaHome, NODE_ENV: "development", ONTOPLATO_WIN10_DEV: "1",
    POSTGRES_PASSWORD: readFileSync(join(dirs.data, "postgres.password"), "utf8").trim(),
    AGENT_RUNTIME_PYTHON: tools.python, EPISTEME_PYTHON: tools.python, CODEX_EXE: tools.codex, GIT_BASH: tools.bash,
    PYTHONUTF8: "1", LITELLM_LOCAL_MODEL_COST_MAP: "True",
    ONTOMATO_SKILLS_DIR: join(dirs.data, "built-skills"),
  });
}

export function services({ root, ports, env, model }, debug) {
  // tsx tracks imported workspace sources without reloading on node_modules file events.
  const watched = (app, port) => ({
    name: app, cwd: join(root, "apps", app),
    args: [join(root, "apps", app, "node_modules/tsx/dist/cli.mjs"), "watch", "--clear-screen=false",
      ...(debug ? [`--inspect=${host}:${port}`] : []),
      ...(app === "workbench" ? [`--import=${pathToFileURL(join(root, "scripts/dev-win10-runtime-ready.mjs")).href}`] : []),
      join(root, "apps", app, "src/index.ts")],
  });
  return [
    {
      name: "java", cwd: root, health: `${env.DATA_QUERY_BASE_URL}/health`,
      args: [join(root, "apps/data-engine/dev.mjs"), ...(debug ? [
        `-Dspring-boot.run.jvmArguments=-agentlib:jdwp=transport=dt_socket,server=y,suspend=n,address=${host}:${ports.JAVA_DEBUG_PORT}`,
      ] : [])],
    },
    // Prevent dotenv/config in the app entrypoint from loading an unrelated apps/agent-runtime/.env.
    { ...watched("agent-runtime", ports.AGENT_DEBUG_PORT), extra: { ...model, DOTENV_CONFIG_PATH: "NUL" }, health: `${env.AGENT_RUNTIME_URL}/health` },
    { ...watched("workbench", ports.WORKBENCH_DEBUG_PORT), health: `${env.WORKBENCH_INTERNAL_URL}/api/health` },
    {
      name: "web", cwd: join(root, "apps/workbench"), health: `http://${host}:${ports.DEV_WEB_PORT}/`,
      args: [join(root, "apps/workbench/node_modules/vite/bin/vite.js"), "--config", join(root, "apps/workbench/web/vite.config.ts")],
    },
  ];
}

async function healthy(service) {
  try {
    const response = await fetch(service.health, { signal: AbortSignal.timeout(2000) });
    if (service.name === "java") return response.ok && (await response.json()).success === true;
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
}

function logTail(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(16384);
    const bytes = readSync(fd, buffer, 0, buffer.length, Math.max(0, statSync(path).size - buffer.length));
    return buffer.toString("utf8", 0, bytes).trimEnd().split(/\r?\n/).slice(-20).join("\n");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return "(no log)";
  } finally { if (fd !== undefined) closeSync(fd); }
}

function launch(config, service, env, controller) {
  const tools = resolveWin10Tools(config);
  const path = join(config.dirs.logs, `${service.name}.log`);
  const fd = openSync(path, "a");
  try {
    const child = spawn(tools.python, [join(config.root, "scripts/dev-win10-job.py"), tools.node, ...service.args], {
      windowsHide: true, cwd: service.cwd, env: { ...env, ...service.extra }, stdio: ["pipe", fd, fd],
    });
    child.on("error", error => controller.abort(error));
    const closed = new Promise(resolve => child.once("close", code => {
      controller.abort(new Error(`${service.name} exited (${code}); see ${path}`));
      resolve();
    }));
    return async () => { child.stdin.end(); await closed; };
  } finally { closeSync(fd); }
}

// A checkout-specific pipe is both the single-instance lock and the shutdown channel.
// No process is selected by PID or by listening port.
function controlPipe(root) {
  const key = createHash("sha256").update(realpathSync.native(root).toLowerCase()).digest("hex");
  return `\\\\.\\pipe\\ontoplato-dev-${key}`;
}

async function control(pipe, command) {
  const socket = createConnection(pipe);
  socket.setTimeout(90000, () => socket.destroy(new Error("Stack control timed out")));
  try {
    await once(socket, "connect");
    socket.write(command + "\n");
    let reply = "";
    for await (const chunk of socket) reply += chunk;
    if (!reply) throw new Error("Stack control connection closed");
    return reply;
  } catch (error) {
    if (error.code === "ENOENT") return "stopped";
    throw error;
  } finally { socket.destroy(); }
}

export async function runStack(config, command, debug) {
  const { dirs, ports } = config;
  const pipe = controlPipe(config.root);
  const group = services(config, debug);
  if (command === "logs") {
    for (const { name } of group) console.log(`[${name}]\n${logTail(join(dirs.logs, `${name}.log`))}`);
    return;
  }
  if (command !== "up") {
    const state = await control(pipe, command);
    if (command === "down" && state !== "stopped") throw new Error(`Windows stack: ${state}`);
    console.log(`Windows stack: ${state}`);
    console.log(`PostgreSQL: ${await managePostgres(config, "status")}`);
    if (state !== "stopped" && command === "status") {
      for (const service of group) console.log(`${service.name}: ${await healthy(service) ? "ready" : "unavailable"} ${service.health}`);
    }
    return;
  }
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort("stop");
  const shutdown = [];
  const waiters = new Set();
  let state = "starting";
  let failure;
  const server = createServer(socket => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    socket.once("data", data => {
      if (data.toString().trim() !== "down") return socket.end(state);
      socket.setTimeout(0);
      waiters.add(socket);
      stop();
    });
  });
  server.listen(pipe);
  await once(server, "listening");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const { errors } = checkWin10Tools(config);
    if (errors.length) throw new Error(errors.join("\n"));
    const existing = await managePostgres(config, "status") === "running";
    const required = { ...ports };
    if (existing) delete required.POSTGRES_PORT;
    await checkWin10Ports(required, debug);
    signal.throwIfAborted();
    state = "building skills, SDK and panels";
    console.log(`[win10] ${state}`);
    buildWorkbenchSkills(config.root, { ...config.tools, win10: true });
    buildWorkbenchPanels(config.root, config.tools);
    signal.throwIfAborted();
    await managePostgres(config, "up", { onStarted: release => shutdown.push(release) });
    mkdirSync(dirs.logs, { recursive: true });
    const env = serviceEnvironment(config);
    for (const service of group) {
      signal.throwIfAborted();
      state = `starting ${service.name}`;
      console.log(`[win10] ${state} (${service.health})`);
      shutdown.push(launch(config, service, env, controller));
      const deadline = Date.now() + 300000;
      while (!await healthy(service)) {
        signal.throwIfAborted();
        if (Date.now() >= deadline) throw new Error(`${service.name} readiness timed out; see ${dirs.logs}`);
        await delay(400);
      }
    }
    signal.throwIfAborted();
    state = debug ? "ready (debug)" : "ready";
    console.log(`[win10] ${state} at ${config.webUrl}; Ctrl+C or pnpm dev:win10 down to stop`);
    await once(signal, "abort");
    signal.throwIfAborted();
  } catch (error) {
    if (error !== "stop") failure = error;
  } finally {
    state = "stopping";
    const errors = [];
    for (const close of shutdown.reverse()) {
      try { await close(); } catch (error) { errors.push(error); }
    }
    server.close();
    for (const socket of waiters) socket.end(errors.length ? "shutdown failed" : "stopped");
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    failure ||= errors[0];
  }
  if (failure) throw failure;
}
