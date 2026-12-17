import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { checkWin10Tools } from "./dev-win10-tools.mjs";

export { checkWin10Tools };

const host = "127.0.0.1";
const defaults = parseEnv(readFileSync(new URL("../.env.win10.example", import.meta.url), "utf8"));

function upperKeys(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key.toUpperCase(), value]));
}

export function loadWin10Config(root, inherited = process.env) {
  const file = join(root, ".env.win10");
  const local = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  const settings = { ...defaults, ...upperKeys(local), ...upperKeys(inherited) };
  const ports = {};
  for (const key of Object.keys(defaults)) {
    if (key !== "PORT" && !key.endsWith("_PORT")) continue;
    const value = settings[key];
    const port = Number(value);
    if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
      throw new Error(`${key} must be an integer from 1 to 65535`);
    }
    ports[key] = port;
  }

  for (const key of ["POSTGRES_USER", "POSTGRES_DB", "DATA_ENGINE_DB"]) {
    const value = settings[key];
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(value) ||
        (key === "POSTGRES_USER" ? value.startsWith("pg_") : ["postgres", "template0", "template1"].includes(value))) {
      throw new Error(`${key} must be a non-reserved lowercase PostgreSQL identifier (1-63 characters)`);
    }
  }
  if (settings.POSTGRES_DB === settings.DATA_ENGINE_DB) throw new Error("DATA_ENGINE_DB must differ from POSTGRES_DB");

  const data = join(root, "data", "win10");
  const dirs = {
    data, postgres: join(data, "postgres"), runtime: join(data, "agent-runtime"), logs: join(data, "logs"),
  };
  // Only project known settings. Never inherit another stack's database URLs or callbacks.
  const url = port => `http://${host}:${port}`;
  const env = {
    ...Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, String(port)])),
    POSTGRES_HOST: host, SERVER_ADDRESS: host, AGENT_RUNTIME_HOST: host,
    POSTGRES_USER: settings.POSTGRES_USER, POSTGRES_DB: settings.POSTGRES_DB,
    DATA_ENGINE_DB: settings.DATA_ENGINE_DB, AGENT_RUNTIME_DATABASE: settings.POSTGRES_DB,
    AGENT_RUNTIME_CALLBACK_URL: url(ports.PORT), WORKBENCH_INTERNAL_URL: url(ports.PORT),
    AGENT_RUNTIME_URL: url(ports.AGENT_RUNTIME_PORT), DATA_QUERY_BASE_URL: url(ports.SERVER_PORT),
    ONTOMATO_QUERY_CALLBACK_URL: url(ports.SERVER_PORT),
    AGENT_RUNTIME_ROOT: dirs.runtime, ONTOMATO_LOG_DIR: dirs.logs,
    ...(local.ONTOMATO_APP_UPSTREAMS ? { ONTOMATO_APP_UPSTREAMS: local.ONTOMATO_APP_UPSTREAMS } : {}),
  };
  const path = value => value ? resolve(root, value) : undefined;
  const tools = {
    javaHome: path(settings.WIN10_JAVA_HOME || settings.JAVA_HOME), pgBin: path(settings.PG_BIN),
    node: path(settings.NODE_EXE), pnpm: path(settings.PNPM_EXE), bash: path(settings.GIT_BASH),
    python: path(settings.AGENT_RUNTIME_PYTHON), codex: path(settings.CODEX_EXE),
  };
  const model = Object.fromEntries(["LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"]
    .filter(key => settings[key]).map(key => [key, settings[key]]));
  return { root, dirs, tools, ports, env, model, webUrl: url(ports.DEV_WEB_PORT) };
}

export async function checkWin10Ports(ports, debug = false) {
  const active = new Map();
  const conflicts = [];
  for (const [name, port] of Object.entries(ports)) {
    if (!debug && name.endsWith("_DEBUG_PORT")) continue;
    if (active.has(port)) conflicts.push(`${active.get(port)} and ${name} both use ${port}`);
    else active.set(port, name);
  }
  for (const [port, name] of active) {
    await new Promise(done => {
      const probe = createServer(socket => socket.destroy());
      probe.once("error", error => {
        conflicts.push(`${name}=${port} unavailable on ${host} (${error.code})`);
        done();
      });
      probe.listen({ host, port, exclusive: true }, () => probe.close(done));
    });
  }
  if (conflicts.length) throw new Error(conflicts.join("\n"));
  return active;
}

async function main(args) {
  const config = loadWin10Config(resolve(import.meta.dirname, ".."));
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Run this command on Windows x64");
  if (args[0] === "db" && args.length === 2) {
    const { managePostgres } = await import("./dev-win10-postgres.mjs");
    const state = await managePostgres(config, args[1]);
    console.log(`PostgreSQL ${state} (${host}:${config.ports.POSTGRES_PORT})`);
    return;
  }
  if (!args.length || (args.length === 1 && ["--debug", "up", "status", "logs", "down"].includes(args[0]))) {
    const { runStack } = await import("./dev-win10-stack.mjs");
    return runStack(config, args[0] === "--debug" ? "up" : args[0] || "up", args[0] === "--debug");
  }
  if (args[0] === "check") args.shift();
  if (args.length && (args.length !== 1 || args[0] !== "--debug")) {
    throw new Error("Usage: pnpm dev:win10 [--debug] | status | logs | down | check [--debug] | db up|status|down");
  }
  const { found, errors } = checkWin10Tools(config);
  for (const result of found) console.log(`[ok] ${result}`);
  try {
    const active = await checkWin10Ports(config.ports, args.includes("--debug"));
    for (const [port, name] of active) console.log(`[ok] ${name}=${port} available on ${host}`);
  } catch (error) {
    errors.push(...error.message.split("\n"));
  }
  if (errors.length) {
    for (const error of errors) console.error(`[error] ${error}`);
    throw new Error("Fix the reported settings in .env.win10 or the process environment and run the check again.");
  }
  console.log("Windows development preflight passed. No services started.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
