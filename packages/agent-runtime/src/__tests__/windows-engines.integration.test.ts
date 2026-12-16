import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { expect, it, vi } from "vitest";
import { codeLimitsSchema } from "@ontomato/contracts/agent-runtime-code";
import { installedHarnesses } from "../adapters/installed";
import { ModelGatewayClient } from "../gateway-client";
import { AgentRuntime } from "../runtime";
import { sessionSandboxDirectory } from "../sandbox";
import { RuntimeStore } from "../store";
import { createWindowsSessionFactory } from "../windows-session";

function responses(res: ServerResponse, call: boolean, id: number, command: string) {
  const item = call ? { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: "exec_command",
    arguments: JSON.stringify({ cmd: command, shell: process.env.GIT_BASH, login: false }), status: "completed" }
    : { type: "message", id: `msg_${id}`, role: "assistant", status: "completed", phase: "final_answer",
      content: [{ type: "output_text", text: "Completed", annotations: [] }] };
  const response = { id: `resp_${id}`, object: "response", created_at: 1, model: "fixture", status: "in_progress", output: [] };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event("response.created", { response });
  event("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress" } });
  if (!call) event("response.output_text.delta", { output_index: 0, content_index: 0, item_id: item.id, delta: "Completed" });
  event("response.output_item.done", { output_index: 0, item });
  event("response.completed", { response: { ...response, status: "completed", output: [item],
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } });
  res.end();
}

const script = [
  "set -eu", 'cd "$ONTOMATO_WORKSPACE"',
  'cat "inputs/输入 数据.txt" | tr a-z A-Z > "$ONTOMATO_OUTPUT_DIR/bash.txt"',
  'node "$(dirname "$0")/node.mjs"', 'python3 "$(dirname "$0")/check.py"', "",
].join("\r\n");

for (const kind of ["pi", "codex"]) it.skipIf(process.platform !== "win32")(`executes portable scripts and interrupts a real native ${kind} turn`, async () => {
  const database = process.env.RUNTIME_TEST_DATABASE_URL;
  if (!database) throw new Error("Set RUNTIME_TEST_DATABASE_URL to a disposable PostgreSQL database");
  const schema = "win_engine_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Pool({ connectionString: database });
  const root = await mkdtemp(path.join(tmpdir(), `native-${kind} 空格-`));
  let count = 0, waiting = false, command = "", prompt = "";
  let modelStarted!: () => void;
  const pending = new Promise<void>(resolve => { modelStarted = resolve; });
  const gateway = createServer(async (req, res) => {
    if (req.url === "/leases") { res.end(JSON.stringify({ id: "fixture", token: "fixture" })); return; }
    if (req.url === "/leases/fixture") { res.writeHead(204).end(); return; }
    if (req.url !== (kind === "codex" ? "/v1/responses" : "/v1/chat/completions")) { res.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (!count) prompt = Buffer.concat(chunks).toString();
    if (waiting) { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.flushHeaders(); modelStarted(); return; }
    const call = ++count % 2 === 1;
    if (kind === "codex") responses(res, call, count, command);
    else {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const frame = (delta: object, finish_reason: string | null = null) => res.write("data: " + JSON.stringify({
        id: "fixture", object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      frame(call ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${count}`, type: "function",
        function: { name: "bash", arguments: JSON.stringify({ command }) } }] } : { role: "assistant", content: "Completed" });
      frame({}, call ? "tool_calls" : "stop"); res.end("data: [DONE]\n\n");
    }
  });
  gateway.listen(0, "127.0.0.1"); await once(gateway, "listening");
  const base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const host = { id: "fixture", token: "fixture", providers: ["fixture"], publishProviders: ["fixture"] };
  const scope = { hostId: host.id, domainId: "fixture" }, sessionId = randomUUID();
  const runtime = new AgentRuntime({
    store: new RuntimeStore(database, schema), root, hosts: [host], engineRegistry: installedHarnesses,
    modelRuntimeToken: "fixture", gateway: new ModelGatewayClient(base, base),
    modelSeed: { baseUrl: base + "/v1", modelName: "fixture", apiKey: "fixture" },
    worker: { development: true, python: "python3" }, openEngineSandbox: createWindowsSessionFactory(root),
  });
  try {
    await runtime.initialize();
    await runtime.store.createSession(scope, sessionId);
    const input = await runtime.writeInput(scope, sessionId, "输入 数据.txt", Buffer.from("hello 你好\n"));
    const skill = { namespace: { kind: "provider", provider: "fixture" }, name: "portable" } as const;
    const { digest } = await runtime.registry.register(host, undefined, { skill, files: [
      { path: "SKILL.md", content: '---\nname: portable\ndescription: Run fixture\n---\nRun bash "<this-skill>/fixture.sh".\n' },
      { path: "fixture.sh", content: script },
      { path: "node.mjs", content: 'import fs from "node:fs"; fs.writeFileSync("outputs/node.txt",process.env.ONTOMATO_RUN_ID);' },
      { path: "check.py", content: 'from fixture_lib import value\nfrom pathlib import Path\nPath("outputs/python.txt").write_text(value,encoding="utf-8")' },
    ] });
    const library = { ...skill, name: "portable-library" };
    const { digest: libraryDigest } = await runtime.registry.register(host, undefined, { skill: library, files: [
      { path: "SKILL.md", content: "---\nname: portable-library\ndescription: Python helper\n---\nImport fixture_lib.\n" },
      { path: "python/fixture_lib.py", content: 'value = "你好"' },
    ] });
    const { directory } = await runtime.registry.resolve(host, scope.domainId, { skill, digest });
    const mounted = kind === "pi" ? directory : path.join(sessionSandboxDirectory(root, scope, sessionId), "native/home/.agents/skills/portable");
    const scriptPath = `${mounted.replaceAll("\\", "/")}/fixture.sh`;
    command = `bash "${scriptPath}"`;
    const start = (id: string) => runtime.start(host, scope, sessionId, id, id, {
      input: { role: "user", content: "Run fixture.sh", attachments: [input], timestamp: Date.now() }, language: "en",
      definition: { engine: kind, modelId: null, skills: [{ skill, digest, preload: true }, { skill: library, digest: libraryDigest }], externalMcp: [],
        systemPrompt: "Execute the portable script.", sandbox: { limits: codeLimitsSchema.parse({}) } },
    });
    const runs = [randomUUID(), randomUUID()];
    for (const id of runs) {
      await start(id);
      const done = await runtime.runStatus(scope, id, { timeoutMs: 15000, signal: new AbortController().signal });
      expect(done.stopReason, done.errorMessage ?? "").toBe("stop");
      const snapshot = await runtime.snapshot(scope, id);
      expect(snapshot.toolExecutions, JSON.stringify(snapshot.toolExecutions)).toMatchObject([{ status: "completed" }]);
      const files = Object.fromEntries(await Promise.all(snapshot.artifacts.map(async file =>
        [file.path, (await runtime.files.read(file)).toString()])));
      expect(files["outputs/node.txt"]).toBe(id);
      if (id === runs[0]) {
        expect(files).toMatchObject({ "outputs/bash.txt": "HELLO 你好\n", "outputs/python.txt": "你好" });
        expect(prompt.includes(scriptPath), "The model needs a Bash-compatible path to the mounted script").toBe(true);
      }
    }
    expect(await readFile(path.join(directory, "fixture.sh"), "utf8")).toBe(script);
    const running = randomUUID();
    const marker = path.join(sessionSandboxDirectory(root, scope, sessionId), "workspace/child.pid");
    command = `node -e 'require("fs").writeFileSync("child.pid",String(process.pid));setTimeout(()=>{},30000)'`;
    await start(running);
    const pid = await vi.waitFor(async () => {
      const value = Number(await readFile(marker, "utf8"));
      expect(value).toBeGreaterThan(0);
      return value;
    }, { timeout: 10000 });
    expect((await runtime.cancel(scope, running)).run.stopReason).toBe("aborted");
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 3000 });
    waiting = true;
    const id = randomUUID();
    await start(id);
    await pending;
    expect((await runtime.cancel(scope, id)).run.stopReason).toBe("aborted");
  } finally {
    await runtime.close();
    gateway.closeAllConnections(); await new Promise<void>(resolve => gateway.close(() => resolve()));
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
