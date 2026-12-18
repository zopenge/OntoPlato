import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, realpath, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { Duplex, PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { HarnessProcess } from "./adapters/contract";
import type { SessionEngineSandboxFactory } from "./session-engines";
import { workspaceDirectory } from "./workspaces";

const launcher = fileURLToPath(new URL("./windows-engine.py", import.meta.url));
const pi = fileURLToPath(new URL("./adapters/pi/import.mjs", import.meta.url));
const codex = fileURLToPath(new URL("./adapters/codex/launch.mjs", import.meta.url));
const portablePath = (value: string) => value.replaceAll("\\", "/");
const bashPath = (value: string) => portablePath(value).replace(/^([a-z]):/i, (_, drive: string) => "/" + drive.toLowerCase());
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/** Explicit Windows development entrypoint. Runs with the developer's local permissions. */
export function createWindowsSessionFactory(root?: string): SessionEngineSandboxFactory {
  return async request => {
    if (process.platform !== "win32") throw new Error("Native Windows sessions require Windows");
    const workspace = path.join(request.sessionDirectory, "workspace");
    const state = path.join(request.sessionDirectory, "native");
    const bin = path.join(request.sessionDirectory, "bin");
    for (const directory of [state, bin, ...["home", "outputs", "tmp"].map(name => path.join(workspace, name))])
      await mkdir(directory, { recursive: true });
    const work = path.join(workspace, "work");
    if (request.workspaceId) {
      if (!root) throw new Error("A runtime root is required for project sessions");
      const tree = path.join(workspaceDirectory(root, request.scope, request.workspaceId), "tree");
      const existing = await lstat(work).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return null; });
      if (!existing) await symlink(tree, work, "junction");
      else if (!existing.isSymbolicLink() || (await realpath(work)).toLowerCase() !== (await realpath(tree)).toLowerCase())
        throw new Error("Native project link points to an unexpected workspace");
    } else await mkdir(work, { recursive: true });
    const python = process.env.AGENT_RUNTIME_PYTHON || "python";
    await writeFile(path.join(bin, "python3"), `#!/bin/bash\nexec ${quote(bashPath(python))} "$@"\n`);
    const gatewayBaseUrl = new URL("/v1", request.gatewayUrl).href;
    const { engineMount } = request;
    function nativePath(value: string) {
      if (value === "/usr/local/lib/ontomato-pi/import.mjs") return pi;
      if (value === "/usr/local/lib/ontomato-codex/launch.mjs") return codex;
      if (!engineMount) return value;
      const { sandboxDir, hostDir } = engineMount;
      const file = portablePath(value);
      if (file === sandboxDir) return hostDir;
      if (!file.startsWith(`${sandboxDir}/`)) return value;
      const relative = file.slice(sandboxDir.length + 1);
      if (relative.split("/").includes("..")) throw new Error("Path outside the engine payload");
      return path.join(hostDir, relative);
    }
    const egress = await request.egress?.bindLoopback();
    let engine: HarnessProcess | undefined;
    let closed: Promise<void> | undefined;
    let stopping: Promise<void> | undefined;
    return {
      hostWorkspace: workspace, hostState: state,
      // Forward slashes work in both native tools and the Bash commands in preloaded skills.
      directories: {
        workspace: portablePath(workspace), state: portablePath(state),
        skills: request.skills.map(({ name, directory }) => ({ name, directory: portablePath(directory) })),
      },
      gatewayBaseUrl,
      egressProxyUrl: egress?.url,
      caBundlePath: request.egress?.caBundlePath,
      callbackBaseUrl: `http://${request.callback.host}:${request.callback.port}`,
      spawn(command, args, env) {
        if (engine || stopping) throw new Error("Open one engine per native session");
        const program = command === "/usr/local/bin/node" ? process.execPath : nativePath(command);
        const nativeArgs = args.map(nativePath);
        const incoming = new PassThrough(), outgoing = new PassThrough();
        const channel = Duplex.from({ readable: incoming, writable: outgoing });
        const pipe = `\\\\.\\pipe\\ontoplato-engine-${randomUUID()}`;
        const child = spawn(python, [launcher, program, ...nativeArgs], {
          cwd: workspace, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|PROGRAMFILES(?:\(X86\))?|TEMP|TMP|LOCALAPPDATA)$/i.test(key))),
            HOME: path.join(workspace, "home"), USERPROFILE: path.join(workspace, "home"), TMPDIR: path.join(workspace, "tmp"),
            PATH: [bin, path.dirname(python), process.env.GIT_BASH && path.dirname(process.env.GIT_BASH), process.env.PATH].filter(Boolean).join(path.delimiter),
            PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1", LANG: "C.UTF-8",
            ...env, ...(env.BASH_ENV ? { BASH_ENV: env.BASH_ENV.replaceAll("\\", "/") } : {}),
            ONTOMATO_WIN10_DEV: "1", ONTOMATO_ENGINE_PARENT: String(process.pid),
            ONTOMATO_ENGINE_PIPE: pipe, CODEX_EXE: process.env.CODEX_EXE, GIT_BASH: process.env.GIT_BASH,
          },
        });
        const server = createServer(socket => {
          server.close();
          outgoing.pipe(socket);
          socket.pipe(incoming);
          socket.on("error", error => channel.destroy(error));
          channel.once("close", () => socket.destroy());
          // A live PI process cannot make further progress once its private RPC pipe closes.
          socket.once("close", () => { if (!child.stdin.writableEnded) child.kill(); });
        });
        let failure: Error | undefined;
        child.once("error", error => { failure = error; });
        server.on("error", error => { failure = error; child.kill(); });
        server.listen(pipe);
        closed = new Promise<void>(resolve => child.once("close", () => {
          if (server.listening) server.close();
          channel.end();
          incoming.end();
          resolve();
        }));
        const exited = closed.then(() => {
          if (failure) throw failure;
          return child.exitCode;
        });
        engine = { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, channel, exited, kill() { child.kill(); } };
        return engine;
      },
      stop() {
        return stopping ??= (async () => {
          try {
            engine?.kill();
            await closed;
          } finally {
            await egress?.close();
          }
        })();
      },
    };
  };
}
