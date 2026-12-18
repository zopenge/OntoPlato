import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { encodeSkillFileUtf8 } from "@ontomato/contracts/agent-runtime-skills";
import { RuntimeStore } from "../store";
import { SkillRegistry } from "../skills";
import { removeWorkerFiles } from "../worker";

it("republishes an immutable skill version without replacing or leaving temporary files", async () => {
  const database = process.env.RUNTIME_TEST_DATABASE_URL;
  if (!database) throw new Error("Set RUNTIME_TEST_DATABASE_URL to a disposable database");
  const root = await mkdtemp(path.join(tmpdir(), "skill 重复-"));
  const store = new RuntimeStore(database, "skill_repeat_" + randomUUID().replaceAll("-", ""));
  const host = { id: "fixture", token: "fixture", providers: ["fixture"], publishProviders: ["fixture"] };
  const registry = new SkillRegistry(store, root);
  const skill = { namespace: { kind: "provider", provider: "fixture" }, name: "repeat-skill" } as const;
  const document = "---\nname: repeat-skill\ndescription: A repeated skill\n---\nRead me\n";
  const body = { skill, files: [
    { path: "SKILL.md", content: encodeSkillFileUtf8(document) },
    { path: "sample.txt", content: encodeSkillFileUtf8("\ufffd") },
  ] };
  try {
    await store.initialize();
    const first = await registry.register(host, undefined, body);
    expect(await registry.register(host, undefined, body)).toEqual(first);
    const resolved = await registry.resolve(host, "fixture", first);
    expect(await readFile(path.join(resolved.directory, "SKILL.md"), "utf8")).toBe(document);
    if (process.platform === "win32") {
      // A malformed byte and a literal U+FFFD have the same decoded text.
      const sample = path.join(resolved.directory, "sample.txt");
      await chmod(sample, 0o644);
      await writeFile(sample, Buffer.from([0xff]));
      await expect(registry.register(host, undefined, body)).rejects.toMatchObject({ code: "EPERM" });
    }
  } finally {
    await store.pool.query(`DROP SCHEMA IF EXISTS "${store.schema}" CASCADE`);
    await store.close();
    await removeWorkerFiles(root);
  }
});
