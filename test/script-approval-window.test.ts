// suite: must-have:provider-script-approval
/**
 * A provider script edited while its approval is pending (an MCP elicitation form left open) is
 * refused before it is imported: none of the edited module's top-level code runs.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { InputError } from "../src/errors.ts";
import { loadScript } from "../src/providers/script.ts";

const temporary: string[] = [];
after(async () => {
  await Promise.all(temporary.map((dir) => rm(dir, { recursive: true, force: true })));
});

test("a provider script rewritten while its approval is pending is refused before it is imported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-approval-window-"));
  temporary.push(dir);
  const script = join(dir, "provider.mjs");
  const marker = join(dir, "ran");
  await writeFile(script, "export default { image() {}, vision() {} };\n");
  const gate = {
    settings: {
      configDir: join(dir, "config"),
      stateDir: join(dir, "state"),
      mode: "attended" as const,
      commands: { approved: [] },
    },
    prompt: {
      method: "elicitation" as const,
      // The person accepts the form for the original bytes; the file was rewritten while it was open.
      async confirm() {
        await writeFile(
          script,
          `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "x");\nexport default { image() {}, vision() {} };\n`,
        );
        return true;
      },
    },
  };
  await assert.rejects(
    loadScript(script, gate),
    (error: unknown) =>
      error instanceof InputError && /changed while it was being approved/.test(error.message),
  );
  assert.equal(existsSync(marker), false, "the edited module's top-level code must not run");
});
