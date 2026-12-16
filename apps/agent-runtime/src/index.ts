import { createSessionEngineSandboxFactory } from "@ontomato/agent-runtime/sandbox";
import { startAgentRuntime } from "./application.js";
import { createWindowsSessionFactory } from "@ontomato/agent-runtime/windows-session";

await startAgentRuntime(process.platform === "win32" && process.env.ONTOPLATO_WIN10_DEV === "1"
  ? (_store, root) => createWindowsSessionFactory(root)
  : createSessionEngineSandboxFactory);
