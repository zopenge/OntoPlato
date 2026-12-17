import type { Plugin, ServerOptions } from "vite";
export function nativeAppEntries(env: Record<string, string | undefined>): Plugin;
export function nativeServer(env: Record<string, string | undefined>): ServerOptions;
