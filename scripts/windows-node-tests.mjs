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

function stopTree(child) {
  if (!child.pid || child.exitCode !== null) return Promise.resolve();
  if (process.platform !== "win32") { child.kill("SIGTERM"); return Promise.resolve(); }
  return new Promise(resolve => {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    killer.once("error", resolve);
    killer.once("close", resolve);
  });
}

export async function runJobs(jobs, { budget = availableParallelism(), signal, output = text => process.stdout.write(text), logDirectory } = {}) {
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error("Worker budget must be a positive integer");
  const pending = [...jobs], active = new Map(), resources = new Set();
  let used = 0, status = 0;
  const stopping = [];
  const abort = () => { for (const child of active.keys()) stopping.push(stopTree(child)); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    while (pending.length || active.size) {
      if (signal?.aborted) { pending.length = 0; status ||= 130; }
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
        const fd = logDirectory ? openSync(join(logDirectory, `${job.id.replace(/[^a-z0-9.-]/gi, "_")}.log`), "wx") : undefined;
        output(`[tests] start ${job.id} (${workers} workers)\n`);
        const child = spawn(invocation.command, invocation.args, {
          cwd: job.cwd, windowsVerbatimArguments: invocation.verbatim,
          env: { ...process.env, ...job.env, VITEST_MAX_WORKERS: String(workers) },
          stdio: ["ignore", fd ?? "pipe", fd ?? "pipe"],
        });
        used += workers;
        if (job.resource) resources.add(job.resource);
        const chunks = [];
        if (fd === undefined) {
          child.stdout.on("data", chunk => chunks.push(chunk));
          child.stderr.on("data", chunk => chunks.push(chunk));
        }
        const done = new Promise(resolve => {
          let error;
          child.once("error", value => { error = value; });
          child.once("close", code => {
            if (fd !== undefined) closeSync(fd);
            output(fd === undefined ? Buffer.concat(chunks).toString() : readFileSync(join(logDirectory, `${job.id.replace(/[^a-z0-9.-]/gi, "_")}.log`), "utf8"));
            if (error) output(`${error.message}\n`);
            output(`[tests] end ${job.id} (exit ${code ?? 1})\n`);
            resolve({ child, job, workers, code: code ?? 1 });
          });
        });
        active.set(child, done);
      }
      if (!active.size) break;
      const finished = await Promise.race(active.values());
      active.delete(finished.child);
      used -= finished.workers;
      resources.delete(finished.job.resource);
      if (finished.code !== 0) status ||= finished.code;
    }
    await Promise.all(stopping);
    return status;
  } finally { signal?.removeEventListener("abort", abort); }
}

export async function runWindowsTests({ root = repository, budget = availableParallelism(), signal, output, prebuild, contracts, jobs, logDirectory } = {}) {
  if (!logDirectory) {
    mkdirSync(join(root, ".build"), { recursive: true });
    logDirectory = mkdtempSync(join(root, ".build", "windows-tests-"));
  }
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
  (output ?? (text => process.stdout.write(text)))(`[tests] budget ${budget}, logs ${logDirectory}\n`);
  return runJobs(consumers, options);
}
