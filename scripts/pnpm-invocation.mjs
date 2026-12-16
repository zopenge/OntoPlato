import { batchInvocation } from "./batch-invocation.mjs";

export function pnpmInvocation(args, file = "pnpm") {
  // Let Windows resolve both standalone pnpm.exe and pnpm.cmd on PATH.
  if (file === "pnpm" || /\.(cmd|bat)$/i.test(file)) return batchInvocation(file, args);
  return { command: file, args, verbatim: false };
}
