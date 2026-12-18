import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { codeLimitsSchema } from "@ontomato/contracts/agent-runtime-code";
import { ENGINE_PLUGIN_SANDBOX_DIR } from "@ontomato/contracts/execution-engine-plugins";
import { createWindowsSessionFactory } from "../windows-session";
import { workspaceDirectory } from "../workspaces";

function sessionRequest(root: string) {
  return {
    scope: { hostId: "fixture", domainId: "fixture" }, sessionId: "fixture", workspaceId: null,
    sessionDirectory: root, skills: [], limits: codeLimitsSchema.parse({}),
    gatewayUrl: "http://127.0.0.1:12345/v1", callback: { host: "127.0.0.1", port: 12346 },
  };
}

const windows = it.skipIf(process.platform !== "win32");

windows("exposes the session egress endpoint and CA and closes the listener on stop", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native-egress-"));
  const server = createServer((_req, res) => res.end("session proxy"));
  const caBundlePath = path.join(root, "ca.pem");
  const sandbox = await createWindowsSessionFactory()({
    ...sessionRequest(root),
    egress: {
      caBundlePath,
      async bindUnixSocket() { throw new Error("Expected a loopback listener"); },
      async bindLoopback() {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing TCP address");
        return {
          url: `http://127.0.0.1:${address.port}`,
          close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        };
      },
    },
  });
  try {
    expect(sandbox.caBundlePath).toBe(caBundlePath);
    expect(await (await fetch(sandbox.egressProxyUrl!)).text()).toBe("session proxy");
    await Promise.all([sandbox.stop(), sandbox.stop()]);
    expect(server.listening).toBe(false);
  } finally {
    if (server.listening) server.close();
    await rm(root, { recursive: true, force: true });
  }
});

windows("rejects engine paths outside the selected payload before launching", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native-payload-"));
  const hostDir = path.join(root, "payload");
  await mkdir(hostDir);
  const sandbox = await createWindowsSessionFactory()({
    ...sessionRequest(root), engineMount: { hostDir, sandboxDir: ENGINE_PLUGIN_SANDBOX_DIR },
  });
  try {
    expect(() => sandbox.spawn(`${ENGINE_PLUGIN_SANDBOX_DIR}/../other.exe`, [], {})).toThrow(/outside the engine payload/);
    expect(() => sandbox.spawn("/usr/local/bin/node", [`${ENGINE_PLUGIN_SANDBOX_DIR}/..\\other.js`], {})).toThrow(/outside the engine payload/);
  } finally { await sandbox.stop(); await rm(root, { recursive: true, force: true }); }
});

windows("runs native scripts in a Unicode workspace and preserves state across reopen", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native 空格-"));
  const request = sessionRequest(root);
  const factory = createWindowsSessionFactory();
  const sandbox = await factory(request);
  try {
    await writeFile(path.join(sandbox.hostWorkspace, "fixture.sh"), 'printf "hello\\n" | tr a-z A-Z > outputs/bash.txt\nnode -e \'require("fs").writeFileSync("outputs/node.txt","你好")\'\npython3 -c \'from pathlib import Path; Path("outputs/python.txt").write_text("你好", encoding="utf-8")\'\n');
    const child = sandbox.spawn(process.env.GIT_BASH || "C:/Program Files/Git/bin/bash.exe", ["fixture.sh"], {});
    let stderr = "";
    child.stderr.on("data", bytes => { stderr += bytes.toString(); });
    child.stdout.resume();
    expect(await child.exited, stderr).toBe(0);
    expect(await readFile(path.join(sandbox.hostWorkspace, "outputs/bash.txt"), "utf8")).toBe("HELLO\n");
    for (const name of ["node", "python"]) expect(await readFile(path.join(sandbox.hostWorkspace, `outputs/${name}.txt`), "utf8")).toBe("你好");
    await writeFile(path.join(sandbox.hostState, "persisted"), "saved");
  } finally { await sandbox.stop(); }
  const reopened = await factory(request);
  try {
    expect(await readFile(path.join(reopened.hostState, "persisted"), "utf8")).toBe("saved");
    const child = reopened.spawn(process.execPath, ["-e", 'process.stdout.write("ready");setInterval(()=>{},1000)'], {});
    await once(child.stdout, "data");
    await reopened.stop();
    expect(await child.exited).not.toBe(0);
  } finally { await reopened.stop(); await rm(root, { recursive: true, force: true }); }
});

windows("reopens a project junction and writes into the original project tree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native project-"));
  const scope = { hostId: "fixture", domainId: "fixture" };
  const tree = path.join(workspaceDirectory(root, scope, "project"), "tree");
  await mkdir(tree, { recursive: true });
  const factory = createWindowsSessionFactory(root);
  const request = { scope, sessionId: "fixture", workspaceId: "project", sessionDirectory: path.join(root, "session"),
    skills: [], limits: codeLimitsSchema.parse({}), gatewayUrl: "http://127.0.0.1:12345/v1", callback: { host: "127.0.0.1", port: 12346 } };
  try {
    for (let i = 0; i < 2; i++) {
      const sandbox = await factory(request);
      await writeFile(path.join(sandbox.hostWorkspace, "work", "project.txt"), String(i));
      await sandbox.stop();
    }
    expect(await readFile(path.join(tree, "project.txt"), "utf8")).toBe("1");
  } finally { await rm(root, { recursive: true, force: true }); }
});

windows("reports a launcher failure once and allows repeatable cleanup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native-missing-"));
  vi.stubEnv("AGENT_RUNTIME_PYTHON", path.join(root, "missing.exe"));
  try {
    const sandbox = await createWindowsSessionFactory()(sessionRequest(root));
    const child = sandbox.spawn(process.execPath, ["-v"], {});
    await expect(child.exited).rejects.toMatchObject({ code: "ENOENT" });
    await Promise.all([sandbox.stop(), sandbox.stop()]);
    expect(child.channel.writable).toBe(false);
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});

const descendant = `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},15000)']);
  console.log(child.pid); setTimeout(()=>{},15000);`;

windows("stops an engine and its subprocess when the private pipe closes unexpectedly", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "native-pipe-"));
  const sandbox = await createWindowsSessionFactory()(sessionRequest(root));
  try {
    const child = sandbox.spawn(process.execPath, ["-e", `
      const socket = require('node:net').connect(process.env.ONTOMATO_ENGINE_PIPE);
      socket.once('connect', () => { ${descendant} socket.end(); });`], {});
    child.channel.resume();
    const pid = Number((await once(child.stdout, "data"))[0]);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3000 });
    expect(await child.exited).not.toBe(0);
  } finally { await sandbox.stop(); await rm(root, { recursive: true, force: true }); }
}, 12000);

windows("closes the engine job if its runtime exits without a shutdown signal", async () => {
  const launcher = fileURLToPath(new URL("../windows-engine.py", import.meta.url));
  const parent = spawn(process.execPath, ["-e", `
    const child = require('node:child_process').spawn(process.env.AGENT_RUNTIME_PYTHON || 'python',
      [process.argv[1], process.execPath, '-e', process.argv[2]], {
        env: { ...process.env, ONTOMATO_ENGINE_PARENT: String(process.pid) }, windowsHide: true });
    child.stdout.once('data', bytes => process.stdout.write(bytes, () => process.exit(0)));
  `, launcher, descendant], { windowsHide: true });
  try {
    const exited = once(parent, "exit");
    const pid = Number((await once(parent.stdout, "data"))[0]);
    expect(pid).toBeGreaterThan(0);
    expect((await exited)[0]).toBe(0);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3000 });
  } finally { parent.kill(); }
}, 12000);
