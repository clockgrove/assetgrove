import "../fixtures/env.ts";
import { cli as runCli } from "../../src/testing/cli.ts";
import { approve, useAttended, useHeadless } from "../fixtures/env.ts";
import assert from "node:assert/strict";

import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cardAcceptCommand } from "../../src/commands/card.ts";

import { runCommand } from "../../src/commands/runner.ts";

import type { ConfirmRequest } from "../../src/confirm/prompt.ts";

import { readProposal } from "../../src/library/suggestions.ts";
import { loadSettings } from "../../src/settings.ts";

import { fixtureLibrary } from "../fixtures/library.ts";

const _root = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("../fixtures/describe-script.ts", import.meta.url));
approve(script);
const dirs: string[] = [];
after(() => Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))));
// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
async function cli(...args: string[]): Promise<Doc> {
  return JSON.parse((await runCli([...args, "--json"])).stdout);
}
function library() {
  const lib = fixtureLibrary();
  dirs.push(lib.dir);
  unlinkSync(join(lib.root, "escape.md"));
  unlinkSync(join(lib.root, "escape.review.json"));
  writeFileSync(
    join(lib.dir, ".gitattributes"),
    "*.png filter=lfs diff=lfs merge=lfs -text\n*.glb filter=lfs diff=lfs merge=lfs -text\n",
  );

  writeFileSync(
    join(lib.dir, ".assetgrove", "labels.json"),
    JSON.stringify({
      format: "assetgrove-labels/1",
      labels: [{ name: "lantern" }, { name: "brass" }],
    }),
  );
  const card = join(lib.root, "rock.md");
  const text = () => readFileSync(card, "utf8");

  const describe = (...args: string[]) =>
    cli("card", "describe", card, "--runs", lib.runsDir, "--provider-script", script, ...args);
  const propose = async () => {
    useHeadless();
    const result = await describe("--propose");
    assert.equal(result.exitCode, 0, JSON.stringify(result));
    assert.equal(result.proposals.length, 1);
    return result.proposals[0].proposal as string;
  };
  const accept = (
    proposal: string,
    field: string[],
    confirm?: (request: ConfirmRequest) => Promise<boolean>,
  ) =>
    runCommand(
      cardAcceptCommand,
      { proposal, field },
      {
        settings: loadSettings(),
        log: () => {},
        ...(confirm && { prompt: { method: "tty" as const, confirm } }),
      },
    );
  return { card, text, propose, accept };
}

test("edits and proposal replacement during confirmation are rechecked under the library lock", async () => {
  const { card, text, propose, accept } = library();
  const proposal = await propose();
  useAttended();
  let changed = "";
  const conflict = await accept(proposal, ["description"], async () => {
    assert.equal(
      (await cli("card", "edit", card, "--description", "Written during confirmation.")).exitCode,
      0,
    );
    changed = text();
    return true;
  });
  assert.equal(conflict.error?.code, "plan_changed");
  assert.equal(text(), changed);
  const fresh = await propose();
  const tampered = await accept(fresh, ["description"], async () => {
    const value = readProposal(fresh);
    value.fields.description = "Different proposed description.";
    writeFileSync(fresh, JSON.stringify(value));
    return true;
  });
  assert.equal(tampered.error?.code, "plan_changed");
  assert.equal(text(), changed);
});
