import { execFileSync, spawn } from "node:child_process";
import { readFile, mkdir, readdir, readlink, symlink, unlink, writeFile } from "node:fs/promises";
import { writeSync } from "node:fs";
import { join } from "node:path";

const { ONTOMATO_CODEX_BOOT: boot, CODEX_GATEWAY_TOKEN, ...environment } = process.env;
const settings = JSON.parse(boot);
const { directories, model, engineTools, toolSurface, resume } = settings;
const nativeWindows = process.platform === "win32" && environment.ONTOMATO_WIN10_DEV === "1";
const binary = nativeWindows ? environment.CODEX_EXE : settings.binary;
// The Linux launcher is shipped on its own. Only a native checkout needs cmd.exe for npm shims.
const invoke = nativeWindows && /\.(cmd|bat)$/i.test(binary)
  ? (await import("../../../../../scripts/batch-invocation.mjs")).batchInvocation
  : (command, args) => ({ command, args });
const codexHome = directories.state;
const home = join(codexHome, "home");
const codexEnvironment = { ...environment, CODEX_HOME: codexHome, HOME: home, CODEX_GATEWAY_TOKEN };
const mounted = join(home, ".agents", "skills");
const surfaceFile = join(codexHome, "tool-surface");
const nativeTools = engineTools;
if (resume) {
  let storedSurface;
  try {
    storedSurface = await readFile(surfaceFile, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    writeSync(1, JSON.stringify({ jsonrpc: "2.0", method: "ontomato/native_session_missing" }) + "\n");
    process.exit(0);
  }
  if (storedSurface !== toolSurface) {
    writeSync(1, JSON.stringify({
      jsonrpc: "2.0", method: "ontomato/native_session_rebuild", params: { reason: "tools-changed" },
    }) + "\n");
    process.exit(0);
  }
} else {
  await writeFile(surfaceFile, toolSurface);
}
await mkdir(mounted, { recursive: true });
const desired = new Map(directories.skills.map(skill => [skill.name, skill.directory]));
for (const name of await readdir(mounted)) {
  const entry = join(mounted, name);
  if (await readlink(entry) === desired.get(name)) desired.delete(name);
  else await unlink(entry);
}
for (const [name, directory] of desired) await symlink(directory, join(mounted, name), nativeWindows ? "junction" : "dir");
const configPath = join(codexHome, "config.toml");
const catalog = join(codexHome, "models.json");
const template = JSON.parse(await readFile(new URL("./model-template.json", import.meta.url), "utf8"));
const list = invoke(binary, ["debug", "models", "--bundled"]);
const { models: bundledModels } = JSON.parse(execFileSync(list.command, list.args, {
  cwd: codexHome, env: codexEnvironment, encoding: "utf8", windowsHide: true, windowsVerbatimArguments: list.verbatim,
}));
// Gateway aliases use Codex's bundled default when they do not name a bundled model.
const nativeModel = bundledModels.find(entry => entry.slug === model.model) ?? bundledModels[0];
await writeFile(catalog, JSON.stringify({ models: [{
  ...template,
  slug: model.model,
  display_name: model.model,
  base_instructions: nativeModel.base_instructions,
  context_window: model.contextWindow,
  max_context_window: model.contextWindow,
  shell_type: nativeTools ? "shell_command" : "disabled",
  apply_patch_tool_type: nativeTools ? "freeform" : null,
}] }));
const string = JSON.stringify;
const fixed = await readFile(new URL("./config.toml", import.meta.url), "utf8");
await writeFile(configPath,
  `model = ${string(model.model)}\nmodel_catalog_json = ${string(catalog)}\n` + fixed + `
[model_providers.ontomato]
name = "Ontomato"
${nativeWindows && nativeTools ? 'http_headers = { "X-Ontoplato-Codex-Shell" = "bash" }\n' : ""}base_url = ${string(model.baseUrl)}
wire_api = "responses"
env_key = "CODEX_GATEWAY_TOKEN"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0

[mcp_servers]
`);
if (nativeWindows) await writeFile(configPath, (await readFile(configPath, "utf8"))
  .replace('"BASH_ENV"]', '"BASH_ENV", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "PYTHONUTF8"]'));
process.chdir(codexHome);
const args = [binary, "app-server", "--stdio", "--strict-config", "-c", `features.shell_tool=${nativeTools}`];
if (nativeWindows) {
  const server = invoke(binary, args.slice(1));
  const child = spawn(server.command, server.args, {
    env: codexEnvironment, stdio: "inherit", windowsHide: true, windowsVerbatimArguments: server.verbatim,
  });
  child.once("error", error => { console.error(error); process.exitCode = 1; });
  child.once("exit", code => { process.exitCode = code ?? 1; });
} else process.execve(binary, args, codexEnvironment);
