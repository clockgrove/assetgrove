import { useAttended, useHeadless } from "./env.ts";
import assert from "node:assert/strict";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import { loadSettings } from "../../src/settings.ts";

/** Confirm uploads to the configured runs store, then resume headless testing. */
export async function confirmArchive() {
  useAttended();
  const run = (name: string, args: string[]) => {
    const command = commands.find((c) => c.name === name)!;
    return runCommand(command, parseCommandLine(command, args).args, {
      settings: loadSettings(),
      log: () => {},
      prompt: { method: "tty", confirm: async () => true },
    });
  };
  const asked = await run("settings change", ["--runs-archive", "automatic"]);
  assert.equal(asked.exitCode, 8, JSON.stringify(asked.error));
  const { id } = asked.error!.confirmation as { id: string };
  const done = await run("confirm", [id]);
  assert.equal(done.exitCode, 0, JSON.stringify(done.error));
  useHeadless();
}
