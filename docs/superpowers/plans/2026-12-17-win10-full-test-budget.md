# Native Windows Full Test Budget Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two consecutive successful root `pnpm test` runs on the current Windows workstation, each at most 180 seconds from launch to exit.

**Architecture:** Keep the prebuild and contracts checks, then overlap independent package scripts within one worker budget. Use test-only optimizations for measured hot paths if scheduling alone exceeds the budget.

**Tech Stack:** Windows, Node 24, pnpm, Vitest 1.6, Vue, happy-dom, node:test.

**Spec:** [Windows full test design](../specs/2026-12-17-win10-full-test-budget-design.md)

## Global Constraints

- Use the installed checkout and keep development services and data intact. No configured database URL for acceptance.
- Keep script exclusions, assertions, isolation, per-file mocks, timeouts, locale setup, cleanup and real execution. No cached test results or retries.
- Preserve explicit worker settings, CI phases and non-Windows behavior. Count startup, the skill build, contracts, its reference check, and all 16 Vitest targets.

## Review Focus

- A new workspace test must run once; Workbench has two independent scripts.
- Small worker budgets must make progress without oversubscription.
- A failed build must prevent consumers; a failing child must not be hidden by another success.
- Cancellation must leave unrelated processes running and reap this run's children.
- Speedups must preserve module identity for root and component imports, and timezone cases in forked processes.

---

### Task 1: Measure and protect the original coverage

**Files:** Local evidence only: `.build/win10-tests-180s.md`, `.build/180s-*.log`, `.build/180s-check.mjs`.

**Interfaces:** Read `.build/soma-test-summary-final.json` and the logs it indexes. Produce `node .build/180s-check.mjs <run-log>` comparing sorted target, path, case and skip tuples with duplicates retained.

- [x] Compare the same 14 Workbench Web files at 2 and 10 workers. Record wall time, collection time and all 128 results for each.
- [x] Make a missing or duplicated file fail the comparison: `assert.deepEqual(actual.sort(), reference.sort())`. Check 760 files, 5,290 Vitest passes, 18 conditional Praxis skips, 346 contracts passes and reference check success.
- [x] Time the existing build and tests. Record the first budget overrun or failure and leave original logs intact. Use no machine-wide changes.

### Task 2: Schedule the Windows default

**Files:** `package.json`, `scripts/ci-node-tests.mjs`, `scripts/node-test-packages.mjs`, `scripts/windows-node-tests.mjs`, `scripts/windows-test-job.ps1`, `scripts/windows-node-tests.node-test.mjs`.

**Interfaces:** `runNodeTestPhase(phase, { shard, workers })` selects the Windows default only for `all` without an explicit worker count. `runWindowsTests` uses existing pnpm invocation helpers, catch-all exclusions and workspace metadata. Job completion returns a numeric process status.

- [x] Write behavior tests against temporary workspace scripts: `assert.deepEqual(completed.sort(), ['new:test','workbench:test','workbench:test:web'])`, `assert.ok(peak <= budget)` with one and multiple workers, `assert.equal(buildFailure.consumers, 0)`, `assert.notEqual(failure.status, 0)`. Abort a running job and check its child is gone and a separate process is alive.
- [x] Run `node --test scripts/windows-node-tests.node-test.mjs` and establish the missing behavior.
- [x] Run a single prebuild before consumers. Overlap heavy targets and independent small jobs, using bounded worker counts, separate package working directories and run-owned disposable paths where needed. Retain per-target logs, propagate errors, drain children and scope cancellation to their process trees.
- [x] Run `node --test scripts/windows-node-tests.node-test.mjs scripts/workflow-guard.node-test.mjs` and verify failures, cancellation, discovery and CI coverage. Run timed `pnpm test` and compare the result to Task 1.
- [x] Commit only the runner and its tests after verification: `git commit -m "perf: bound concurrent Windows platform tests" -- package.json scripts/ci-node-tests.mjs scripts/windows-node-tests.mjs scripts/windows-node-tests.node-test.mjs`.

### Task 3: Reduce measured overhead and accept the result

The user accepted the measured duration on 2026-12-17 and requested commit and push. Apply the spec's accepted timing update when completing this task. Preserve the original timing evidence and complete final coverage verification and review.

**Files:** As indicated by profiling, `scripts/vitest-defaults.ts`, `apps/workbench/web/vitest.config.ts`, `packages/platform-web/vitest.config.ts`, `apps/workbench/web/src/manager/__tests__/{product-shell,product-routes-render}.test.ts`. Document shipped options in `docs/{zh,en}/deployment/development.md`.

**Interfaces:** Keep `vitestTimeouts(setupFiles?: string[])` and the package scripts' configuration contracts. Use `.build/180s-check.mjs` from Task 1.

- [x] If a run is over budget, compare the slow group's collection, environment and test costs. Test one candidate at a time on the same files. For dependency changes check `assert.equal(root.ElMessage, deep.ElMessage)` and real form, dialog and message behavior. For slow route waits check rendered content, errors and redirects under existing timeouts. Retain only demonstrated improvements.
- [x] Verify timezone files remain in their configured pools, all scope checks pass and no new skips occur. Run lint and type checks for changed scripts and configurations. Check translated documentation structure and `git diff --check`.
- [x] Apply the user's accepted timing update in place of the original two-run 180-second gate. The pre-review invocation passed in 246.797 seconds with all original coverage preserved. Earlier successful trials took 222.928, 255.303, 223.145, 228.526 and 226.851 seconds, all above the original goal. The baseline and first scheduler invocation failed and remain recorded locally.
- [x] Record evidence in `.build/win10-tests-180s.md` and commit only verified test optimizations and their paired documentation using `git commit -m "perf: reduce isolated test startup on Windows"` with explicit paths.

### Review follow-up

- [x] Protect route teardown with `finally`, clear inherited worker overrides regardless of case and isolate colliding log names. Check synchronous launch errors, cancellation and exit status propagation.
- [x] Bind the scheduler to a per-run Windows Job Object before starting any tests. An earlier snapshot-based cleanup missed late descendants. Verify cancellation and loss of the CLI with real pnpm children, including an unrelated process and a worker created after startup.
- [x] Diagnose eight Agent Runtime HTTP failures in a 211.414-second run. The local server could bind a port blocked by Fetch. Select a compatible port before issuing requests, and test rebinding with a real listener and Fetch call. The 213.353-second pre-guard run passed with the original 760 files, one added MCP case and all original skips.
- [x] Verify interactive output, cancellation and startup on Windows console code pages `437` and `65001`. Accept one optional UTF-8 BOM on the startup token, reject malformed input and print the log directory before prebuild. Scheduler and workflow checks passed 29/29.
- [x] Share `scripts/vitest-http-fixture.ts` with the two Workbench Server suites that failed with Fetch `bad port` in a 212.758-second run. Forcing blocked ports on the first allocation reproduced the issue in all 28 cases; the same cases passed with real HTTP after rebinding. No request or test was retried.
- [x] Complete independent re-review after the guard, console and HTTP fixes. No outstanding findings. `pnpm test:scripts` passed with 320 passes, one conditional PostgreSQL skip, and a successful SDK reference check. Type checks passed for Workbench Web, Workbench Server and Agent Runtime.
- [x] Run the reviewed Windows entry point with Node 24.24.0 and no test database URL. `pnpm test` exited 0 in 224.408 seconds, above the original 180-second goal. Per-file comparison confirmed all 16 Vitest targets and 760 files, 5,291 passes (one added MCP regression), the same 18 conditional skips and 346 contract passes.
