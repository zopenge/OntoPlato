# Native Windows full platform tests in 180 seconds

## Goal and scope

On the current Windows development machine (12 physical cores, 20 logical processors, 64 GB RAM), a developer running `pnpm test` at the root of an installed checkout should have a complete result in **at most 180 seconds**. Measure elapsed wall time from launching the command through exit of its last child, including package manager startup, the existing skill build, contracts and reference checks, and all workspace tests including Workbench Web. Dependencies and Node 24 are already installed. The separate `test:scripts`, Java, Twin and model/browser acceptance runs are outside this command.

## Approaches

The selected approach is staged optimization. Scheduling alone is smaller but leaves repeated collection and rendering costs. Previous single-worker runs spent 699 s in Workbench Web, 200 s in platform-web and 197 s in workbench-server; these are separate timings, not an end-to-end measurement of today's default. Running only affected tests or replaying cached successes would defeat the full-run requirement.

## Execution and isolation

1. Measure current phase costs and compare small, identical groups at different concurrency levels. Check whether slowdowns are in dependency loading, test work, waits, or contention. Use representative slow and fast files. Record elapsed timing, failures and counts locally, outside tracked files.
2. Keep one successful prebuild before consumers. Use bounded concurrency for independent work, with a single machine-wide worker budget, prioritizing heavy targets. Derive coverage from workspace scripts and existing exclusions. Keep tests that require separate processes, isolated module state or exclusive access to files isolated. Avoid parallel writes to shared outputs. Keep the current CI phases, explicit worker options and non-Windows execution compatible. Surface errors and propagate nonzero exit codes; on cancellation clean up only the current run's children and disposable files.
3. If over budget, target measured bottlenecks such as repeated dependency initialization or fixed polling loops. Prefer sharing immutable build inputs and waiting for observable readiness. Preserve every test's assertions, real execution, timeout protections, locale setup, mocks and cleanup. Do not globally disable isolation, retry failures until green, or modify system settings or running services. The implementer chooses worker limits, grouping and specific hot spots from measurements.

## Acceptance

### Accepted timing update

On 2026-12-17, after the successful 223.145 s and 228.526 s full runs were reported, the user accepted the current duration and requested commit and push. The original 180 s target remains the recorded optimization goal. Completion uses the accepted measured duration and the unchanged coverage and execution requirements. Further timing experiments and the two sub-180 s runs are no longer required.

Compare discovered files and per-target results to the original suite, including contracts, all 15 workspace Vitest packages and Workbench Web. The Windows reference is 346 contract passes and 760 unique Vitest files with 5,290 passes and 18 conditional skips. Preserve the observed Praxis selection and run without a configured database URL, as in the reference; never point these tests at the development database. Account for any added tests and every difference; no new exclusions, missing targets, duplicate execution or added skips. Test failure propagation independently of the timed success runs.

The original timing gate required two consecutive standalone `pnpm test` invocations, each successful within 180 seconds, with no special preparation or result reuse. The accepted timing update above supersedes that gate. Record the final successful full invocation and preserve every earlier failure and budget miss. A timeout is never a passing result. Keep existing development instances and data intact.
