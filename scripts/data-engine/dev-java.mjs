import { ensureRuntimeCredentials } from "../runtime-credentials.mjs";
// Host Java dev entry for one product's apps/data-engine: stage the resources the app image would
// carry, then run the reactor's spring-boot:run in the foreground. The JVM synchronizes
// product defaults into .dev before Spring starts. PostgreSQL and readiness belong to the full-stack entry.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, relative } from "node:path";
import { parseEnv } from "node:util";
import { holdForeground } from "../dev-command.mjs";
import { dockerHostUrl } from "../dev-runtime.mjs";
import { stageResources } from "./build-images.mjs";
import { batchInvocation as mavenInvocation } from "../batch-invocation.mjs";

export { mavenInvocation };

// The official Maven wrapper pair shipped by the reactor root.
export function mavenWrapper(root, platform = process.platform) {
  return join(root, platform === "win32" ? "mvnw.cmd" : "mvnw");
}

export const readDotEnv = parseEnv;

// Process values override the shared root .env. Windows variable names are
// case-insensitive, so an inherited Path and a file PATH are the same variable and only the process
// value survives; POSIX names stay case-sensitive and are merged as before.
export function mergeEnvironment(inherited, vars, platform = process.platform) {
  if (platform !== "win32") return { ...vars, ...inherited };
  const env = {};
  const spellings = new Map();
  for (const [name, value] of [
    ...Object.entries(vars),
    ...Object.entries(inherited),
  ]) {
    const upper = name.toUpperCase();
    if (spellings.has(upper)) delete env[spellings.get(upper)];
    spellings.set(upper, name);
    env[name] = value;
  }
  return env;
}

// Validate local configuration, stage product defaults, then launch Maven.
export function startDevJava(
  { app, appDir, wrapper, profiles },
  userArgs,
  inherited = process.env,
) {
  const lang = inherited.PROMPT_LANG ?? app.promptLang;
  if (!app.supportedPromptLangs.includes(lang))
    throw new Error(
      `PROMPT_LANG must be one of ${app.supportedPromptLangs.join(", ")}`,
    );
  const native = process.platform === "win32" && inherited.ONTOPLATO_WIN10_DEV === "1";
  const data = native ? join(app.repoRoot, "data/win10") : app.repoRoot;
  const devRoot = native ? join(data, "java") : join(appDir, ".dev");
  const envFile = join(app.repoRoot, ".env");
  if (!native && !existsSync(envFile))
    throw new Error(
      `Missing ${envFile}: copy the product root .env.example first`,
    );
  const vars = native ? {} : readDotEnv(readFileSync(envFile, "utf8"));

  // The staging directory is rebuilt every time; .dev is only synced into, never cleared.
  const staging = native ? join(data, "java-defaults") : join(app.repoRoot, ".build", "dev", "data-engine");
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  stageResources(app, staging, lang);
  mkdirSync(devRoot, { recursive: true });

  const env = ensureRuntimeCredentials(
    data,
    mergeEnvironment(inherited, vars),
  );
  env.AGENT_RUNTIME_URL ||= "http://127.0.0.1:3001";
  env.ONTOMATO_QUERY_CALLBACK_URL ||=
    dockerHostUrl(env.DATA_QUERY_BASE_URL || "http://127.0.0.1:18087");
  env.ONTOMATO_CONF_DEFAULTS = join(staging, "payload/conf-defaults");
  // Certain VPNs (such as aTrustAgent) set up system SOCKS/HTTP proxies; when the JVM reads them, it hijacks local localhost connections,
  // leading to failure connecting to local PostgreSQL. Explicitly disable the JVM proxy here (placed last to ensure it overrides system-detected proxies).
  const disableProxy = "-DsocksProxyHost= -Dhttp.proxyHost= -Dhttps.proxyHost=";
  env.JAVA_TOOL_OPTIONS = env.JAVA_TOOL_OPTIONS
    ? `${env.JAVA_TOOL_OPTIONS} ${disableProxy}`
    : disableProxy;
  const args = [
    "-B",
    "-ntp",
    "-DskipTests",
    "-pl",
    relative(app.repoRoot, appDir),
    "-am",
    ...profiles.map((profile) => `-P${profile}`),
    "spring-boot:run",
    ...(native ? [`-Dontoplato.dev.root=${devRoot}`] : []),
    `-Dspring-boot.run.additional-classpath-elements=${join(devRoot, "conf")}`,
    ...userArgs,
  ];
  const invocation = mavenInvocation(wrapper, args);
  return spawn(invocation.command, invocation.args, {
    cwd: app.repoRoot,
    env,
    stdio: "inherit",
    windowsVerbatimArguments: invocation.verbatim,
  });
}

// Foreground CLI: extra Maven arguments and the wrapper's exit result pass through unchanged.
// Foreground signal handling shares the platform rule with the other development commands.
export function runDevJava(options) {
  let child;
  try {
    child = startDevJava(options, process.argv.slice(2));
  } catch (error) {
    console.error(`[dev-java] ${error.message}`);
    process.exitCode = 1;
    return;
  }
  const release = holdForeground(child);
  child.once("error", (error) => {
    console.error(`[dev-java] ${error.message}`);
    process.exitCode = 1;
  });
  child.once("close", (code, signal) => {
    release();
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
  });
}
