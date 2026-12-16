import { setTimeout as delay } from "node:timers/promises";

// Shared source changes can restart both watchers. Wait on every Workbench launch,
// including a reload, before the server tries to publish its skills.
export async function waitForNativeRuntime(url) {
  const health = new URL("/health", url);
  const deadline = Date.now() + 60000;
  do {
    const response = await fetch(health, { signal: AbortSignal.timeout(1000) }).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) return;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(`Agent Runtime did not become ready at ${health}`);
}

if (process.env.ONTOPLATO_WIN10_DEV === "1") await waitForNativeRuntime(process.env.AGENT_RUNTIME_URL);
