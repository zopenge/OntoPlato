import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const runner = await import("./windows-node-tests.mjs");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "test 调度 & "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "job.mjs");
  writeFileSync(script, `import {appendFileSync} from 'node:fs';
    import {spawn} from 'node:child_process';
    const [id,code]=process.argv.slice(2);
    const record=(kind)=>appendFileSync(${JSON.stringify(join(root, "events"))},JSON.stringify({id,kind,pid:process.pid,workers:Number(process.env.VITEST_MAX_WORKERS||1),time:Date.now()})+'\\n');
    record('start');
    if(id==='tree') {const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});appendFileSync(${JSON.stringify(join(root, "grandchild"))},String(child.pid));setInterval(()=>{},1000)}
    else {setTimeout(()=>{record('end');process.exit(Number(code||0))},100)}
  `);
  const job = (id, workers = 1, code = 0) => ({ id, workers, cwd: root, command: process.execPath, args: [script, id, String(code)] });
  return { root, job, events: () => existsSync(join(root, "events")) ? readFileSync(join(root, "events"), "utf8").trim().split("\n").map(JSON.parse) : [] };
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

test("a failed prebuild prevents all test consumers", async t => {
  assert.equal(typeof runner.runWindowsTests, "function");
  const f = fixture(t);
  assert.equal(await runner.runWindowsTests({ root: f.root, budget: 2, prebuild: f.job("build", 1, 9), jobs: [f.job("consumer")], output: () => {} }), 9);
  assert.deepEqual(f.events().map(e => e.id), ["build", "build"]);
});

test("contracts finish before worker-limited consumers start", async t => {
  const f = fixture(t);
  assert.equal(await runner.runWindowsTests({ root: f.root, budget: 3, prebuild: f.job("build"), contracts: f.job("contracts"), jobs: [f.job("consumer")], output: () => {} }), 0);
  assert.deepEqual(f.events().map(e => `${e.id}:${e.kind}`), ["build:start", "build:end", "contracts:start", "contracts:end", "consumer:start", "consumer:end"]);
});

test("the Windows CLI loads the scheduler and runs discovered consumers after the build", { skip: process.platform !== "win32" }, t => {
  const f = fixture(t);
  writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "ontoplato", type: "module" }));
  writeFileSync(join(f.root, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
  mkdirSync(join(f.root, "scripts"));
  for (const file of ["ci-node-tests.mjs", "windows-node-tests.mjs", "pnpm-invocation.mjs", "batch-invocation.mjs", "node-test-packages.mjs"]) {
    const source = new URL(file, import.meta.url);
    if (existsSync(source)) copyFileSync(source, join(f.root, "scripts", file));
  }
  for (const [name, script] of [["skill-scripts", "build"], ["contracts", "test"], ["new", "test"]]) {
    const dir = join(f.root, "packages", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@ontomato/${name}`, scripts: { [script]: `node "${join(f.root, "job.mjs")}" ${name} 0` } }));
  }
  const result = spawnSync(process.execPath, [join(f.root, "scripts", "ci-node-tests.mjs"), "all"], { cwd: f.root, encoding: "utf8", timeout: 15_000 });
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

test("cancellation reaps its process tree and preserves an unrelated process", { skip: process.platform !== "win32" }, async t => {
  assert.equal(typeof runner.runJobs, "function");
  const f = fixture(t), controller = new AbortController();
  const other = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
  await once(other, "spawn");
  t.after(() => other.kill());
  const result = runner.runJobs([f.job("tree")], { budget: 1, signal: controller.signal, output: () => {} });
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(join(f.root, "grandchild"))) { assert.ok(Date.now() < deadline); await delay(20); }
  } finally { controller.abort(); }
  assert.notEqual(await result, 0);
  const descendant = Number(readFileSync(join(f.root, "grandchild"), "utf8"));
  assert.throws(() => process.kill(descendant, 0), { code: "ESRCH" });
  assert.equal(process.kill(other.pid, 0), true);
});
