# Local development and builds

This page is for OntoPlato developers, covering the repository layout, local development entry points, and container image builds. For production deployment with pre-built images, see [Install OntoPlato](install.md) and the repository root `README.md`.

## Repository layout

- `apps/`: final application entry points (`workbench`, `data-engine`, `agent-runtime`, `gateway`, `praxis`).
- `packages/`: shared TypeScript, Vue, and Java packages (backend `workbench-server`, `agent-runtime`, `data-engine-core`, `data-adapters/*` including `m3`, `skill-scripts`, plus layered frontend and product-layer packages `contracts`, `design-tokens`, `markdown`, `platform-auth`, `platform-core`, `foundation-ui`, `agent-shell-ui`, `panel-runtime`, `apps-sdk`, `platform-shell`, `platform-web`, `builtin-panels`, and `platform-admin`).
- `applications/`: built-in application sources (`data-agent`).
- `skills/`: all 20 bilingual built-in `ontoplato-*` skills (`skills/zh/` and `skills/en/`).
- `deploy/`: public Docker Compose orchestration, `.env.example`, `initdb.sh`, `prepare-env.py`, and `runtime_policy.py`.
- `docker/` and `dev/`: container build Dockerfiles and local development Compose files.

## Product image build entry points

Run `make build ARCH=amd64` (or `arm64`) at the repository root to build the five runnable images in order: `workbench`, `data-engine`, `agent-runtime`, `gateway`, and `praxis`. Each service also has its own Make target (`workbench`, `data-engine`, `agent-runtime`, `gateway`, `praxis`). Docker caches dependency layers before copying application source; the `workbench` image also bundles the unified browser frontend.

Local build aliases are `workbench:deploy-<arch>`, `data-engine:deploy-<arch>`, `ontomato-agent-runtime:deploy-<arch>`, `ontomato-gateway:deploy-<arch>`, and `ontomato-praxis:deploy-<arch>` (see `scripts/registry.sh` for GHCR publication names). Versioned tags include the source commit hash, and append a dirty marker whenever any participating source tree has uncommitted changes.

The build host needs Node.js 24+, Git, Make, and Docker with Buildx. `ARCH` defaults to the host architecture, and `PROMPT_LANG` (default `en`, supporting `zh` or `en`) selects the Java prompt language. Base image digests and pnpm versions are pinned in each Dockerfile. Host-level build arguments `DEBIAN_MIRROR`, `DEBIAN_SECURITY_MIRROR`, and `PIP_INDEX_URL` remain supported: when a Debian mirror is set, the build installs packages from it and restores the base image's original sources afterward, automatically falling back once to the original sources on failure; leave them empty to use official sources directly. `GITHUB_DOWNLOAD_PROXIES` optionally accepts space-separated URL prefixes tried in order before GitHub when `agent-runtime` downloads pinned Codex and nsjail binaries; every download is still verified against its locked SHA256.

CI publishes final images: pushes to `develop` publish the moving `dev` tag; `v<major>.<minor>.<patch>-rc.<N>` tags on `release/*` publish fixed `<version>` and moving `rc` tags (without touching `main` or `latest`); formal `v<major>.<minor>.<patch>` tags on `main` (fast-forwarded from `release/<major>.<minor>`) publish fixed `<version>` and moving `latest` tags. Other `v*` tag shapes do not publish images. PRs targeting `develop`, `release/*`, or `main` run checks only without publishing images (see `.github/workflows/pr-checks.yml`). GitHub Runners maintain BuildKit cache via `BUILD_CACHE_REF` in a dedicated cache package (`ghcr.io/ontomato-ai/ontoplato-build-cache`): one `<image>-<arch>` ref per image and architecture, read/write with `mode=max` on mainline and release tags and read-only (`BUILD_CACHE_READ_ONLY=true`) on rehearsal branches so intermediate layers are reused on fresh runners. `make build` never pushes images.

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

## Local development (Java data engine)

Instance graph browsing queries the data source on demand; startup neither scans business tables nor builds an in-memory instance graph. Overview counts instances per `inStarChart` object type and then proportionally reads at most 500 records using the largest-remainder method (ties broken by class name); if the total is 500 or less all records are returned, and very small classes may have no overview nodes while remaining searchable. Overview reads at most 2,000 relationships between sampled records; search returns up to 50 matches, and neighborhood expansion returns 100 relationships per page. Queries are read-only with a 10-second per-statement timeout and a shared concurrency limit of 4. Refreshing the overview recounts instances and caches the statistics for 60 seconds; full connection counts and connectivity statistics are not computed during browsing.

**JDK 21** is required locally. Running `node apps/data-engine/dev.mjs [extra Maven args]` from the repository root launches the official Maven Wrapper (`./mvnw` on POSIX, `.\mvnw.cmd` on Windows) in the foreground from the reactor root with `-B -ntp -DskipTests -pl apps/data-engine -am spring-boot:run`, running the current working tree directly without `mvn install`. Extra arguments are passed through to Maven as-is (for example `-o`).

- Before Spring starts, the JVM prepares `apps/data-engine/.dev` (`conf`, `skills`, `logs`, `python`; used as the JVM working directory with `conf` first on the classpath) using the same sync rules as the container: same-name files are overwritten, new files are added, extra files are kept, and `application.yml` is copied only when missing.
- Prepare `.env` from `.env.example` at the repository root; Node and Java share it, with process environment variables taking precedence. Missing files fail before Maven starts.
- This entry point starts only the JVM; PostgreSQL must be ready separately. External MCP servers are configured in the agent runtime.
- Foreground signal handling matches the full-stack entry: on Unix, `SIGINT`/`SIGTERM` are forwarded to the Maven Wrapper; on Windows, it waits for child processes in the same console to exit.

## One-command full-stack development entry point

From the repository root, `pnpm dev:up` / `pnpm dev:down` / `pnpm dev:status` / `pnpm dev:logs` manage the entire local development stack in order: PostgreSQL → Java ready → standalone runtime, gateway, and foreground Node processes. Java logs append to `apps/data-engine/.dev/logs/dev-backend.log`. The host must have **Node.js 24+, pnpm 9+, JDK 21, Docker, and Docker Compose v2** pre-installed (the orchestration scripts themselves require no extra third-party runtime tools).

- `dev:up`: checks ports, `.env`, and `dev/postgres.compose.yml`, then starts Compose. Only Node/Vite processes run in the foreground (explicitly setting `PORT=3000`), and `Ctrl-C` stops only that group; if PG/Java are already running for this worktree they are reused, and if a port is occupied by another process it exits with an error without touching other processes.
- `dev:down`: identifies and stops the frontend, Java entry point, and leftover Maven/RAGMain processes belonging to this worktree, re-verifying each PID's launch identity before stopping; finally runs `docker compose down` without `-v` to preserve data volumes.
- `dev:status` reports process ownership for this worktree and external port usage; `dev:logs` tails `dev-backend.log`.

Worktree identity: Compose project and volume names derive from the realpath of the product root (`<basename>-dev-<hash8>`), and services and volumes carry `dev.stack.root` and `dev.stack.product` labels; distinct worktrees stay isolated even when sharing a directory basename. After moving a directory, locate old volumes with `docker volume ls --filter label=dev.stack.product=<name>`; old volumes are not automatically migrated or deleted, and the database initialization script (`deploy/initdb.sh`) runs only when an empty volume is initialized for the first time.

Port conventions: Node (`3000`) and the unified frontend (`5173`) are fixed; PostgreSQL uses `POSTGRES_PORT` (default `5432`), and Java uses `SERVER_PORT` from `.env` (default `18087`). The browser entry for `pnpm dev:up` is `http://localhost:8080/`, with Ontology Manager at `/#/ontology`. `PUBLIC_BASE_PATH` prefixes both pages and APIs. Docker mounts the shared route template directly onto a pinned Nginx base image, so no product image build is needed for local development.
