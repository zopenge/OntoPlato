import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadWin10Config } from "./dev-win10.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "win10 pg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("native database settings follow the checkout and keep service databases distinct", t => {
  const root = fixture(t);
  writeFileSync(join(root, ".env.win10"), "POSTGRES_USER=local_dev\nPOSTGRES_DB=app_dev\nDATA_ENGINE_DB=engine_dev\n");
  const { env } = loadWin10Config(root, { postgres_db: "test_app", PGHOSTADDR: "192.0.2.1" });
  assert.equal(env.POSTGRES_DB, "test_app");
  assert.equal(env.AGENT_RUNTIME_DATABASE, "test_app");
  assert.equal(env.DATA_ENGINE_DB, "engine_dev");
  assert.equal(env.POSTGRES_USER, "local_dev");
  assert.equal(env.PGHOSTADDR, undefined);
  assert.throws(() => loadWin10Config(root, { DATA_ENGINE_DB: "app_dev" }), /DATA_ENGINE_DB/);
  for (const name of ["template1", "postgres", "a-b", "a".repeat(64), "bad;name"]) {
    assert.throws(() => loadWin10Config(root, { POSTGRES_DB: name }), /POSTGRES_DB/);
  }
});

test("status and down on an absent cluster leave no files and need no installed server", async t => {
  const { managePostgres } = await import("./dev-win10-postgres.mjs");
  const config = loadWin10Config(fixture(t), { PG_BIN: "missing" });
  for (const action of ["status", "down"]) assert.equal(await managePostgres(config, action), "not initialized");
  assert.equal(existsSync(config.dirs.data), false);
  await assert.rejects(managePostgres(config, "reset"), /up.*status.*down/);
});

test("foreign clusters and linked data directories are refused before invoking PostgreSQL", async t => {
  const { managePostgres } = await import("./dev-win10-postgres.mjs");
  const config = loadWin10Config(fixture(t), { PG_BIN: "missing" });
  const dir = config.dirs.postgres;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "PG_VERSION"), "17\n");
  for (const action of ["up", "status", "down"]) await assert.rejects(managePostgres(config, action), /unmanaged/i);
  assert.equal(readFileSync(join(dir, "PG_VERSION"), "utf8"), "17\n");
  const other = loadWin10Config(fixture(t), { PG_BIN: "missing" });
  mkdirSync(other.dirs.data, { recursive: true });
  symlinkSync(dir, other.dirs.postgres, "junction");
  await assert.rejects(managePostgres(other, "down"), /link|junction/i);
});

test("busy PostgreSQL port blocks initialization without disturbing the listener", async t => {
  const { managePostgres } = await import("./dev-win10-postgres.mjs");
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => listener.close());
  const config = loadWin10Config(fixture(t), { POSTGRES_PORT: String(listener.address().port), PG_BIN: "missing" });
  await assert.rejects(managePostgres(config, "up"), /POSTGRES_PORT.*EADDRINUSE/);
  assert.equal(existsSync(config.dirs.postgres), false);
  assert.ok(listener.listening);
});

const pgBin = process.env.WIN10_TEST_PG_BIN;
test("Windows CLI provisions both databases, preserves a vector across restart and stops only its own server", {
  skip: process.platform !== "win32" || !pgBin,
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "win10 pg smoke-"));
  const scripts = join(root, "scripts");
  mkdirSync(scripts);
  for (const file of ["dev-win10.mjs", "dev-win10-tools.mjs", "batch-invocation.mjs", "dev-win10-postgres.mjs"]) {
    copyFileSync(join(import.meta.dirname, file), join(scripts, file));
  }
  copyFileSync(join(import.meta.dirname, "../.env.win10.example"), join(root, ".env.win10.example"));
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = String(listener.address().port);
  await new Promise(done => listener.close(done));
  const env = {
    ...process.env, PG_BIN: pgBin, POSTGRES_PORT: port, POSTGRES_USER: "dev_owner",
    POSTGRES_DB: "dev_platform", DATA_ENGINE_DB: "dev_engine", PGHOSTADDR: "192.0.2.1", PGSERVICE: "unrelated",
  };
  const cli = (action, overrides) => spawnSync(process.execPath, [join(scripts, "dev-win10.mjs"), "db", action], {
    cwd: root, env: { ...env, ...overrides }, encoding: "utf8", timeout: 90000,
  });
  const run = action => {
    const result = cli(action);
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    return result.stdout;
  };
  t.after(() => {
    const stopped = cli("down");
    if (stopped.status === 0 && !existsSync(join(root, "data/win10/postgres/postmaster.pid"))) {
      rmSync(root, { recursive: true, force: true });
    } else assert.fail(`Check the temporary cluster at ${root}: ${stopped.stderr}`);
  });
  assert.match(run("status"), /not initialized/);
  const first = run("up");
  const password = readFileSync(join(root, "data/win10/postgres.password"), "utf8").trim();
  assert.ok(password && !first.includes(password));
  function query(db, sql) {
    const result = spawnSync(join(pgBin, "psql.exe"), ["-XwAtq", "-h", "127.0.0.1", "-p", port, "-U", "dev_owner", "-d", db, "-c", sql], {
      env: { ...process.env, PGPASSWORD: password, PGCONNECT_TIMEOUT: "4" }, encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  assert.equal(query("dev_platform", "SHOW listen_addresses"), "127.0.0.1");
  assert.equal(query("dev_platform", "SELECT vector_dims('[1,2]'::vector)"), "2");
  query("dev_engine", "CREATE TABLE sample (v vector(2)); INSERT INTO sample VALUES ('[3,4]')");
  const started = query("dev_platform", "SELECT pg_postmaster_start_time()");
  run("up");
  assert.equal(query("dev_platform", "SELECT pg_postmaster_start_time()"), started);
  const mismatch = cli("down", { POSTGRES_PORT: port === "32101" ? "32102" : "32101" });
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /POSTGRES_PORT/);
  assert.match(run("status"), /running/);
  run("down");
  assert.match(run("down"), /stopped/);
  // Expire the wait immediately, while still launching the real postmaster.
  const { managePostgres } = await import("./dev-win10-postgres.mjs");
  const config = loadWin10Config(root, env);
  await assert.rejects(managePostgres(config, "up", { startTimeout: 0 }), /pg_ctl failed/);
  await delay(1000);
  assert.match(run("status"), /stopped/);
  assert.equal(existsSync(join(config.dirs.postgres, "postmaster.pid")), false);
  const passwordFile = join(root, "data/win10/postgres.password");
  writeFileSync(passwordFile, "invalid-local-password\n");
  try {
    assert.notEqual(cli("up").status, 0);
    assert.match(run("status"), /stopped/);
    assert.equal(existsSync(join(root, "data/win10/postgres/postmaster.pid")), false);
  } finally {
    writeFileSync(passwordFile, password + "\n");
  }
  writeFileSync(join(root, "data/win10/postgres/postmaster.pid"), "4294967295\n");
  assert.match(run("status"), /stopped/);
  unlinkSync(join(root, "data/win10/postgres/postmaster.pid"));
  const shutdown = [];
  const acquire = () => managePostgres(config, "up", { onStarted: release => shutdown.push(release) });
  // An independent db up between preflight and acquisition keeps ownership.
  run("up");
  await acquire();
  for (const release of shutdown.splice(0)) await release();
  assert.equal(query("dev_engine", "SELECT v <-> '[0,0]'::vector FROM sample"), "5");
  run("down");
  await acquire();
  assert.equal(shutdown.length, 1);
  run("down");
  run("up");
  await shutdown.pop()();
  assert.match(run("status"), /running/);
  run("down");
  await acquire();
  await shutdown.pop()();
  assert.match(run("status"), /stopped/);
});
