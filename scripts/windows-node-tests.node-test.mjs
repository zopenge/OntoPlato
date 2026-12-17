import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const runner = await import("./windows-node-tests.mjs");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "test 调度 & "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "job.mjs");
  writeFileSync(script, `import {appendFileSync,existsSync} from 'node:fs';
    import {spawn} from 'node:child_process';
    const [id,code]=process.argv.slice(2);
    const record=(kind)=>appendFileSync(${JSON.stringify(join(root, "events"))},JSON.stringify({id,kind,pid:process.pid,workers:Number(process.env.VITEST_MAX_WORKERS||1),time:Date.now()})+'\\n');
    record('start');
    function startWorker() {
      const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
      appendFileSync(${JSON.stringify(join(root, "grandchild"))},String(child.pid));
      child.unref();
    }
    if(id==='orphan') {startWorker(); process.exit(7)}
    else if(id==='tree') {startWorker(); setInterval(()=>{},1000)}
    else if(id==='late-tree') {
      const timer=setInterval(()=>{
        if(!existsSync(${JSON.stringify(join(root, "release"))})) return;
        clearInterval(timer);
        startWorker();
        setInterval(()=>{},1000);
      },20);
    }
    else {setTimeout(()=>{record('end');process.exit(Number(code||0))},100)}
  `);
  const job = (id, workers = 1, code = 0) => ({ id, workers, cwd: root, command: process.execPath, args: [script, id, String(code)] });
  return { root, job, events: () => existsSync(join(root, "events")) ? readFileSync(join(root, "events"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [] };
}

test("the worker budget bounds concurrent children and runs every job once", async t => {
  assert.equal(typeof runner.runJobs, "function");
  for (const budget of [1, 3]) {
    const f = fixture(t);
    assert.equal(await runner.runJobs([f.job("a", 2), f.job("b", 2), f.job("c")], { budget, output: () => {} }), 0);
    let active = 0, peak = 0;
    const events = f.events();
    for (const e of events) { active += e.kind === "start" ? e.workers : -e.workers; peak = Math.max(peak, active); }
    assert.ok(peak <= budget, JSON.stringify(events));
    assert.equal(active, 0);
    assert.deepEqual(events.filter(e => e.kind === "end").map(e => e.id).sort(), ["a", "b", "c"]);
    if (budget === 3) assert.ok(peak > 1);
  }
});

test("a nonzero child is reported even when another child succeeds", async t => {
  assert.equal(typeof runner.runJobs, "function");
  const f = fixture(t);
  assert.equal(await runner.runJobs([f.job("bad", 1, 7), f.job("good")], { budget: 2, output: () => {} }), 7);
  assert.equal(f.events().filter(e => e.kind === "end").length, 2);
});

test("a child that cannot start makes the run fail", async t => {
  const f = fixture(t);
  const job = { ...f.job("missing"), command: join(f.root, "missing.exe") };
  assert.notEqual(await runner.runJobs([job], { budget: 1, output: () => {} }), 0);
});

test("distinct package names with the same sanitized stem keep separate logs", async t => {
  const f = fixture(t);
  const logDirectory = join(f.root, "logs");
  mkdirSync(logDirectory);
  const ids = ["@a/b_c:test", "@a_b/c:test"];
  const jobs = ids.map(id => ({ ...f.job(id), args: ["-p", JSON.stringify(id)] }));
  assert.equal(await runner.runJobs(jobs, { budget: 2, logDirectory, output: () => {} }), 0);
  const contents = readdirSync(logDirectory).map(name => readFileSync(join(logDirectory, name), "utf8").trim());
  assert.deepEqual(contents.sort(), ids);
});

test("synchronous launch failure stops already running jobs before returning", async t => {
  const f = fixture(t);
  let first;
  try {
    await assert.rejects(runner.runJobs([f.job("first"), f.job("bad")], {
      budget: 2, logDirectory: f.root, output: () => {},
      spawnChild: (command, args, options) => {
        if (first) throw new Error("launch failed");
        first = spawn(command, ["-e", "setTimeout(()=>{}, 10000)"], options);
        return first;
      },
    }), /launch failed/);
    assert.ok(first.exitCode != null || first.signalCode != null, "the first job is still running");
  } finally {
    if (first) await runner.stopChild(first);
  }
});

test("scheduler-managed Vitest children ignore inherited pool limits", () => {
  const env = runner.schedulerChildEnvironment({
    VITEST_MAX_THREADS: "8",
    VITEST_MIN_THREADS: "4",
    VITEST_MAX_FORKS: "8",
    VITEST_MIN_FORKS: "4",
    VITEST_MIN_WORKERS: "4",
    VITEST_MAX_WORKERS: "8",
    KEEP_ME: "yes",
  }, 2, true);
  assert.equal(env.VITEST_MAX_WORKERS, "2");
  for (const key of ["VITEST_MAX_THREADS", "VITEST_MIN_THREADS", "VITEST_MAX_FORKS", "VITEST_MIN_FORKS", "VITEST_MIN_WORKERS"]) {
    assert.equal(env[key], undefined, key);
  }
  assert.equal(env.KEEP_ME, "yes");
});

test("managed worker limits are case-insensitive in a spawned Windows child", { skip: process.platform !== "win32" }, () => {
  const env = runner.schedulerChildEnvironment({
    ...process.env,
    vitest_max_threads: "8",
    Vitest_Min_Threads: "4",
    vitest_max_forks: "8",
    Vitest_Min_Forks: "4",
    vitest_min_workers: "5",
    vitest_max_workers: "8",
  }, 2, true);
  const result = spawnSync(process.execPath, ["-e", "console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key])=>/^vitest_(min|max)_(threads|forks|workers)$/i.test(key)))))"], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { VITEST_MAX_WORKERS: "2" });
});

test("an unresponsive child causes a bounded cleanup failure", { timeout: 5_000 }, async () => {
  const child = Object.assign(new EventEmitter(), { pid: 42, kill: () => false });
  const result = await runner.stopChild(child);
  assert.equal(result.ok, false);
  assert.ok(result.error instanceof Error);
  assert.equal(child.listenerCount("exit"), 0);
});

test("a cancelled command exits promptly even if owned-child termination fails", t => {
  const f = fixture(t);
  const script = join(f.root, "cancel.mjs");
  const pidPath = join(f.root, "owned-pid");
  writeFileSync(script, `import { runJobs } from ${JSON.stringify(new URL("./windows-node-tests.mjs", import.meta.url).href)};
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const controller = new AbortController();
    const status = await runJobs([{ id: 'owned', workers: 1, command: process.execPath, args: ['-e','setInterval(()=>{},1000)'] }], {
      signal: controller.signal,
      spawnChild: (...args) => { const child = spawn(...args); writeFileSync(${JSON.stringify(pidPath)},String(child.pid)); child.once('spawn',()=>controller.abort()); return child; },
      stopProcess: async () => ({ok:false,error:new Error('simulated cleanup failure')})
    });
    process.exitCode = status;
  `);
  const started = Date.now();
  try {
    const result = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 3_000 });
    assert.equal(result.status, 130, result.stdout + result.stderr);
    assert.ok(Date.now() - started < 3_000);
    assert.match(result.stdout, /simulated cleanup failure/);
  } finally {
    if (existsSync(pidPath)) {
      const pid = Number(readFileSync(pidPath, "utf8"));
      try { process.kill(pid, "SIGKILL"); } catch { /* the owned child may have exited already */ }
    }
  }
});

test("cancellation returns failure when the last child exits successfully", async t => {
  const controller = new AbortController();
  const f = fixture(t);
  const child = new EventEmitter();
  Object.assign(child, { pid: 42, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough() });
  const status = runner.runJobs([f.job("last")], {
    budget: 1,
    signal: controller.signal,
    output: () => {},
    spawnChild: () => {
      queueMicrotask(() => {
        controller.abort();
        queueMicrotask(() => { child.exitCode = 0; child.closed = true; child.emit("close", 0); });
      });
      return child;
    },
    stopProcess: async () => ({ ok: true }),
  });
  assert.equal(await status, 130);
});

for (const [name, stopProcess] of [
  ["failed cancellation cleanup is reported and returns instead of waiting forever", async () => ({ ok: false, error: new Error("tree termination failure") })],
  ["synchronous cancellation cleanup errors are reported", () => { throw new Error("tree termination failure"); }],
]) {
  test(name, async t => {
    const f = fixture(t), controller = new AbortController(), output = [];
    let child;
    try {
      const status = await runner.runJobs([{ ...f.job("direct"), args: ["-e", "setTimeout(()=>{},10000)"] }], {
        budget: 1, signal: controller.signal, output: text => output.push(text), stopProcess,
        spawnChild: (...args) => {
          child = spawn(...args);
          child.once("spawn", () => controller.abort());
          return child;
        },
      });
      assert.equal(status, 130);
      assert.match(output.join(""), /tree termination failure/);
    } finally {
      if (child) await runner.stopChild(child);
    }
  });
}

test("scripts sharing package outputs run sequentially while other packages overlap", async t => {
  const f = fixture(t);
  const jobs = [f.job("node"), f.job("web"), f.job("independent")];
  jobs[0].resource = jobs[1].resource = "workbench";
  assert.equal(await runner.runJobs(jobs, { budget: 3, output: () => {} }), 0);
  const events = f.events();
  assert.ok(events.findIndex(e => e.id === "node" && e.kind === "end") < events.findIndex(e => e.id === "web" && e.kind === "start"));
  assert.ok(events.findIndex(e => e.id === "independent" && e.kind === "start") < events.findIndex(e => e.id === "node" && e.kind === "end"));
});

test("workspace discovery covers new packages and both Workbench scripts once", async t => {
  assert.equal(typeof runner.workspaceTestJobs, "function");
  const { root } = fixture(t);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "ontoplato", private: true }));
  writeFileSync(join(root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n  - "apps/*"\n');
  for (const [dir, name, scripts] of [["packages/new", "new", { test: "node job.mjs" }], ["apps/workbench", "@ontomato/workbench", { test: "vitest run", "test:web": "vitest run --root web" }], ["packages/apps-sdk", "@ontomato/apps-sdk", { test: "node --test" }]]) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "package.json"), JSON.stringify({ name, scripts }));
  }
  const jobs = await runner.workspaceTestJobs(root);
  assert.deepEqual(jobs.map(j => j.id).sort(), ["@ontomato/workbench:test", "@ontomato/workbench:test:web", "new:test"]);
});

test("a failed prebuild reports its log directory and prevents all test consumers", async t => {
  assert.equal(typeof runner.runWindowsTests, "function");
  const f = fixture(t), output = [];
  assert.equal(await runner.runWindowsTests({ root: f.root, budget: 2, prebuild: f.job("build", 1, 9), jobs: [f.job("consumer")], output: text => output.push(text) }), 9);
  assert.deepEqual(f.events().map(e => e.id), ["build", "build"]);
  const build = join(f.root, ".build");
  const logs = join(build, readdirSync(build)[0]);
  assert.ok(readdirSync(logs).some(file => file.endsWith(".log")));
  assert.ok(output.join("").includes(logs), "no path to the failed build log");
});

test("contracts finish before worker-limited consumers start", async t => {
  const f = fixture(t);
  assert.equal(await runner.runWindowsTests({ root: f.root, budget: 3, prebuild: f.job("build"), contracts: f.job("contracts"), jobs: [f.job("consumer")], output: () => {} }), 0);
  assert.deepEqual(f.events().map(e => `${e.id}:${e.kind}`), ["build:start", "build:end", "contracts:start", "contracts:end", "consumer:start", "consumer:end"]);
});

function cliFixture(t, consumer = "new") {
  const f = fixture(t);
  writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "ontoplato", type: "module" }));
  writeFileSync(join(f.root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
  mkdirSync(join(f.root, "scripts"));
  for (const file of ["ci-node-tests.mjs", "windows-node-tests.mjs", "windows-test-job.ps1", "pnpm-invocation.mjs", "batch-invocation.mjs", "node-test-packages.mjs"]) {
    const source = new URL(file, import.meta.url);
    copyFileSync(source, join(f.root, "scripts", file));
  }
  for (const [name, script] of [["skill-scripts", "build"], ["contracts", "test"], ["new", "test"]]) {
    const dir = join(f.root, "packages", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@ontomato/${name}`, scripts: { [script]: `node "${join(f.root, "job.mjs")}" ${name === "new" ? consumer : name} 0` } }));
  }
  return { ...f, cli: join(f.root, "scripts", "ci-node-tests.mjs") };
}

test("the Windows CLI loads the scheduler and runs discovered consumers after the build", { skip: process.platform !== "win32" }, t => {
  const f = cliFixture(t);
  const result = spawnSync(process.execPath, [f.cli, "all"], { cwd: f.root, encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const events = f.events();
  assert.deepEqual(events.filter(e => e.kind === "end").map(e => e.id).sort(), ["contracts", "new", "skill-scripts"]);
  assert.equal(events[1].id, "skill-scripts");
  assert.equal(events[1].kind, "end");
  writeFileSync(join(f.root, "events"), "");
  const explicit = spawnSync(process.execPath, [join(f.root, "scripts", "ci-node-tests.mjs"), "all", "--workers=1"], { cwd: f.root, encoding: "utf8", timeout: 15_000 });
  // The explicit path also invokes Workbench's web script; this fixture has no Workbench.
  assert.equal(explicit.status, 0, explicit.stdout + explicit.stderr);
  assert.doesNotMatch(explicit.stdout, /\[tests\] start/);
  assert.deepEqual(f.events().map(e => `${e.id}:${e.kind}`), ["skill-scripts:start", "skill-scripts:end", "contracts:start", "contracts:end", "new:start", "new:end"]);
});

test("a Windows runner with a broken startup handshake cannot launch a test", { skip: process.platform !== "win32" }, t => {
  const f = cliFixture(t);
  for (const input of ["", "\uFEFF\uFEFFstart", "start\n"]) {
    const result = spawnSync(process.execPath, [join(f.root, "scripts", "windows-node-tests.mjs")], { cwd: f.root, input, timeout: 5000 });
    assert.equal(result.status, 1);
  }
  assert.deepEqual(f.events(), []);
});

test("the Windows runner accepts the UTF-8 BOM sent by a PowerShell console on code page 65001", { skip: process.platform !== "win32" }, t => {
  const f = cliFixture(t);
  const result = spawnSync(process.execPath, [join(f.root, "scripts", "windows-node-tests.mjs")], {
    cwd: f.root, input: "\uFEFFstart", encoding: "utf8", timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(f.events().filter(e => e.kind === "end").map(e => e.id), ["skill-scripts", "contracts", "new"]);
});

test("a failed Windows command reports failure and reaps an orphaned worker", { skip: process.platform !== "win32" }, t => {
  const f = cliFixture(t, "orphan");
  const result = spawnSync(process.execPath, [f.cli, "all"], { cwd: f.root, encoding: "utf8", timeout: 15_000 });
  const worker = Number(readFileSync(join(f.root, "grandchild"), "utf8"));
  assert.ok(worker > 0);
  try {
    assert.equal(result.status, 7, result.stdout + result.stderr);
    assert.throws(() => process.kill(worker, 0), { code: "ESRCH" });
  } catch (error) {
    try { process.kill(worker, "SIGKILL"); } catch { /* the fixture already exited */ }
    throw error;
  }
});

async function checkCancellation(t, disconnect) {
  const consumer = disconnect ? "late-tree" : "tree";
  const f = cliFixture(t, consumer);
  // Windows child.kill("SIGINT") forcibly terminates the CLI. Exercise its listener separately.
  writeFileSync(join(f.root, "interrupt.mjs"), 'process.stdin.once("data", () => process.emit("SIGINT"));');
  const cli = spawn(process.execPath, ["--import", "./interrupt.mjs", f.cli, "all"], { cwd: f.root });
  let output = "";
  for (const stream of [cli.stdout, cli.stderr]) stream.on("data", chunk => { output += chunk; });
  const other = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  // The guard inherits these pipes and can outlive the CLI while it drains the job.
  const closed = once(cli, "close");
  let jobPid, workerPid;
  try {
    const startupDeadline = Date.now() + 15_000;
    while (!(jobPid = f.events().find(e => e.id === consumer)?.pid)) {
      assert.ok(cli.exitCode == null && Date.now() < startupDeadline, `fixture job did not start: ${output}`);
      await delay(20);
    }
    writeFileSync(join(f.root, "release"), "");
    const workerPath = join(f.root, "grandchild");
    while (!(workerPid = existsSync(workerPath) && Number(readFileSync(workerPath, "utf8")))) {
      assert.ok(cli.exitCode == null && Date.now() < startupDeadline, `worker did not start: ${output}`);
      await delay(20);
    }
    assert.ok(workerPid > 0);
    assert.equal(process.kill(workerPid, 0), true);
    if (disconnect) cli.kill();
    else cli.stdin.end("interrupt");
    const timeout = new AbortController();
    try {
      const [code] = await Promise.race([closed, delay(disconnect ? 3000 : 12_000, null, { signal: timeout.signal })
        .then(() => assert.fail(`guard did not exit: ${output}`))]);
      if (!disconnect) assert.equal(code, 130, output);
    } finally {
      timeout.abort();
    }
    assert.throws(() => process.kill(workerPid, 0), { code: "ESRCH" });
    assert.throws(() => process.kill(jobPid, 0), { code: "ESRCH" });
    assert.equal(process.kill(other.pid, 0), true);
  } catch (error) {
    for (const pid of [workerPid, jobPid]) {
      if (pid) { try { process.kill(pid, "SIGKILL"); } catch { /* the fixture already exited */ } }
    }
    throw error;
  } finally {
    if (cli.exitCode == null && cli.signalCode == null) cli.kill();
    cli.stdout.destroy();
    cli.stderr.destroy();
    other.kill();
  }
}

test("cancellation reaps its process tree and preserves an unrelated process", { skip: process.platform !== "win32" }, t => checkCancellation(t, false));

test("Windows CLI disconnect reaps workers created after a job starts", { skip: process.platform !== "win32" }, t => checkCancellation(t, true));
