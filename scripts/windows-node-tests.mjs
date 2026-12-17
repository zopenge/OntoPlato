import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pnpmInvocation } from "./pnpm-invocation.mjs";
import { catchAllPackageExclusions, CONTRACTS_PACKAGE, PREBUILD_PACKAGE, WEB_TEST_PACKAGE } from "./node-test-packages.mjs";

const repository = fileURLToPath(new URL("..", import.meta.url));
const forkedPackages = new Set(["@ontomato/workbench-server", "@ontomato/platform-web"]);
const packageWorkers = new Map([
  ["@ontomato/workbench-server", 4],
  ["@ontomato/platform-web", 4],
  ["@ontomato/agent-shell-ui", 3],
  ["@ontomato/agent-runtime", 2],
]);

function pnpmJob(id, cwd, args, options = {}) {
  const { command, args: parameters, verbatim } = pnpmInvocation(args);
  return { id, cwd, command, args: parameters, verbatim, workers: 1, ...options };
}

export function schedulerChildEnvironment(parent, workers, vitest) {
  const env = {};
  for (const [name, value] of Object.entries(parent)) {
    if (/^VITEST_MAX_WORKERS$/i.test(name)) continue;
    if (vitest && /^VITEST_(?:MIN_WORKERS|(?:MAX|MIN)_(?:THREADS|FORKS))$/i.test(name)) continue;
    env[name] = value;
  }
  env.VITEST_MAX_WORKERS = String(workers);
  return env;
}

export async function workspaceTestJobs(root = repository) {
  const invocation = pnpmInvocation(["-r", "list", "--depth=-1", "--json"]);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: root, encoding: "utf8", windowsVerbatimArguments: invocation.verbatim,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || "Cannot discover workspace tests");
  const excluded = new Set(catchAllPackageExclusions(false));
  const jobs = [];
  for (const pkg of JSON.parse(result.stdout)) {
    const { scripts = {} } = JSON.parse(readFileSync(join(pkg.path, "package.json"), "utf8"));
    for (const script of ["test", "test:web"]) {
      if (!scripts[script] || excluded.has(pkg.name)) continue;
      const web = pkg.name === WEB_TEST_PACKAGE && script === "test:web";
      const workers = web ? 8 : packageWorkers.get(pkg.name) ?? 2;
      jobs.push(pnpmJob(`${pkg.name}:${script}`, pkg.path, ["run", script], {
        workers, vitest: /\bvitest\s+run\b/.test(scripts[script]),
        forked: forkedPackages.has(pkg.name), resource: pkg.path,
        priority: web ? 100 : forkedPackages.has(pkg.name) ? 90 : 0,
      }));
    }
  }
  return jobs.sort((a, b) => b.priority - a.priority);
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

export async function stopChild(child) {
  if (!child.pid || child.exitCode != null || child.signalCode != null) return { ok: true };
  try { child.kill("SIGTERM"); } catch { /* the child may have exited already */ }
  if (await waitForChildExit(child, 1_000)) return { ok: true };
  try { child.kill("SIGKILL"); } catch { /* the child may have exited already */ }
  if (await waitForChildExit(child, 1_000)) return { ok: true };
  return { ok: false, error: new Error(`Child ${child.pid} did not exit after SIGTERM or SIGKILL`) };
}

export async function runJobs(jobs, { budget = availableParallelism(), signal, output = text => process.stdout.write(text), logDirectory, spawnChild = spawn, stopProcess = stopChild } = {}) {
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error("Worker budget must be a positive integer");
  const pending = [...jobs], active = new Map(), resources = new Set();
  let used = 0, status = 0, sequence = 0;
  let resolveCancelled;
  const cancelled = new Promise(resolve => { resolveCancelled = resolve; });
  const abort = () => {
    status ||= 130;
    resolveCancelled(null);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) abort();
    while (!signal?.aborted && (pending.length || active.size)) {
      for (let i = 0; i < pending.length && !signal?.aborted;) {
        const job = pending[i], workers = Math.min(budget, job.workers);
        if (used + workers > budget || (job.resource && resources.has(job.resource))) { i++; continue; }
        pending.splice(i, 1);
        const flags = job.vitest ? ["--minWorkers=1", `--maxWorkers=${workers}`] : [];
        if (job.vitest && job.forked) {
          if (workers === 1) flags.push("--pool=forks");
          else flags.push(`--poolOptions.threads.maxThreads=${workers - 1}`, "--poolOptions.forks.maxForks=1");
        }
        // Re-escape the complete pnpm command after adding worker arguments.
        const invocation = job.vitest ? pnpmInvocation(["run", job.id.endsWith(":test:web") ? "test:web" : "test", ...flags]) : job;
        const logPath = logDirectory ? join(logDirectory, `${sequence++}-${job.id.replace(/[^a-z0-9.-]/gi, "_")}.log`) : undefined;
        output(`[tests] start ${job.id} (${workers} workers)\n`);
        const fd = logPath ? openSync(logPath, "wx") : undefined;
        let child;
        try {
          child = spawnChild(invocation.command, invocation.args, {
            cwd: job.cwd, windowsVerbatimArguments: invocation.verbatim,
            env: schedulerChildEnvironment({ ...process.env, ...job.env }, workers, job.vitest),
            stdio: ["ignore", fd ?? "pipe", fd ?? "pipe"],
          });
        } finally {
          // The child inherits its own handle. Release ours even if spawn throws.
          if (fd !== undefined) closeSync(fd);
        }
        used += workers;
        if (job.resource) resources.add(job.resource);
        const chunks = [];
        if (fd === undefined) {
          child.stdout.on("data", chunk => chunks.push(chunk));
          child.stderr.on("data", chunk => chunks.push(chunk));
        }
        active.set(child, new Promise(resolve => {
          let error;
          child.once("error", value => { error = value; });
          child.once("close", code => {
            resolve({ child, job, workers, code: code ?? 1, error, logPath, chunks });
          });
        }));
      }
      if (!active.size) break;
      const finished = await Promise.race([...active.values(), cancelled]);
      if (finished === null) break;
      active.delete(finished.child);
      used -= finished.workers;
      resources.delete(finished.job.resource);
      output(finished.logPath ? readFileSync(finished.logPath, "utf8") : Buffer.concat(finished.chunks).toString());
      if (finished.error) output(`${finished.error.message}\n`);
      output(`[tests] end ${finished.job.id} (exit ${finished.code})\n`);
      if (finished.code !== 0) status ||= finished.code;
    }
    return status;
  } finally {
    signal?.removeEventListener("abort", abort);
    // Release direct children on scheduler errors. The outer Windows job owns all descendants.
    await Promise.all([...active.keys()].map(async child => {
      try {
        const result = await stopProcess(child);
        if (!result.ok) output(`[tests] ${result.error.message}\n`);
      } catch (error) {
        output(`[tests] Failed to stop child ${child.pid}: ${error.message}\n`);
      } finally {
        child.stdout?.destroy();
        child.stderr?.destroy();
        if (child.exitCode == null && child.signalCode == null) {
          child.unref();
          output(`[tests] Child ${child.pid ?? "unknown"} remains active after cleanup\n`);
        }
      }
    }));
  }
}

export async function runWindowsTests({ root = repository, budget = availableParallelism(), signal, output, prebuild, contracts, jobs, logDirectory } = {}) {
  if (!logDirectory) {
    mkdirSync(join(root, ".build"), { recursive: true });
    logDirectory = mkdtempSync(join(root, ".build", "windows-tests-"));
  }
  (output ?? (text => process.stdout.write(text)))(`[tests] budget ${budget}, logs ${logDirectory}\n`);
  const options = { budget, signal, output, logDirectory };
  const build = await runJobs([prebuild ?? pnpmJob(`${PREBUILD_PACKAGE}:build`, root, ["--filter", PREBUILD_PACKAGE, "build"])], options);
  if (build || signal?.aborted) return build || 130;
  // node:test creates its own process pool, so finish it before allocating Vitest workers.
  const contractJob = contracts ?? (jobs === undefined ? pnpmJob(`${CONTRACTS_PACKAGE}:test`, root, ["--filter", CONTRACTS_PACKAGE, "test"]) : undefined);
  if (contractJob) {
    const status = await runJobs([contractJob], options);
    if (status || signal?.aborted) return status || 130;
  }
  const consumers = jobs ?? await workspaceTestJobs(root);
  return runJobs(consumers, options);
}

export function runWindowsTestCommand({ signal } = {}) {
  if (signal?.aborted) return Promise.resolve(130);
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const guard = spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    fileURLToPath(new URL("./windows-test-job.ps1", import.meta.url)),
    "-Node", process.execPath, "-Runner", fileURLToPath(import.meta.url),
  ], { windowsHide: true, stdio: ["pipe", "inherit", "inherit"] });

  return new Promise((resolve, reject) => {
    let timeout;
    let error;
    const finish = code => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(signal?.aborted ? 130 : (code ?? 1));
    };
    const abort = () => {
      guard.stdin.end();
      timeout = setTimeout(() => {
        process.stderr.write("[tests] Windows test job cleanup timed out\n");
        try { guard.kill(); } catch { /* the guard may have exited already */ }
        guard.stdin.destroy();
        guard.unref();
        finish(130);
      }, 10_000);
    };
    guard.stdin.on("error", () => { /* the guard may close its input before cancellation */ });
    guard.once("error", value => { error = value; });
    guard.once("close", finish);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Wait until the guardian has assigned this process to the job before starting any tests.
  let start = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) start += chunk;
  // Windows PowerShell may emit a UTF-8 BOM on console code page 65001.
  process.exitCode = start.replace(/^\uFEFF/, "") === "start" ? await runWindowsTests() : 1;
}
