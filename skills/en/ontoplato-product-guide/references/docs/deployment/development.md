# Local development and builds

This page is for OntoPlato developers, covering the repository layout, local development entry points, and container image builds. For production deployment with pre-built images, see [Install OntoPlato](install.md) and the repository root `README.md`.

## Repository layout

- `apps/`: final application entry points (`workbench`, `data-engine`, `agent-runtime`, `gateway`, `praxis`).
- `packages/`: shared TypeScript, Vue, and Java packages (backend `workbench-server`, `agent-runtime`, `data-engine-core`, `data-adapters/*` including `m3`, `skill-scripts`, plus layered frontend and product-layer packages `contracts`, `design-tokens`, `markdown`, `platform-auth`, `platform-core`, `foundation-ui`, `agent-shell-ui`, `panel-runtime`, `apps-sdk`, `platform-shell`, `platform-web`, `builtin-panels`, and `platform-admin`).
- `applications/`: built-in application sources (`data-agent`).
- `skills/`: bilingual built-in `ontoplato-*` skills (`skills/zh/` and `skills/en/`; see `skills/README.md` for the full catalog).
- `deploy/`: public Docker Compose orchestration, `.env.example`, `initdb.sh`, `prepare-env.py`, and `runtime_policy.py`.
- `docker/` and `dev/`: container build Dockerfiles and local development Compose files.

## Product image build entry points

Run `make build ARCH=amd64` (or `arm64`) at the repository root to build the five runnable images in order: `workbench`, `data-engine`, `agent-runtime`, `gateway`, and `praxis`. Each service also has its own Make target (`workbench`, `data-engine`, `agent-runtime`, `gateway`, `praxis`). Docker caches dependency layers before copying application source; the `workbench` image also bundles the unified browser frontend.

Local build aliases are `workbench:deploy-<arch>`, `data-engine:deploy-<arch>`, `ontomato-agent-runtime:deploy-<arch>`, `ontomato-gateway:deploy-<arch>`, and `ontomato-praxis:deploy-<arch>` (see `scripts/registry.sh` for GHCR publication names). Versioned tags include the source commit hash, and append a dirty marker whenever any participating source tree has uncommitted changes.

The build host needs Node.js 24+, Git, Make, and Docker with Buildx. `ARCH` defaults to the host architecture, and `PROMPT_LANG` (default `en`, supporting `zh` or `en`) selects the Java prompt language. Base image digests and pnpm versions are pinned in each Dockerfile. Host-level build arguments `DEBIAN_MIRROR`, `DEBIAN_SECURITY_MIRROR`, and `PIP_INDEX_URL` remain supported: when a Debian mirror is set, the build installs packages from it and restores the base image's original sources afterward, automatically falling back once to the original sources on failure; leave them empty to use official sources directly. `GITHUB_DOWNLOAD_PROXIES` optionally accepts space-separated URL prefixes tried in order before GitHub when `agent-runtime` downloads pinned Codex and nsjail binaries; every download is still verified against its locked SHA256.

See [Build and release](build-and-release.md) for branch and tag rules. GitHub runners use `BUILD_CACHE_REF` to maintain one `<image>-<arch>` reference per image and architecture in `ghcr.io/ontomato-ai/ontoplato-build-cache`. Development and RC builds read and write the cache with `mode=max`. Rehearsals only read it (`BUILD_CACHE_READ_ONLY=true`). `make build` never pushes images.

## Local development (Node and unified frontend)

After running `pnpm install` at the repository root, start the frontend and Node workbench processes with:

- `pnpm dev`: starts the agent runtime first, then runs the two processes below in the foreground (without the `8080` gateway); Vite waits for the workbench service to be ready, and signals are forwarded to child processes.
- `pnpm dev:server`: Node workbench service (`tsx watch src/index.ts` in `apps/workbench`, default port `3000`).
- `pnpm dev:web`: standalone Vite dev server for the unified frontend (port `5173`; to access via the unified gateway at `http://localhost:8080/`, use the one-command full-stack entry `pnpm dev:up` below).

Node.js 24+ and pnpm 9+ are required. Dependencies always use exact versions without `^` or `~`; `.npmrc` sets `save-exact=true` so `pnpm add` writes exact versions.

The agent runtime runs in a Docker container with a Linux session sandbox. Set `AGENT_RUNTIME_DEV_IMAGE` in the repository root `.env` to choose a compatible runtime image. PostgreSQL and the runtime's configured callback URLs must be reachable from the Docker container.

The Node service reads `.env` at the repository root (process environment variables take precedence) and writes runtime data to `data/`. Ontology Manager requests are proxied through the gateway to the data engine. When running `pnpm dev` alone, the Java data engine and PostgreSQL must be started separately.

## Windows 10 native development preflight

Run `pnpm dev:win10 check` from the repository root on Windows 10 x64 to check tools and local ports. The check reads installation information and briefly binds loopback ports. It does not start services or initialize a database.

1. Prepare Node.js 24+, pnpm 9+, Git for Windows (including Git Bash), JDK 21, PostgreSQL 17 with pgvector, Python 3.10 with `litellm`, `uvicorn`, `starlette`, and `httpx`, and the Codex CLI. Run `pnpm install --frozen-lockfile` to install workspace dependencies including PI. The check also verifies the repository's Maven Wrapper files.
2. To specify tool locations or ports, copy `.env.win10.example` to `.env.win10` and edit the settings in the template. Relative paths resolve from the repository root. Process variables take precedence over `.env.win10`; the check ignores `.env`. Use `WIN10_JAVA_HOME` to override `JAVA_HOME` and `PG_BIN` for the PostgreSQL `bin` directory. Python lookup tries `AGENT_RUNTIME_PYTHON`, then `data/gateway-venv/Scripts/python.exe`, then `PATH`. The check searches `PATH` for `codex.exe`, `codex.cmd`, or `codex.bat`. To select an npm installation explicitly, set `CODEX_EXE` to the path of `codex.cmd`.
3. Run `pnpm dev:win10 check --debug` to include the three debug ports. Success returns exit code `0`. For each `[error]`, install the missing dependency, correct the path, or change the busy port as indicated and retry. Delete `.env.win10` to remove file overrides.

## Native startup and backend debugging on Windows 10

Run `pnpm dev:win10` from the repository root on Windows 10 x64 to start PostgreSQL, the Java data engine, Agent Runtime (including the Python model gateway), Workbench, and Vite in the foreground. This entry point is for local development. Agent scripts run with the permissions of the current Windows user.

1. Prepare the dependencies in PowerShell. The commands below assume a checkout without a virtual environment or `.env.win10`. For existing installations, set the tool paths in `.env.win10`. Node.js `24.24.0` and Codex `0.171.0` are recommended. If an older Codex lacks `app-server --stdio --strict-config`, point `CODEX_EXE` to a compatible version.

   ```powershell
   pnpm install --frozen-lockfile
   py -3.10 -m venv data/gateway-venv
   .\data\gateway-venv\Scripts\python.exe -m pip install litellm==1.110.2 uvicorn==0.53.0 starlette==1.7.0 httpx==0.29.0
   Copy-Item .env.win10.example .env.win10
   pnpm dev:win10 check --debug
   ```

2. For breakpoints, start with `pnpm dev:win10 --debug`. The script builds skills, the SDK, and panels, then waits for each service to become ready. Each start rebuilds `data/win10/built-skills/` from `skills/`. Edit skills in the source directory and restart the development stack to apply changes. The first run also downloads Maven dependencies. After `[win10] ready`, open the URL printed in the terminal (default `http://127.0.0.1:25173`). Authentication, queries, Workbench APIs, MCP, the SDK, and event streams use the same browser entry point. Edit a frontend style to verify Vite hot updates.
3. After the first startup with an empty database, read `ONTOMATO_INITIAL_SUPER_ADMIN_PASSWORD` from `data/win10/.secrets/auth.env` and sign in as `superAdmin`. Set the Domain Admin Account and Domain Admin Password in **Super Admin Console → Create Domain**. Sign in as the domain administrator, select an object type in **Object browser**, and query the data. Use the existing credentials on subsequent starts.
4. Attach your IDE's remote JVM debugger to `127.0.0.1:25005` (`JAVA_DEBUG_PORT`), set a breakpoint in `HealthController`, and request `http://127.0.0.1:28087/health`. Recompile and use HotSwap for method body edits. Restart the development process for structural changes. Attach Node Inspector to `WORKBENCH_DEBUG_PORT` (`29229`) and `AGENT_DEBUG_PORT` (`29230`), then visit `http://127.0.0.1:23000/api/health` and `http://127.0.0.1:23001/health`, respectively. Saving Node sources reloads the processes; you may need to reattach the debugger. All ports here are template defaults.
5. Run `pnpm dev:win10 status` in a second terminal. Expect PostgreSQL to be `running` and all four services to be `ready`. `pnpm dev:win10 logs` shows the latest service logs from `data/win10/logs/`. On a port conflict, change the reported setting in `.env.win10` to avoid stopping other instances. If startup fails, check the corresponding log and `pnpm dev:win10 status` first.
6. Press `Ctrl+C` in the original terminal or run `pnpm dev:win10 down`, then check `status`. The database, credentials, and sessions persist under `data/win10/`. A database started separately with `db up` stays running. Stop services before changing settings, then use the original startup command again.

## Connected applications in native Windows 10 development

Native Windows Workbench serves local connected applications through the same-origin `/apps/` path. This example requires a data domain, application registration permission, and the TwinCore **service edition**. If building from the Twin repository, extract `dist/service/ontoplato-twin-release.zip` to a separate directory. The static archive of the same name directly under `dist/` lacks the service entry point.

### Configure the local upstream and domain allowlist

The upstream service listens only on `127.0.0.1`. The Windows Workbench Vite proxy reads `ONTOMATO_APP_UPSTREAMS` from `.env.win10` as a per-domain allowlist. Each JSON key is the target data domain ID, and each value is an array of complete loopback URLs allowed for that domain. The URL must exactly match the `upstream` used when the connected application is registered. Every proxy request rechecks the URL against the authenticated user's domain; identical URLs configured in separate domains do not share permission.

1. Stop the current development stack and edit `.env.win10` at the Workbench repository root. Replace `domain-id` with the actual data domain ID. If other domains already exist, add this domain to the same JSON object.

   ```dotenv
   ONTOMATO_APP_UPSTREAMS='{"domain-id":["http://127.0.0.1:38089"]}'
   ```

2. Run `pnpm dev:win10` and note the Workbench URL printed after `[win10] ready`. The Windows stack passes the allowlist to the local Vite proxy; the data engine remains responsible for entry authorization and the authenticated user identity. Never commit `.env.win10`.
3. Open a second PowerShell terminal at the Workbench repository root. Enter the extracted service directory containing `deploy` and `dist`. These commands create the scene directory and start TwinCore Editor in the foreground.

```powershell
$twinRelease = Resolve-Path -LiteralPath (Read-Host 'Enter the extracted TwinCore service directory')
$env:PORT = '38089'
$env:EDITOR_HOST = '127.0.0.1'
$env:TWIN_WORKBENCH_ORIGIN = (Read-Host 'Enter the Workbench URL printed by pnpm dev:win10').TrimEnd('/')
$env:TWIN_SCENE_STORE = (New-Item -ItemType Directory -Force -Path .\data\win10\twin-scenes).FullName
node (Join-Path $twinRelease 'deploy\editor.mjs')
```

TwinCore defaults to port `8080`. This example sets `PORT=38089` to match the allowlist. Set `TWIN_WORKBENCH_ORIGIN` to the actual Workbench URL, which defaults to `http://127.0.0.1:25173`. `pnpm dev:win10 status` checks only PostgreSQL, Java, Agent Runtime, Workbench, and Vite. In another terminal, run `(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:38089/).StatusCode` and expect `200`. Verify the scene catalog after signing in to Workbench.

### Register the connected application and establish the entry cookie

Using a domain administrator with application registration permission, call `POST /api/data-query/platform/applications/connected` through the Workbench gateway. The request must carry the domain administrator's current `tk` or `X-API-Key` credential. The example reads a temporary credential from an environment variable. Never write a real credential into a script. Use the connected application declaration supplied by the upstream release package, changing `upstream` to an allowed loopback URL. Before registering an existing ID again, check its owner and current upstream.

Set `upstreamPrefix` to `/` or the path required by the upstream service. A non-root path must start and end with `/`, as in `/editor/`. Each path segment may contain only ASCII letters, digits, underscores, and hyphens. Registration rejects `/editor` because it lacks the trailing slash.

```powershell
$twinRelease = Resolve-Path -LiteralPath (Read-Host 'Enter the extracted TwinCore service directory')
$body = Get-Content (Join-Path $twinRelease 'deploy\connected.example.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$body.upstream = 'http://127.0.0.1:38089'
$utf8 = [System.Text.UTF8Encoding]::new($false)
$json = $body | ConvertTo-Json -Depth 8 -Compress
$payload = $utf8.GetBytes($json)
$headers = @{ tk = $env:ONTOMATO_TK }
$workbenchUrl = (Read-Host 'Enter the Workbench URL printed by pnpm dev:win10').TrimEnd('/')
Invoke-RestMethod -Method Post -Uri "$workbenchUrl/api/data-query/platform/applications/connected" `
  -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $payload
```

Run this example in a separate PowerShell terminal after setting the temporary `ONTOMATO_TK` environment variable there. For an API key, use `$headers = @{ 'X-API-Key' = $env:ONTOMATO_API_KEY }` instead. A successful response contains `applicationId` and `entryPath`. A connected application must have an empty `panelUses`. Register a separate panel application for panel dependencies.

After sign-in, Workbench sets the same-origin, HttpOnly `ontomato_app_entry` cookie through `PUT /api/data-query/platform/applications/entry-cookie`. Vite checks each entry request at `/internal/app-entry`. For connected applications, Vite calls `/sso/verify` and tries `/sso/verifyByApiKey` only on `401`. The proxy returns `403` if an authenticated user lacks `data.domainId` or the domain does not allow the target URL. The proxy forwards cookies to the trusted loopback upstream. TwinCore verifies the user with Workbench and separates personal scenes by domain and user. Register only trusted services and never log cookies or credentials.

### Authorize, verify, and recover

1. After registration, grant the target role access to the application entry under **Permissions → Permission policies**. If you also installed the scene panel application, grant access to its panel entry separately.
2. Sign in to Workbench again as the target user. Check the application catalog and the `entryPath` returned at registration. Verify that the editor home page and static resources return `200`, then open the personal scene catalog through Workbench.

3. If loading fails, check the TwinCore root path `/` first, then `ONTOMATO_APP_UPSTREAMS` in `.env.win10`, the registered URL, the entry cookie, and the role permissions. Inspect the `/__twin/scenes.json` request through the same-origin Workbench entry. To roll back, run `pnpm dev:win10 down`, restore the original allowlist and upstream settings, restart the affected services, check the registered URL, and sign in again.

## PI, Codex, and scripts on Windows 10

PI and Codex share the domain model settings and run commands in Git Bash in native Windows development. You can leave the model settings empty for sign-in and data queries.

1. Set `LLM_BASE_URL` (including `/v1`), `LLM_API_KEY`, and `LLM_MODEL` for an OpenAI-compatible service in `.env.win10`, then start `pnpm dev:win10`. Choose a model that supports streaming and tool calls. With all three values set, the runtime initializes a default model for domains with no connections or models. Edit existing settings in **System settings → Models → Providers & models**. Removing environment variables does not delete saved connections.
2. Start separate sessions with PI and Codex agents. Upload `sample.txt`, ask the agent to run `cat inputs/sample.txt | tr a-z A-Z > outputs/result.txt` in Git Bash and return the file. Download and check the result, reopen the session for a follow-up, then start a long task and cancel it. If a run fails, check `agent-runtime.log` and the domain model connection.
3. Run `bash script.sh`, `node script.mjs`, or `python3 script.py` from the session workspace. Use forward slashes and quoted paths in Bash, for example `"$ONTOMATO_OUTPUT_DIR/result.txt"`. `ONTOMATO_WORKSPACE` names the workspace and `ONTOMATO_RUN_ID` identifies the current turn. `python3` uses the configured interpreter. Scripts requiring a Linux kernel or containers are outside the scope of native development.

## Local PostgreSQL on Windows 10

Run `pnpm dev:win10 db` commands from the repository root on Windows 10 x64 to manage PostgreSQL 17 for this checkout. Install pgvector first and set `PG_BIN` and `POSTGRES_PORT` (default `25432`) in `.env.win10` as needed. The server listens only on `127.0.0.1`.

1. The first `pnpm dev:win10 db up` initializes `data/win10/postgres`, saves a random password locally in `data/win10/postgres.password`, and enables and verifies `vector` in the workbench database `POSTGRES_DB` (default `ontoplato`) and data engine database `DATA_ENGINE_DB` (default `ontoplato_engine`). The names must differ. Choose `POSTGRES_USER` (default `ontoplato`) before initialization and keep the password file.
2. Run `pnpm dev:win10 db status` to confirm the state is `running`. Repeating `db up` reuses the running instance. If startup fails, check `data/win10/postgres.log`. While the server is running, `pnpm dev:win10 check` reports the database port as occupied.
3. Run `pnpm dev:win10 db down` to stop the server and keep its data. Stop it with the original settings before changing ports. The script refuses to take over another checkout's instance, an unmarked data directory, or a directory junction.

## Full platform tests on Windows

Run `pnpm test` from the repository root with the installed workspace dependencies. On Windows, the default entry builds skill scripts once, runs contracts and the panel-authoring reference check, and then schedules every workspace test target with a shared worker budget. This includes both Workbench test scripts. Each target keeps its package working directory and writes a separate log under the printed `.build/windows-tests-*` directory. A failed build or contracts check prevents later tests from starting. Any failed test makes the command fail.

The Windows scheduler retains file isolation and the existing timezone forks. Route tests wait for dynamic imports, Vue DOM updates, and message removal during cleanup. Every test runs on each invocation.

The default Windows entry point requires the built-in Windows PowerShell with `Add-Type` enabled. Before tests start, PowerShell assigns the scheduler to a Windows Job Object dedicated to this run. Pressing `Ctrl-C` or an unexpected exit of the test CLI triggers cleanup of the scheduler and its descendants in that job. If the job cannot be set up, the command reports an error and exits before running tests.

For a fixed worker count per package, run `node scripts/ci-node-tests.mjs all --workers=2`. Individual package commands and CI phase and shard arguments remain available. Non-Windows root runs use the existing sequential package schedule. These platform tests are separate from `pnpm test:scripts`, Java tests, and model or browser acceptance checks. Leave database test URLs unset for the default local suite. Its existing database-dependent skips remain conditional.

## Local development (Java data engine)

Instance graph browsing queries the data source on demand; startup neither scans business tables nor builds an in-memory instance graph. Overview counts instances per authorized object type and then proportionally reads at most 1,000 records using the largest-remainder method (ties broken by class name), reserving at least one node for each non-empty class when the budget allows; if the total is 1,000 or less all records are returned. Overview reads at most 2,000 relationships between sampled records; search returns up to 50 matches, and neighborhood expansion returns 100 relationships per page. Queries are read-only with a 10-second per-statement timeout and a shared concurrency limit of 4. Refreshing the overview recounts instances and caches the statistics for 60 seconds; full connection counts and connectivity statistics are not computed during browsing.

**JDK 21** is required locally. Running `node apps/data-engine/dev.mjs [extra Maven args]` from the repository root launches the official Maven Wrapper (`./mvnw` on POSIX, `.\mvnw.cmd` on Windows) in the foreground from the reactor root with `-B -ntp -DskipTests -pl apps/data-engine -am spring-boot:run`, running the current working tree directly without `mvn install`. Extra arguments are passed through to Maven as-is (for example `-o`).

- Before Spring starts, the JVM prepares `apps/data-engine/.dev` (`conf`, `skills`, `logs`, `python`; used as the JVM working directory with `conf` first on the classpath) using the same sync rules as the container: same-name files are overwritten, new files are added, extra files are kept, and `application.yml` is copied only when missing.
- Prepare `.env` from `.env.example` at the repository root; Node and Java share it, with process environment variables taking precedence. Missing files fail before Maven starts.
- This entry point starts only the JVM; PostgreSQL must be ready separately. External MCP servers are configured in the agent runtime.
- Foreground signal handling matches the full-stack entry: on Unix, `SIGINT`/`SIGTERM` are forwarded to the Maven Wrapper; on Windows, it waits for child processes in the same console to exit.

## Synchronize running versions after code updates

After pulling, merging, or switching code, confirm that local services loaded the current code and then verify page access. An open port or a health endpoint returning 200 does not establish version consistency. `pnpm dev:up` reuses an already running Java service without automatically determining whether its source changed.

1. Record the starting revision and uncommitted changes before updating. Inspect the changed paths and any uncommitted service sources or resources to identify affected services. Preserve local data and unrelated edits.
2. Changes to Java sources, Maven configuration, resources, generated product catalogs, authorization definitions, or migrations require recompilation and restarting the affected Java service through `node apps/data-engine/dev.mjs`. Confirm that the previous process stopped and wait for startup migrations to complete. The running process must have started after the relevant build.
3. Confirm that Node service watchers restarted their processes; explicitly synchronize and restart when dependencies, environment, or startup-generated resources changed. Synchronize dependencies when package manifests or lockfiles changed. Frontend-only styles and components normally use Vite hot reload. Rebuild containers only when their build inputs changed.
4. Check affected business APIs and pages with the current signed-in identity. When shared contracts or authorization changed, verify at least Personal workspace, Agent Platform, and Ontology Manager, including panel loading and authenticated read requests. Investigate unexpected 401/403 responses as version, migration, or request problems instead of bypassing them with broader permissions.

A local update is complete only after running versions, migrations, and access checks pass. Report unresolved failures explicitly; a successful pull or build alone is insufficient.

## One-command full-stack development entry point

From the repository root, `pnpm dev:up` / `pnpm dev:down` / `pnpm dev:status` / `pnpm dev:logs` manage the entire local development stack in order: PostgreSQL → Java ready → standalone runtime, gateway, and foreground Node processes. Java logs append to `apps/data-engine/.dev/logs/dev-backend.log`. The host must have **Node.js 24+, pnpm 9+, JDK 21, Docker, and Docker Compose v2** pre-installed (the orchestration scripts themselves require no extra third-party runtime tools).

- `dev:up`: checks ports, `.env`, and `dev/postgres.compose.yml`, then starts Compose. Only Node/Vite processes run in the foreground (explicitly setting `PORT=3000`), and `Ctrl-C` stops only that group; if PG/Java are already running for this worktree they are reused, and if a port is occupied by another process it exits with an error without touching other processes.
- `dev:down`: identifies and stops the frontend, Java entry point, and leftover Maven/RAGMain processes belonging to this worktree, re-verifying each PID's launch identity before stopping; finally runs `docker compose down` without `-v` to preserve data volumes.
- `dev:status` reports process ownership for this worktree and external port usage; `dev:logs` tails `dev-backend.log`.

Worktree identity: Compose project and volume names derive from the realpath of the product root (`<basename>-dev-<hash8>`), and services and volumes carry `dev.stack.root` and `dev.stack.product` labels; distinct worktrees stay isolated even when sharing a directory basename. After moving a directory, locate old volumes with `docker volume ls --filter label=dev.stack.product=<name>`; old volumes are not automatically migrated or deleted, and the database initialization script (`deploy/initdb.sh`) runs only when an empty volume is initialized for the first time.

Port conventions: Node (`3000`) and the unified frontend (`5173`) are fixed; PostgreSQL uses `POSTGRES_PORT` (default `5432`), and Java uses `SERVER_PORT` from `.env` (default `18087`). The browser entry for `pnpm dev:up` is `http://localhost:8080/`, with Ontology Manager at `/#/ontology`. `PUBLIC_BASE_PATH` prefixes both pages and APIs. Docker mounts the shared route template directly onto a pinned Nginx base image, so no product image build is needed for local development.
