import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { batchInvocation } from "./batch-invocation.mjs";

const versions = {
  node: [/^v(\d+)\./m, major => major >= 24, "Node.js 24+"],
  pnpm: [/^(\d+)\./m, major => major >= 9, "pnpm 9+"],
  java: [/^(?:openjdk|java) version "(\d+)\b/m, major => major === 21, "JDK 21"],
  javac: [/^javac (\d+)\b/m, major => major === 21, "JDK 21"],
  postgres: [/^postgres \(PostgreSQL\) (\d+)\b/m, major => major === 17, "PostgreSQL 17"],
  python: [/^Python 3\.10\./m, () => true, "Python 3.10"],
  bash: [/^GNU bash, version .*msys/m, () => true, "Git Bash (MSYS)"],
  codex: [/^codex-cli \d+\./m, () => true, "Codex CLI"],
  git: [/^git version \d+\./m, () => true, "Git"],
};

export function validateVersion(name, text) {
  const [pattern, valid, expected] = versions[name];
  const match = pattern.exec(text);
  if (!match || !valid(Number(match[1]))) throw new Error(`expected ${expected}, got ${text.split(/\r?\n/)[0]}`);
  return text.slice(match.index).split(/\r?\n/)[0];
}

function isFile(file) {
  return statSync(file, { throwIfNoEntry: false })?.isFile();
}

function requireFile(file) {
  if (!isFile(file)) throw new Error(`missing ${file}`);
  return file;
}

export function checkPgvector(bin) {
  const ext = join(bin, "..", "share", "extension");
  const control = readFileSync(requireFile(join(ext, "vector.control")), "utf8");
  const version = /^\s*default_version\s*=\s*'([\d.]+)'/m.exec(control)?.[1];
  if (!version) throw new Error("missing default_version in vector.control");
  requireFile(join(ext, `vector--${version}.sql`));
  requireFile(join(bin, "..", "lib", "vector.dll"));
  return version;
}

function run(file, args) {
  const invocation = /\.(cmd|bat)$/i.test(file) ? batchInvocation(file, args) : { command: file, args };
  const result = spawnSync(invocation.command, invocation.args, {
    windowsVerbatimArguments: invocation.verbatim, windowsHide: true, timeout: 10000,
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  const text = `${result.stdout}\n${result.stderr}`.trim();
  if (result.status !== 0) throw new Error(`${file} exited ${result.status}: ${text.split(/\r?\n/)[0]}`);
  return text;
}

function fromPath(...names) {
  const path = (process.env.PATH || "").split(delimiter).filter(Boolean);
  return path.flatMap(dir =>
    names.map(name => join(dir.replace(/^"|"$/g, ""), name))).find(isFile);
}

export function postgresTools(pgBin, { provision = true } = {}) {
  const postgres = pgBin ? undefined : fromPath("postgres.exe");
  const bin = pgBin || (postgres ? dirname(postgres) : join(process.env.ProgramFiles || "C:/Program Files", "PostgreSQL/17/bin"));
  const server = requireFile(join(bin, "postgres.exe"));
  const version = validateVersion("postgres", run(server, ["--version"]));
  const required = provision ? ["pg_ctl", "psql", "initdb", "createdb", "pg_isready"] : ["pg_ctl", "psql"];
  for (const name of required) requireFile(join(bin, `${name}.exe`));
  return { bin, version, vector: provision ? checkPgvector(bin) : undefined };
}

export function resolveWin10Tools({ root, tools }) {
  const programFiles = process.env.ProgramFiles || "C:/Program Files";
  const compiler = fromPath("javac.exe");
  const git = fromPath("git.exe");
  const venv = join(root, "data/gateway-venv/Scripts/python.exe");
  const candidates = [join(programFiles, "Git/bin/bash.exe")];
  if (git) candidates.unshift(join(dirname(git), "../bin/bash.exe"));
  return {
    ...tools, node: tools.node || process.execPath,
    javaHome: tools.javaHome || (compiler ? dirname(dirname(compiler)) : join(programFiles, "Java/jdk-21")),
    bash: tools.bash || candidates.find(isFile) || fromPath("bash.exe") || "bash.exe",
    python: tools.python || (isFile(venv) ? venv : fromPath("python.exe") || "python.exe"),
    codex: tools.codex || fromPath("codex.exe", "codex.cmd", "codex.bat"),
  };
}

export function checkWin10Tools(config) {
  const { root } = config;
  const tools = resolveWin10Tools(config);
  const found = [], errors = [];
  function check(label, repair, probe) {
    try {
      found.push(`${label}: ${probe()}`);
    } catch (error) {
      errors.push(`${label}: ${error.message}. ${repair}`);
    }
  }
  function version(name, file, args = ["--version"]) {
    requireFile(file);
    const output = run(file, args);
    return `${validateVersion(name, output)} (${file})`;
  }
  check("Node.js", "Set NODE_EXE to node.exe", () => version("node", tools.node || process.execPath));
  check("pnpm", "Set PNPM_EXE to pnpm.cmd or pnpm.exe", () =>
    version("pnpm", tools.pnpm || fromPath("pnpm.cmd") || fromPath("pnpm.exe") || "pnpm.cmd"));
  check("Git", "Add Git for Windows to PATH", () => version("git", fromPath("git.exe") || "git.exe"));
  check("Git Bash", "Set GIT_BASH to Git for Windows bin/bash.exe", () => version("bash", tools.bash));
  check("JDK 21", "Set WIN10_JAVA_HOME to the JDK directory", () => {
    const bin = join(tools.javaHome, "bin");
    version("java", join(bin, "java.exe"), ["-version"]);
    return version("javac", join(bin, "javac.exe"), ["-version"]);
  });
  check("PostgreSQL 17 + pgvector", "Set PG_BIN to the PostgreSQL 17 bin directory and install pgvector", () => {
    const { bin, version, vector } = postgresTools(tools.pgBin);
    return `${version} (${bin}), pgvector ${vector}`;
  });
  check("Python gateway", "Set AGENT_RUNTIME_PYTHON to Python 3.10 with litellm, uvicorn, starlette and httpx", () => {
    const python = tools.python;
    const info = version("python", python);
    run(python, ["-B", "-c", [
      "from importlib.util import find_spec",
      "missing = [m for m in ('litellm', 'uvicorn', 'starlette', 'httpx') if not find_spec(m)]",
      "if missing: raise SystemExit('missing ' + ', '.join(missing))",
    ].join("\n")]);
    return info;
  });
  check("Codex", "Set CODEX_EXE to codex.exe or codex.cmd", () => {
    const file = tools.codex;
    if (!file) throw new Error("Codex CLI not found on PATH");
    const info = version("codex", file);
    const help = run(file, ["app-server", "--help"]);
    for (const flag of ["--stdio", "--strict-config"]) {
      if (!help.split(/\s+/).includes(flag)) throw new Error(`${info} lacks app-server ${flag}; use Codex 0.171.0`);
    }
    return info;
  });
  check("Maven wrapper", "Restore the repository Maven wrapper", () => {
    requireFile(join(root, ".mvn/wrapper/maven-wrapper.properties"));
    return requireFile(join(root, "mvnw.cmd"));
  });
  check("Workspace", "Run pnpm install --frozen-lockfile", () => {
    for (const module of ["workbench/node_modules/vite/bin/vite.js", "workbench/node_modules/tsx/dist/cli.mjs", "agent-runtime/node_modules/tsx/dist/cli.mjs"]) {
      requireFile(join(root, "apps", module));
    }
    return "Vite and tsx";
  });
  check("PI", "Run pnpm install --frozen-lockfile", () => {
    const dir = join(root, "packages/agent-runtime/src/adapters/pi/node_modules/@earendil-works/pi-coding-agent");
    const pkg = JSON.parse(readFileSync(requireFile(join(dir, "package.json")), "utf8"));
    const entry = requireFile(join(dir, pkg.main));
    // The PI adapter imports the bundled SDK next to the package entry point.
    requireFile(join(dirname(entry), "bundle/index.js"));
    return `${pkg.name} ${pkg.version}`;
  });
  return { found, errors };
}
