import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { checkWin10Ports } from "./dev-win10.mjs";
import { postgresTools } from "./dev-win10-tools.mjs";

const marker = "ontoplato-win10.json";

function localPath(file) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error(`Refusing link or junction: ${file}`);
  return stat;
}

function ownedCluster({ root, dirs, env }) {
  const dir = dirs.postgres;
  localPath(dirname(dirs.data));
  localPath(dirs.data);
  if (!localPath(dir)) return false;
  const file = join(dir, marker);
  if (!localPath(file)?.isFile()) throw new Error(`Refusing unmanaged PostgreSQL directory: ${dir}`);
  const owner = JSON.parse(readFileSync(file, "utf8"));
  const versionFile = join(dir, "PG_VERSION");
  if (!localPath(versionFile)?.isFile() ||
      owner.checkout !== realpathSync.native(root) || readFileSync(versionFile, "utf8").trim() !== "17") {
    throw new Error(`Refusing unmanaged or incompatible PostgreSQL directory: ${dir}`);
  }
  if (owner.user !== env.POSTGRES_USER) throw new Error(`Restore the original POSTGRES_USER for ${dir}`);
  return true;
}

function pgCommand(bin) {
  // Do not let libpq defaults such as PGSERVICE or PGHOSTADDR select a different server.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(PG|POSTGRES_)/i.test(key)));
  return (name, args, password) => {
    // On Windows the server inherits pg_ctl's pipes, keeping spawnSync blocked until shutdown.
    // pg_ctl start writes server output to the file specified by -l instead.
    const starting = name === "pg_ctl" && args[0] === "start";
    const result = spawnSync(join(bin, `${name}.exe`), args, {
      windowsHide: true, encoding: "utf8", stdio: starting ? "ignore" : ["ignore", "pipe", "pipe"], timeout: 60000,
      env: password ? { ...env, PGPASSWORD: password, PGCONNECT_TIMEOUT: "5", PGCLIENTENCODING: "UTF8" } : env,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const reason = starting ? `see ${args[args.indexOf("-l") + 1]}` : (result.stderr || result.stdout).trim();
      throw new Error(`${name} failed (${result.status}): ${reason}`);
    }
    return result.stdout?.trim();
  };
}

function initialize({ root, dirs, env }, run, passwordFile) {
  // Publish only a fully initialized directory. Never adopt or clear an existing cluster.
  writeFileSync(passwordFile, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
  let staging;
  try {
    staging = mkdtempSync(join(dirs.data, "postgres-init-"));
    run("initdb", ["-D", staging, "--encoding=UTF8", "--no-locale", "--auth=scram-sha-256",
      "--username", env.POSTGRES_USER, "--pwfile", passwordFile]);
    const owner = { checkout: realpathSync.native(root), user: env.POSTGRES_USER };
    writeFileSync(join(staging, marker), JSON.stringify(owner), { flag: "wx" });
    renameSync(staging, dirs.postgres);
  } catch (error) {
    if (staging) rmSync(staging, { recursive: true, force: true });
    unlinkSync(passwordFile);
    throw error;
  }
}

function connection({ dirs, env }, run, passwordFile) {
  if (!localPath(passwordFile)?.isFile()) throw new Error(`Missing local PostgreSQL password file: ${passwordFile}`);
  const password = readFileSync(passwordFile, "utf8").trim();
  if (!password) throw new Error(`Empty PostgreSQL password file: ${passwordFile}`);
  const query = (database, sql) => run("psql", ["-XwAtq", "-v", "ON_ERROR_STOP=1", "-h", env.POSTGRES_HOST,
    "-p", env.POSTGRES_PORT, "-U", env.POSTGRES_USER, "-d", database, "-c", sql], password);
  const verify = () => {
    const pidFile = join(dirs.postgres, "postmaster.pid");
    localPath(pidFile);
    const [id, , , port] = readFileSync(pidFile, "utf8").split(/\r?\n/);
    if (port !== env.POSTGRES_PORT) throw new Error(`Running cluster uses POSTGRES_PORT=${port}; restore it before db down`);
    const live = query("postgres", "SELECT current_setting('data_directory'), split_part(pg_read_file('postmaster.pid'), chr(10), 1), current_setting('listen_addresses')");
    const [dir, pid, host] = live.split("|");
    if (pid?.trim() !== id || host !== env.POSTGRES_HOST || realpathSync.native(dir) !== realpathSync.native(dirs.postgres)) {
      throw new Error("PostgreSQL instance does not match this checkout");
    }
  };
  return { query, verify };
}

function postgresRunning(bin, dirs) {
  const pidFile = join(dirs.postgres, "postmaster.pid");
  if (!localPath(pidFile)?.isFile()) return false;
  const result = spawnSync(join(bin, "pg_ctl.exe"), ["status", "-D", dirs.postgres], {
    windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10000,
  });
  if (result.error) throw result.error;
  if (result.status === 0) return true;
  if (result.status === 3) return false;
  throw new Error(`pg_ctl status failed (${result.status}): ${(result.stderr || result.stdout).trim()}`);
}

// PostgreSQL writes this launch-specific PID file before recovery starts. A timed-out
// pg_ctl can leave that postmaster running, or a different instance may own the cluster.
function ownsPostmaster(dir, launch) {
  const markerFile = join(dir, launch);
  const pidFile = join(dir, "postmaster.pid");
  try {
    if (!localPath(markerFile)?.isFile() || !localPath(pidFile)?.isFile()) return false;
    const pid = readFileSync(markerFile, "utf8").trim();
    return /^\d+$/.test(pid) && pid === readFileSync(pidFile, "utf8").split(/\r?\n/, 1)[0];
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function provisionDatabases(env, query) {
  // loadWin10Config accepts only simple identifiers, including for the catalog lookup.
  for (const name of [env.POSTGRES_DB, env.DATA_ENGINE_DB]) {
    if (!query("postgres", `SELECT 1 FROM pg_database WHERE datname = '${name}'`)) {
      query("postgres", `CREATE DATABASE "${name}"`);
    }
    query(name, "CREATE EXTENSION IF NOT EXISTS vector");
    query(name, "SELECT vector_dims('[1,2]'::vector)");
  }
}

export async function managePostgres(config, action, { onStarted, expectedLaunch, startTimeout = 40 } = {}) {
  if (!["up", "status", "down"].includes(action)) throw new Error("Usage: pnpm dev:win10 db up|status|down");
  const { dirs, env, tools, ports } = config;
  const initialCluster = ownedCluster(config);
  if (!initialCluster && action !== "up") return "not initialized";
  if (!initialCluster) {
    await checkWin10Ports({ POSTGRES_PORT: ports.POSTGRES_PORT });
  }
  const { bin } = postgresTools(tools.pgBin, { provision: action === "up" });
  const run = pgCommand(bin);
  const ctl = (command, ...options) => run("pg_ctl", [command, "-D", dirs.postgres, "-w", "-t",
    command === "start" ? String(startTimeout) : "40", ...options]);
  let running = initialCluster && postgresRunning(bin, dirs);
  if (action === "status") {
    if (running) connection(config, run, join(dirs.data, "postgres.password")).verify();
    return running ? "running" : "stopped";
  }
  if (action === "down" && !running) return "stopped";
  if (initialCluster && !running) await checkWin10Ports({ POSTGRES_PORT: ports.POSTGRES_PORT });
  const passwordFile = join(dirs.data, "postgres.password");
  mkdirSync(dirs.data, { recursive: true });
  const lock = join(dirs.data, "postgres.lock");
  mkdirSync(lock);
  try {
    const initialized = ownedCluster(config);
    running = initialized && postgresRunning(bin, dirs);
    if (action === "down" && !running) return "stopped";
    if (expectedLaunch && !ownsPostmaster(dirs.postgres, expectedLaunch)) return "running";
    // Let PostgreSQL itself adjudicate stale PID files when acquiring its startup lock.
    if (!initialized) initialize(config, run, passwordFile);
    const { query, verify } = connection(config, run, passwordFile);
    const launch = running ? undefined : `win10-${randomBytes(16).toString("hex")}.pid`;
    try {
      if (launch) {
        const log = join(dirs.data, "postgres.log");
        localPath(log);
        ctl("start", "-l", log, "-o", `-h ${env.POSTGRES_HOST} -p ${env.POSTGRES_PORT} -c external_pid_file=${launch}`);
        if (!ownsPostmaster(dirs.postgres, launch)) throw new Error("Cannot confirm ownership of the new PostgreSQL instance");
      }
      verify();
      if (action === "up") provisionDatabases(env, query);
    } catch (error) {
      if (launch) {
        const deadline = Date.now() + 5000;
        while (!ownsPostmaster(dirs.postgres, launch) && Date.now() < deadline) await delay(100);
        if (ownsPostmaster(dirs.postgres, launch)) ctl("stop", "-m", "fast");
      }
      throw error;
    }
    if (action === "down") {
      ctl("stop", "-m", "fast");
      return "stopped";
    }
    if (launch) onStarted?.(() => managePostgres(config, "down", { expectedLaunch: launch }));
    return "running";
  } finally {
    rmdirSync(lock);
  }
}
