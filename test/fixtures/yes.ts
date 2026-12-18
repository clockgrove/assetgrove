import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { recordOf, writeConfirmation } from "../../src/confirm/index.ts";
import { loadSettings } from "../../src/settings.ts";
import { stateDir } from "./env.ts";

/** `run` as a person's yes answers it: once to ask, then again after the terminal confirmation of what it asked. */
export async function withYes<T>(run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  await run().catch(() => undefined);
  const dir = join(stateDir, "pending");
  for (const name of await readdir(dir).catch(() => [])) {
    if ((await stat(join(dir, name))).mtimeMs < started - 1000) continue;
    const request = JSON.parse(await readFile(join(dir, name), "utf8"));
    await writeConfirmation(loadSettings().configDir, recordOf(request, "terminal"));
  }
  return run();
}
