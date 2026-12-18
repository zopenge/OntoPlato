# 本地开发与构建

本页面向 OntoPlato 开发者，说明仓库目录结构、本地开发启动入口以及容器镜像构建方式。使用预构建镜像部署生产环境请看[安装 OntoPlato](install.md)与仓根 `README.zh-CN.md`。

## 仓库目录结构

- `apps/`：最终应用入口（`workbench`、`data-engine`、`agent-runtime`、`gateway`、`praxis`）。
- `packages/`：共享的 TypeScript、Vue 与 Java 包（服务端 `workbench-server`、`agent-runtime`、`data-engine-core`、含 `m3` 在内的 `data-adapters/*`、`skill-scripts`，以及按层拆分的前端与产品层包 `contracts`、`design-tokens`、`markdown`、`platform-auth`、`platform-core`、`foundation-ui`、`agent-shell-ui`、`panel-runtime`、`apps-sdk`、`platform-shell`、`platform-web`、`builtin-panels`、`platform-admin`）。
- `applications/`：内置应用源文件（`data-agent`）。
- `skills/`：中英文内置 `ontoplato-*` 技能（`skills/zh/` 与 `skills/en/`，完整目录见 `skills/README.md`）。
- `deploy/`：公开 Docker Compose 编排、`.env.example`、`initdb.sh`、`prepare-env.py` 与 `runtime_policy.py`。
- `docker/` 与 `dev/`：容器构建 Dockerfile 与本地开发 Compose 编排。

## 产品镜像构建入口

在仓库根目录执行 `make build ARCH=amd64`（或 `arm64`），按顺序构建 5 张可运行镜像：`workbench`、`data-engine`、`agent-runtime`、`gateway` 与 `praxis`。每个服务也都有各自的 Make 目标（`workbench`、`data-engine`、`agent-runtime`、`gateway`、`praxis`）。Docker 会缓存依赖层，之后再拷贝应用源码；`workbench` 镜像同时包含统一浏览器前端。

本地构建别名分别为 `workbench:deploy-<arch>`、`data-engine:deploy-<arch>`、`ontomato-agent-runtime:deploy-<arch>`、`ontomato-gateway:deploy-<arch>` 和 `ontomato-praxis:deploy-<arch>`（GHCR 发布镜像名见 `scripts/registry.sh`）。带版本号的标签包含源码提交哈希；任一参与构建的源码树存在未提交改动时会附带 dirty 标记。

构建宿主机需要 Node.js 24+、Git、Make 以及支持 Buildx 的 Docker。`ARCH` 默认取宿主机架构，`PROMPT_LANG`（默认 `en`，支持 `zh` 或 `en`）选择 Java 提示词语言。基础镜像摘要与 pnpm 版本写在各自的 Dockerfile 中。宿主机级构建参数保留 `DEBIAN_MIRROR`、`DEBIAN_SECURITY_MIRROR` 和 `PIP_INDEX_URL`：配置 Debian 镜像源时先从该源安装包再恢复基础镜像原源，安装失败则自动回退原源重试一次；留空则直接使用官方源。`GITHUB_DOWNLOAD_PROXIES` 可选填写空格分隔的 URL 前缀，供 `agent-runtime` 镜像在从 GitHub 下载固定版本的 Codex、nsjail 前依次尝试；每次下载都会校验锁定 SHA256。

各分支和标签的发布规则见[构建与发布](build-and-release.md)。GitHub Runner 通过 `BUILD_CACHE_REF` 在独立缓存包（`ghcr.io/ontomato-ai/ontoplato-build-cache`）中为每张镜像的每种架构维护一个 `<image>-<arch>` 引用。开发线与 RC 构建使用 `mode=max` 读写缓存，彩排分支只读（`BUILD_CACHE_READ_ONLY=true`）。`make build` 不推送镜像。

## 本地开发（Node 与统一前端）

在仓库根目录执行 `pnpm install` 后，可通过以下命令启动前端与 Node 工作台进程：

- `pnpm dev`：先启动 agent 运行时，再在前台运行以下两个进程（不含 `8080` 网关）；Vite 会等待工作台服务就绪，信号会转发给子进程。
- `pnpm dev:server`：Node 工作台服务（在 `apps/workbench` 中执行 `tsx watch src/index.ts`，默认端口 `3000`）。
- `pnpm dev:web`：单独启动统一前端的 Vite 开发服务（端口 `5173`；如需通过统一网关 `http://localhost:8080/` 访问，请使用下文一键全栈入口 `pnpm dev:up`）。

需要 Node 24+ 和 pnpm 9+。依赖一律使用精确版本号，不使用 `^` 或 `~`；`.npmrc` 配置了 `save-exact=true`，`pnpm add` 会写入精确版本。

agent 运行时运行在带 Linux 会话沙箱的 Docker 容器中。在仓库根目录 `.env` 中设置 `AGENT_RUNTIME_DEV_IMAGE` 选择兼容的运行时镜像。PostgreSQL 与运行时配置的回调地址必须可从 Docker 容器访问。

Node 服务读取仓根 `.env`（进程环境变量优先级更高），运行数据写入 `data/`。本体管理器请求经由网关转发到数据引擎。单独运行 `pnpm dev` 时，Java 数据引擎与 PostgreSQL 需另行就绪。

## Windows 10 原生开发预检

在 Windows 10 x64 的仓库根目录运行 `pnpm dev:win10 check`，检查工具和本机端口。预检只读取安装信息并短暂绑定回环端口，不启动服务或初始化数据库。

1. 准备 Node.js 24+、pnpm 9+、Git for Windows（含 Git Bash）、JDK 21、PostgreSQL 17（含 pgvector）、Python 3.10（含 `litellm`、`uvicorn`、`starlette`、`httpx`）和 Codex CLI。执行 `pnpm install --frozen-lockfile` 安装工作区依赖（含 PI）。预检也会检查仓库内的 Maven Wrapper 文件。
2. 如需指定工具位置或端口，复制 `.env.win10.example` 为 `.env.win10`，按模板填写。相对路径从仓库根目录解析。进程环境变量优先于 `.env.win10`，预检不读取 `.env`。可用 `WIN10_JAVA_HOME` 覆盖 `JAVA_HOME`，用 `PG_BIN` 指定 PostgreSQL 的 `bin` 目录。Python 优先使用 `AGENT_RUNTIME_PYTHON`，其次是 `data/gateway-venv/Scripts/python.exe`，最后查找 `PATH`。预检从 `PATH` 查找 `codex.exe`、`codex.cmd` 或 `codex.bat`；如需指定 npm 安装的入口，可将 `CODEX_EXE` 设为 `codex.cmd` 的路径。
3. 运行 `pnpm dev:win10 check --debug` 可追加检查三个调试端口。成功时退出码为 `0`。如遇 `[error]`，按提示补齐依赖、修正路径或更改被占用的端口后重试。删除 `.env.win10` 可撤销文件覆盖。

## Windows 10 原生启动与后端调试

在 Windows 10 x64 的仓库根目录执行 `pnpm dev:win10`，即可在前台启动 PostgreSQL、Java 数据引擎、Agent Runtime（含 Python 模型网关）、Workbench 和 Vite。此入口只用于本机开发，Agent 脚本以当前 Windows 用户的权限运行。

1. 在 PowerShell 中准备依赖。下面的命令适用于尚未创建虚拟环境和 `.env.win10` 的工作区。已有环境可直接在 `.env.win10` 中指定工具路径。建议使用 Node.js `24.24.0` 和 Codex `0.171.0`；旧版 Codex 如果缺少 `app-server --stdio --strict-config`，请将 `CODEX_EXE` 指向兼容版本。

   ```powershell
   pnpm install --frozen-lockfile
   py -3.10 -m venv data/gateway-venv
   .\data\gateway-venv\Scripts\python.exe -m pip install litellm==1.110.2 uvicorn==0.53.0 starlette==1.7.0 httpx==0.29.0
   Copy-Item .env.win10.example .env.win10
   pnpm dev:win10 check --debug
   ```

2. 需要断点时，用 `pnpm dev:win10 --debug` 启动。脚本先构建技能、SDK 和面板，再逐个等待服务就绪。每次启动都会从 `skills/` 重新生成 `data/win10/built-skills/`，请在源目录修改技能，重启开发栈后生效。首次运行还需下载 Maven 依赖。看到 `[win10] ready` 后打开终端显示的地址（默认 `http://127.0.0.1:25173`）。浏览器通过同一入口访问认证、查询、Workbench API、MCP、SDK 和事件流。修改前端样式即可验证 Vite 热更新。
3. 空库首次启动后，从 `data/win10/.secrets/auth.env` 读取 `ONTOMATO_INITIAL_SUPER_ADMIN_PASSWORD`，用 `superAdmin` 登录。在 **超管控制台 → 新建域** 设置域管理员账号和密码。切换到域管理员后，在 **对象浏览器** 中选择对象类型并查询数据。再次启动时使用已有账号和密码。
4. 将 IDE 的远程 JVM 调试器连接到 `127.0.0.1:25005`（`JAVA_DEBUG_PORT`），在 `HealthController` 设置断点并请求 `http://127.0.0.1:28087/health`。修改方法体后重新编译并用 HotSwap 加载；结构性变更需重启开发进程。用 Node Inspector 分别连接 `WORKBENCH_DEBUG_PORT`（`29229`）和 `AGENT_DEBUG_PORT`（`29230`），访问 `http://127.0.0.1:23000/api/health` 和 `http://127.0.0.1:23001/health`。Node 源码保存后进程自动重载，调试器可能需要重新连接。以上端口均为模板默认值。
5. 在另一终端运行 `pnpm dev:win10 status`，确认 PostgreSQL 为 `running`、四个服务均为 `ready`。`pnpm dev:win10 logs` 显示 `data/win10/logs/` 下各服务最近的日志。端口冲突时，修改报错指出的 `.env.win10` 配置项，避免停止其他实例。启动失败时先检查相应日志和 `pnpm dev:win10 status`。
6. 在启动终端按 `Ctrl+C` 或执行 `pnpm dev:win10 down`，再用 `status` 确认停止。脚本保留 `data/win10/` 下的数据库、凭据和会话；单独用 `db up` 启动的数据库会继续运行。调整配置前先停止服务，再用原命令启动。

## Windows 10 原生开发中的连接应用

Windows 原生工作台通过同源 `/apps/` 路径访问本机连接应用。以下示例需要已有数据域、应用登记权限和 TwinCore **服务版**发行包。若从 Twin 仓库构建，请使用 `dist/service/ontoplato-twin-release.zip`，解压到独立目录；`dist/` 下的同名静态包不含服务入口。

### 配置本机上游与域允许列表

上游服务只监听 `127.0.0.1`，Windows 工作台的 Vite 代理从 `.env.win10` 中的 `ONTOMATO_APP_UPSTREAMS` 读取按域划分的允许列表。JSON 的键是目标数据域 ID，值是该域允许访问的完整回环地址数组；地址必须与连接应用登记时的 `upstream` 完全一致。每次代理请求都会按已认证用户的数据域重新核对上游地址；不同数据域即使配置了相同地址，也不会共享允许权限。

1. 在工作台仓库根目录停止当前开发栈，编辑 `.env.win10`。将 `domain-id` 替换为实际数据域 ID；已有其他域时，将本域合并到同一个 JSON 对象中。

   ```dotenv
   ONTOMATO_APP_UPSTREAMS='{"domain-id":["http://127.0.0.1:38089"]}'
   ```

2. 运行 `pnpm dev:win10`，记录 `[win10] ready` 输出的工作台 URL。Windows 栈会把允许列表传给本机 Vite 代理；数据引擎仍负责入口权限和认证用户身份。不要提交 `.env.win10`。
3. 在工作台仓库根目录打开另一个 PowerShell 终端，输入包含 `deploy` 和 `dist` 的服务版解压目录。以下命令会创建场景目录并在前台启动 TwinCore Editor。

```powershell
$twinRelease = Resolve-Path -LiteralPath (Read-Host '请输入 TwinCore 服务版解压目录')
$env:PORT = '38089'
$env:EDITOR_HOST = '127.0.0.1'
$env:TWIN_WORKBENCH_ORIGIN = (Read-Host '请输入 pnpm dev:win10 输出的工作台 URL').TrimEnd('/')
$env:TWIN_SCENE_STORE = (New-Item -ItemType Directory -Force -Path .\data\win10\twin-scenes).FullName
node (Join-Path $twinRelease 'deploy\editor.mjs')
```

TwinCore 默认监听 `8080`，示例用 `PORT=38089` 匹配允许列表。`TWIN_WORKBENCH_ORIGIN` 必须是工作台实际地址，默认是 `http://127.0.0.1:25173`。`pnpm dev:win10 status` 只检查 PostgreSQL、Java、Agent Runtime、Workbench 和 Vite。另开终端执行 `(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:38089/).StatusCode`，应返回 `200`。场景目录需要从工作台登录后验证。

### 登记连接应用与建立入口 Cookie

使用有应用登记权限的域管理员，通过工作台网关调用 `POST /api/data-query/platform/applications/connected`。请求必须携带当前域管理员的 `tk` 或 `X-API-Key` 凭据。下面示例从临时环境变量读取凭据，不要把真实凭据写入脚本。请求体应使用上游发行包提供的连接应用声明，并将 `upstream` 改为允许列表中的回环地址。重复登记前先核对应用 ID 的归属和现有上游地址。

将 `upstreamPrefix` 设为 `/` 或上游服务要求的路径。非根路径必须以 `/` 开头和结尾，例如 `/editor/`。每个路径段只能包含英文字母、数字、下划线和连字符。登记时会拒绝缺少末尾斜线的 `/editor`。

```powershell
$twinRelease = Resolve-Path -LiteralPath (Read-Host '请输入 TwinCore 服务版解压目录')
$body = Get-Content (Join-Path $twinRelease 'deploy\connected.example.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$body.upstream = 'http://127.0.0.1:38089'
$utf8 = [System.Text.UTF8Encoding]::new($false)
$json = $body | ConvertTo-Json -Depth 8 -Compress
$payload = $utf8.GetBytes($json)
$headers = @{ tk = $env:ONTOMATO_TK }
$workbenchUrl = (Read-Host '请输入 pnpm dev:win10 输出的工作台 URL').TrimEnd('/')
Invoke-RestMethod -Method Post -Uri "$workbenchUrl/api/data-query/platform/applications/connected" `
  -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $payload
```

在单独的 PowerShell 终端运行示例，先在该终端配置临时环境变量 `ONTOMATO_TK`。如使用 API Key，将请求头改为 `$headers = @{ 'X-API-Key' = $env:ONTOMATO_API_KEY }`。成功响应包含 `applicationId` 和 `entryPath`。连接应用的 `panelUses` 必须为空；有面板依赖时请单独登记面板应用。

登录后，工作台通过 `PUT /api/data-query/platform/applications/entry-cookie` 设置同源、HttpOnly 的 `ontomato_app_entry` Cookie。Vite 对每次入口请求调用 `/internal/app-entry` 检查权限。对于连接应用，Vite 调用 `/sso/verify`，仅在返回 `401` 时改用 `/sso/verifyByApiKey`。已认证用户缺少 `data.domainId` 或该域未允许目标地址时，代理返回 `403`。代理会向可信回环上游转发 Cookie，TwinCore 据此向工作台验证用户并按域和用户隔离个人场景。仅登记可信服务，勿记录 Cookie 或凭据。

### 授权、验证与恢复

1. 登记连接应用后，在 **权限管理 → 权限策略** 给目标角色授权应用入口。若另装了场景面板应用，另行授权相应面板入口。
2. 使用目标账号重新登录工作台，检查应用目录和登记返回的 `entryPath`。确认编辑器首页和静态资源返回 `200`，并通过工作台打开个人场景目录。

3. 若加载失败，先检查 TwinCore 根路径 `/` 是否响应，再核对 `.env.win10` 中的 `ONTOMATO_APP_UPSTREAMS`、登记地址、入口 Cookie 和角色权限。通过工作台同源入口检查 `/__twin/scenes.json` 请求。若需回退，运行 `pnpm dev:win10 down`，恢复原允许列表和上游配置，重新启动相应服务，核对登记地址后重新登录。

## Windows 10 的 PI、Codex 和脚本

Windows 原生开发环境中的 PI 和 Codex 共用域模型配置，均使用 Git Bash 执行命令。仅登录和查询数据时可以留空模型配置。

1. 在 `.env.win10` 中填写兼容 OpenAI 的 `LLM_BASE_URL`（含 `/v1`）、`LLM_API_KEY` 和 `LLM_MODEL`，再启动 `pnpm dev:win10`。选择支持流式响应和工具调用的模型。三个值齐全时，Runtime 会为没有连接和模型的域初始化默认模型。已有配置请在 **系统设置 → 模型 → 服务商和模型** 中修改；移除环境变量不会删除已保存的连接。
2. 分别使用 PI 和 Codex 智能体创建会话。上传 `sample.txt`，要求智能体用 Git Bash 运行 `cat inputs/sample.txt | tr a-z A-Z > outputs/result.txt` 并返回文件。下载结果核对内容，重新打开会话追问，再发起一个长任务验证取消。若运行失败，检查 `agent-runtime.log` 和域模型连接。
3. 从会话工作区调用 `bash script.sh`、`node script.mjs` 或 `python3 script.py`。在 Bash 中使用正斜杠和带引号的路径，例如 `"$ONTOMATO_OUTPUT_DIR/result.txt"`。`ONTOMATO_WORKSPACE` 是工作区，`ONTOMATO_RUN_ID` 标识当前轮次。`python3` 使用配置的 Python 解释器。需要 Linux 内核或容器的脚本不在原生开发范围内。

## Windows 10 本地 PostgreSQL

在 Windows 10 x64 的仓库根目录使用 `pnpm dev:win10 db` 管理当前工作区的 PostgreSQL 17。先安装 pgvector，按需在 `.env.win10` 里设置 `PG_BIN` 和 `POSTGRES_PORT`（默认 `25432`）。实例只监听 `127.0.0.1`。

1. 首次运行 `pnpm dev:win10 db up` 时，脚本初始化 `data/win10/postgres`，将随机密码保存在本地 `data/win10/postgres.password`，并在工作台库 `POSTGRES_DB`（默认 `ontoplato`）和数据引擎库 `DATA_ENGINE_DB`（默认 `ontoplato_engine`）中启用并验证 `vector`。两个库名必须不同。请在初始化前选定 `POSTGRES_USER`（默认 `ontoplato`），并保留密码文件。
2. 用 `pnpm dev:win10 db status` 确认状态为 `running`。重复执行 `db up` 会复用当前实例。启动失败时查看 `data/win10/postgres.log`。数据库运行时，`pnpm dev:win10 check` 会报告数据库端口已占用。
3. 用 `pnpm dev:win10 db down` 停止实例并保留数据。更改端口前，先用原配置停库。脚本拒绝接管其他工作区的实例、未标记的数据目录和目录联接。

## Windows 平台全量测试

安装工作区依赖后，在仓库根目录运行 `pnpm test`。Windows 默认入口先构建一次技能脚本，执行 contracts 和面板编写参考校验，再以共享 worker 预算调度全部工作区测试目标，其中包括 Workbench 的两个测试脚本。各目标保留独立的包工作目录，并将日志写入终端输出的 `.build/windows-tests-*` 目录。构建或 contracts 校验失败时不会启动后续测试，任一测试失败都会使整个命令失败。

Windows 调度器保留文件隔离和现有时区测试的 fork 进程。路由测试等待动态导入、Vue DOM 更新，并在清理时等待消息消失。每次命令都会实际执行全部测试。

Windows 默认入口需要系统自带的 Windows PowerShell，并要求允许使用 `Add-Type`。启动测试前，PowerShell 将调度器加入本次运行专用的 Windows 作业对象（Job Object）。按 `Ctrl-C` 取消或测试入口进程意外退出时，系统会清理该作业中的调度器及其子进程。若无法建立作业，命令会在测试开始前报错退出。

如需固定每个包的 worker 数，运行 `node scripts/ci-node-tests.mjs all --workers=2`。也可以继续使用各包命令及 CI 阶段、分片参数。非 Windows 根目录命令沿用原有的包串行调度。平台全量测试与 `pnpm test:scripts`、Java 测试及模型或浏览器验收分别执行。默认本地测试不配置数据库测试 URL，原有依赖数据库的条件跳过仍按条件生效。

## 本地开发（Java 数据引擎）

实例图谱浏览按需查询数据源，启动时不扫描业务表也不在内存中构建实例图谱。概览会统计每个有权访问的对象类型的实例数，再按最大余数法按比例最多读取 1,000 条记录（并列按类名排序），在配额允许时为每个非空类至少保留 1 个节点；总数不超过 1,000 时全部返回。概览最多读取采样记录间的 2,000 条关系；搜索最多返回 50 条匹配，邻域展开每页返回 100 条关系。查询为只读，单语句超时 10 秒，共享 4 并发上限。刷新概览会重新计数并把统计结果缓存 60 秒；浏览期间不计算全量连接数和连通性统计。

本机需已安装 **JDK 21**。在仓库根目录执行 `node apps/data-engine/dev.mjs [额外 Maven 参数]` 会从聚合根在前台运行官方 Maven Wrapper（POSIX 为 `./mvnw`，Windows 为 `.\mvnw.cmd`），参数为 `-B -ntp -DskipTests -pl apps/data-engine -am spring-boot:run`，直接运行当前工作树源码而无需 `mvn install`。额外参数原样透传给 Maven（例如 `-o`）。

- JVM 在 Spring 启动前准备 `apps/data-engine/.dev`（`conf`、`skills`、`logs`、`python`；作为 JVM 工作目录且 `conf` 排在 classpath 首位），同步规则与容器一致：同名覆盖、新增补齐、多余保留，`application.yml` 仅在缺失时复制。
- 从仓根 `.env.example` 准备 `.env`；Node 与 Java 共用该文件，进程环境变量优先。缺失文件会在启动 Maven 前报错。
- 该入口只启动 JVM，PostgreSQL 需单独就绪；外部 MCP 服务在 agent 运行时中配置。
- 前台信号规则与全栈入口一致：Unix 下 `SIGINT`/`SIGTERM` 转发给 Maven Wrapper；Windows 下等待同一控制台中的子进程自行退出。

## 拉取代码后的运行版本同步

拉取、合并或切换代码后，需要确认本地运行的服务已加载当前代码，再验证页面访问；端口可连通或健康接口返回 200 不能证明运行版本一致。`pnpm dev:up` 会复用已经运行的 Java 服务，不会据此自动判断源码是否变化。

1. 更新前记录当前提交和未提交改动，更新后按变更文件判断受影响的服务，同时检查尚未提交的服务源码与资源。保留本地数据和无关改动。
2. Java 源码、Maven 配置、资源、生成的产品目录、权限定义或迁移发生变化时，重新编译并通过 `node apps/data-engine/dev.mjs` 启动受影响的 Java 服务，确认旧进程已停止，并等待启动迁移完成。运行进程的启动时间应晚于相关构建。
3. Node 服务需要确认监听器已经重启；依赖、环境或启动生成资源改变时显式同步并重启。依赖清单或锁文件改变时同步依赖。纯前端样式和组件通常通过 Vite 热更新，容器仅在其构建输入发生变化时重建。
4. 使用当前登录身份检查受影响的业务接口和页面。共享契约或权限变化时，至少核对个人工作台、智能体平台和本体管理器的页面加载及已认证读取请求。遇到意外的 401/403 应定位版本、迁移或请求问题，不通过放宽权限绕过。

只有运行版本、迁移和访问检查均通过，才算本地更新完成；有未解决的问题时应明确报告，不能仅以拉取或构建成功作为完成依据。

## 一键全栈开发入口

在仓库根目录下，`pnpm dev:up` / `pnpm dev:down` / `pnpm dev:status` / `pnpm dev:logs` 按 PostgreSQL → Java 就绪 → 独立运行时、网关与前台 Node 进程的顺序管理整套本地开发栈。Java 日志追加写入 `apps/data-engine/.dev/logs/dev-backend.log`。本机需预先具备 **Node.js 24+、pnpm 9+、JDK 21、Docker 与 Docker Compose v2**（编排脚本本身不依赖额外第三方运行工具）。

- `dev:up`：检查端口、`.env` 和 `dev/postgres.compose.yml` 后启动 Compose。仅 Node/Vite 进程在前台运行（显式设置 `PORT=3000`），`Ctrl-C` 只停这一组；本工作树的 PG/Java 已在运行时会复用，端口被其他进程占用时报错退出且不动其他进程。
- `dev:down`：按当前工作树的实际命令与入口识别并停止前端、Java 入口和残留的 Maven/RAGMain 进程，停止前会复核 PID 启动身份；最后执行不带 `-v` 的 `docker compose down`，保留数据卷。
- `dev:status` 报告当前工作树的进程归属与外部端口占用，`dev:logs` 跟踪 `dev-backend.log` 末尾。

工作树标识：Compose 项目名与数据卷名由产品根的 realpath 派生（`<basename>-dev-<hash8>`），服务和数据卷带有 `dev.stack.root` 和 `dev.stack.product` 标签；不同 worktree 即使目录基名相同也互相隔离。目录移动后可用 `docker volume ls --filter label=dev.stack.product=<name>` 查旧卷；旧卷不会自动迁移或删除，建库初始化脚本（`deploy/initdb.sh`）仅在空卷首次初始化时执行。

端口约定：Node（`3000`）与统一前端（`5173`）固定；PostgreSQL 使用 `POSTGRES_PORT`（默认 `5432`），Java 使用 `.env` 中的 `SERVER_PORT`（默认 `18087`）。`pnpm dev:up` 的浏览器入口为 `http://localhost:8080/`，本体管理器位于 `/#/ontology`。`PUBLIC_BASE_PATH` 会同时为页面与 API 加前缀。Docker 直接以固定版本的 Nginx 基础镜像挂载共用路由模板，本地开发无需构建产品镜像。
