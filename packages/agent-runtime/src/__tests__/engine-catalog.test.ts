import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { access, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import * as nodeModule from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runtimeEngineCatalogSchema } from "@ontomato/contracts/agent-runtime";
import { codexPlugin, createCodexPlugin } from "../adapters/codex";
import type { HarnessPlugin } from "../adapters/contract";
import { discoverInstalledHarnesses, loadCompiledHarnesses } from "../adapters/installed";
import { piPlugin } from "../adapters/pi";
import { defaultEngineId, HarnessRegistry } from "../adapters/registry";
import { toolDisplay } from "../engine-turn";
import { createRuntimeHttp } from "../http";
import { runtimeLogging } from "../logging";
import { AgentRuntime } from "../runtime";

vi.mock("node:module", async importOriginal => {
  const original = await importOriginal<typeof import("node:module")>();
  return { ...original, findPackageJSON: vi.fn(original.findPackageJSON) };
});

function stubPlugin(
  id: string,
  displayName: string,
  installed: boolean,
  extras: Pick<Partial<HarnessPlugin>, "importsHistory" | "nativeTools" | "describeTool"> = {},
): HarnessPlugin {
  return {
    id,
    displayName,
    installed: async () => installed,
    importsHistory: extras.importsHistory ?? true,
    nativeTools: extras.nativeTools ?? [],
    describeTool: extras.describeTool ?? (() => ({ kind: "other" })),
    async open() {
      throw new Error("Stub plugin cannot open a session");
    },
  };
}

describe("runtime engine catalog", () => {
  const servers: Server[] = [];
  const directories: string[] = [];
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    Object.defineProperty(process, "platform", platform);
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
  });

  async function nativeInstallation() {
    const directory = await mkdtemp(join(tmpdir(), "native-engine-probe-"));
    directories.push(directory);
    const packageDirectory = join(directory, "node_modules", "@earendil-works", "pi-coding-agent");
    await mkdir(join(packageDirectory, "dist", "bundle"), { recursive: true });
    await writeFile(join(packageDirectory, "package.json"), JSON.stringify({
      type: "module", exports: { ".": { import: "./dist/index.js" } },
    }));
    await writeFile(join(packageDirectory, "dist", "index.js"), "export {};\n");
    // Redirect only package resolution so the installed checks still probe real files.
    const findPackageJSON = nodeModule.findPackageJSON;
    vi.spyOn(nodeModule, "findPackageJSON").mockImplementation((specifier, anchor) => {
      expect(specifier).toBe("@earendil-works/pi-coding-agent");
      expect(anchor).toBe(new URL("../adapters/pi/index.ts", import.meta.url).href);
      return findPackageJSON(specifier, pathToFileURL(join(directory, "adapter.mjs")));
    });
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.stubEnv("ONTOPLATO_WIN10_DEV", "1");
    return { directory, sdk: join(packageDirectory, "dist", "bundle", "index.js") };
  }

  it("requires the resolved PI SDK bundle on disk in native Windows development", async () => {
    const { sdk } = await nativeInstallation();
    expect(await piPlugin.installed()).toBe(false);
    await writeFile(sdk, "throw new Error('Installation probing must not load the PI SDK');\n");
    expect(await piPlugin.installed()).toBe(true);
    await rm(sdk);
    expect(await piPlugin.installed()).toBe(false);
  });

  it("discovers native Windows engines from the PI SDK bundle and configured Codex file", async () => {
    const { directory, sdk } = await nativeInstallation();
    await writeFile(sdk, "export {};\n");
    const executable = join(directory, "Codex CLI.cmd");
    await writeFile(executable, "@echo off\r\n");
    vi.stubEnv("CODEX_EXE", executable);

    const registry = await discoverInstalledHarnesses();
    expect(registry.get("pi").id).toBe("pi");
    expect(registry.get("codex").id).toBe("codex");
  });

  it("requires a configured Codex file for the native default without overriding explicit plugins", async () => {
    const { directory } = await nativeInstallation();
    const present = join(directory, "codex.exe");
    const missing = join(directory, "missing.exe");
    await writeFile(present, "fixture\n");
    vi.stubEnv("CODEX_EXE", present);
    expect(await codexPlugin.installed()).toBe(true);
    expect(await createCodexPlugin(missing, join(directory, "launch.mjs")).installed()).toBe(false);
    vi.stubEnv("CODEX_EXE", missing);
    expect(await codexPlugin.installed()).toBe(false);
    expect(await createCodexPlugin(present).installed()).toBe(true);
    delete process.env.CODEX_EXE;
    expect(await codexPlugin.installed()).toBe(false);
  });

  it.each([
    { platform: "win32", enabled: undefined },
    { platform: "win32", enabled: "0" },
    { platform: "linux", enabled: "1" },
  ])("keeps container probes on $platform with native development set to $enabled", async ({ platform, enabled }) => {
    const { directory, sdk } = await nativeInstallation();
    await writeFile(sdk, "export {};\n");
    const executable = join(directory, "codex.exe");
    await writeFile(executable, "fixture\n");
    vi.stubEnv("CODEX_EXE", executable);
    if (enabled === undefined) delete process.env.ONTOPLATO_WIN10_DEV;
    else vi.stubEnv("ONTOPLATO_WIN10_DEV", enabled);
    Object.defineProperty(process, "platform", { value: platform });

    const containerPi = await access("/usr/local/lib/ontomato-pi/import.mjs").then(() => true, () => false);
    const containerCodex = await access("/usr/local/lib/ontomato-codex/bin/codex").then(() => true, () => false);
    expect(await piPlugin.installed()).toBe(containerPi);
    expect(await codexPlugin.installed()).toBe(containerCodex);
  });

  it("discovers every compiled adapter directory with the default engine first", async () => {
    const adaptersDir = new URL("../adapters/", import.meta.url);
    const expectedIds = (await readdir(adaptersDir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && existsSync(new URL(`${entry.name}/index.ts`, adaptersDir)))
      .map((entry) => entry.name)
      .sort((a, b) => (a === defaultEngineId ? -1 : b === defaultEngineId ? 1 : a.localeCompare(b)));

    const compiled = await loadCompiledHarnesses();
    expect(compiled.map((plugin) => plugin.id)).toEqual(expectedIds);
    for (const plugin of compiled) {
      expect(plugin.displayName.length).toBeGreaterThan(0);
    }
  });

  it("probes adapters at startup and registers only installed engines while keeping all compiled adapters describable", async () => {
    const registry = await discoverInstalledHarnesses([
      stubPlugin("pi", "PI", true, {
        nativeTools: ["bash"],
        describeTool: (name, args) =>
          name === "bash" && typeof args.command === "string"
            ? { kind: "command", command: args.command }
            : { kind: "other" },
      }),
      stubPlugin("codex", "Codex", false, {
        nativeTools: ["exec_command"],
        describeTool: (name, args) =>
          name === "exec_command" && typeof args.command === "string"
            ? { kind: "command", command: args.command }
            : { kind: "other" },
      }),
      stubPlugin("custom", "Custom Engine", true),
    ]);
    expect(registry.ids()).toEqual(["pi", "custom"]);
    expect(registry.catalog()).toEqual({
      defaultEngine: defaultEngineId,
      engines: [
        { id: "pi", displayName: "PI" },
        { id: "custom", displayName: "Custom Engine" },
      ],
    });
    expect(() => registry.get("codex")).toThrowError(/Execution engine codex is not installed/);
    expect(toolDisplay(registry.describe("codex"), "exec_command", { command: "ls" })).toEqual({
      kind: "command",
      command: "ls",
    });
    expect(() => registry.describe("missing")).toThrowError(/Execution engine missing is not compiled/);
  });

  it("fails startup discovery clearly when the default engine is not installed", async () => {
    await expect(
      discoverInstalledHarnesses([
        stubPlugin(defaultEngineId, "Default", false),
        stubPlugin("codex", "Codex", true),
      ]),
    ).rejects.toThrowError(
      new RegExp(`Default execution engine "${defaultEngineId}" is not installed in this deployment \\(installed: codex\\)`),
    );
  });

  it("backfills stored tool displays during startup using all compiled adapters even when an engine is not installed", async () => {
    const installedPi: HarnessPlugin = { ...piPlugin, installed: async () => true };
    const missingCodex: HarnessPlugin = { ...createCodexPlugin("/nonexistent/codex"), installed: async () => false };
    const registry = await discoverInstalledHarnesses([installedPi, missingCodex]);
    expect(registry.ids()).toEqual(["pi"]);

    vi.spyOn(runtimeLogging, "initialize").mockImplementation(() => {});
    const stopAfterBackfill = new Error("stop-after-backfill");
    let described: Record<string, unknown> | undefined;
    const runtime = {
      options: { root: "/unused", engineRegistry: registry },
      sessionEngines: { plugin: (id: string) => registry.get(id) },
      store: {
        initialize: async () => {},
        backfillToolDisplay: async (
          describe: (engine: string, name: string, args: Record<string, unknown>) => unknown,
        ) => {
          described = {
            pi: describe("pi", "bash", { command: "pwd" }),
            codexCommand: describe("codex", "exec_command", { command: "ls" }),
            codexPatch: describe("codex", "apply_patch", {
              changes: [{ path: "a.md", diff: "", kind: { type: "update" } }],
            }),
            removedExternal: describe("removed-external", "custom_tool", { any: "arg" }),
          };
          throw stopAfterBackfill;
        },
      },
    };

    await expect(AgentRuntime.prototype.initialize.call(runtime)).rejects.toBe(stopAfterBackfill);
    expect(described).toEqual({
      pi: { kind: "command", command: "pwd" },
      codexCommand: { kind: "command", command: "ls" },
      codexPatch: { kind: "file_change", paths: ["a.md"] },
      removedExternal: { kind: "other" },
    });
  });

  it("probes whether a plugin's configured program exists on disk and rethrows non-ENOENT access errors", async () => {
    const dir = await mkdtemp(join(tmpdir(), "engine-probe-"));
    try {
      const present = join(dir, "codex");
      await writeFile(present, "#!/bin/sh\n");
      expect(await createCodexPlugin(present).installed()).toBe(true);
      expect(await createCodexPlugin(join(dir, "missing")).installed()).toBe(false);
      const nested = createCodexPlugin(join(present, "nested")).installed();
      if (process.platform === "win32") expect(await nested).toBe(false);
      else await expect(nested).rejects.toMatchObject({ code: "ENOTDIR" });
      await expect(createCodexPlugin("\0").installed()).rejects.toMatchObject({
        code: "ERR_INVALID_ARG_VALUE",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("serves the registered engine catalog over GET /v1/engines with host auth", async () => {
    const registry = new HarnessRegistry([
      stubPlugin("pi", "PI", true),
      stubPlugin("codex", "Codex", true),
    ]);
    const app = createRuntimeHttp({
      options: {
        hosts: [{ id: "workbench", token: "secret-token", providers: [] }],
        engineRegistry: registry,
      },
    } as unknown as AgentRuntime);
    const server = createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const unauthenticated = await fetch(`${base}/v1/engines`);
    expect(unauthenticated.status).toBe(401);

    const response = await fetch(`${base}/v1/engines`, {
      headers: {
        authorization: "Bearer secret-token",
        "x-correlation-id": "engine-catalog-test",
      },
    });
    expect(response.status).toBe(200);
    expect(runtimeEngineCatalogSchema.parse(await response.json())).toEqual({
      defaultEngine: "pi",
      engines: [
        { id: "pi", displayName: "PI" },
        { id: "codex", displayName: "Codex" },
      ],
    });
  });

  it("loads only the default export of each adapter directory and rejects missing default exports", async () => {
    const dir = await mkdtemp(join(await realpath(tmpdir()), "engine-default-export-"));
    try {
      const validDir = join(dir, "alpha");
      await mkdir(validDir, { recursive: true });
      await writeFile(
        join(validDir, "index.ts"),
        `const base = { installed: async () => true, importsHistory: true, nativeTools: [], describeTool: () => ({ kind: "other" }), open: async () => { throw new Error("unused"); } };
export const namedStub = { id: "named", displayName: "Named", ...base };
export default { id: "alpha", displayName: "Alpha", ...base };
`,
      );
      const loaded = await loadCompiledHarnesses(pathToFileURL(`${dir}/`));
      expect(loaded.map((plugin) => ({ id: plugin.id, displayName: plugin.displayName }))).toEqual([
        { id: "alpha", displayName: "Alpha" },
      ]);

      const invalidDir = join(dir, "broken");
      await mkdir(invalidDir, { recursive: true });
      await writeFile(
        join(invalidDir, "index.ts"),
        `export const onlyNamed = { id: "broken", displayName: "Broken", installed: async () => true, importsHistory: true, nativeTools: [], describeTool: () => ({ kind: "other" }), open: async () => { throw new Error("unused"); } };\n`,
      );
      await expect(loadCompiledHarnesses(pathToFileURL(`${dir}/`))).rejects.toThrowError(
        /Adapter broken must default-export a HarnessPlugin/,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
