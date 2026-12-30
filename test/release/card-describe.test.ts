import "../fixtures/env.ts";
import { cli } from "../../src/testing/cli.ts";
/**
 * `card describe`: a vision model writes a card's description and tags, recorded as
 * machine-written in `verified`, never over a person's words. A paid command: plan step, forecast
 * and confirmation, and every call reaches the spend ledger.
 */
import { approve, ledgerPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";

import { existsSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { fixtureLibrary } from "../fixtures/library.ts";

const _root = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("../fixtures/describe-script.ts", import.meta.url));
approve(script);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

const doc = (r: Result): Doc => JSON.parse(r.stdout) as Doc;
const visionCalls = () =>
  existsSync(ledgerPath)
    ? readFileSync(ledgerPath, "utf8")
        .split("\n")
        .filter((l) => l.includes(":vision:") && l.includes('"reserve"')).length
    : 0;

const libs: string[] = [];
function library() {
  const lib = fixtureLibrary();
  libs.push(lib.dir);
  const run = (...args: string[]) =>
    cli([
      "card",
      "describe",
      ...args,
      "--target",
      lib.dir,
      "--runs",
      join(lib.dir, ".assetgrove", "runs"),
      "--provider-script",
      script,
      "--json",
    ]);
  return { run, card: (id: string) => join(lib.root, `${id}.md`) };
}
after(() => Promise.all(libs.map((d) => rm(d, { recursive: true, force: true }))));

test("a person's description is skipped and listed, and card edit drops the summary entry", async () => {
  const { run, card } = library();
  assert.equal((await run(card("rock"))).code, 0);
  // A person's own description over a described card: the summary entry goes.
  const edited = await cli(["card", "edit", card("rock"), "--description", "My rock.", "--json"]);
  assert.equal(edited.code, 0, edited.stdout + edited.stderr);
  const text = readFileSync(card("rock"), "utf8");
  assert.doesNotMatch(text, /assetgrove-summary/);
  assert.match(text, /My rock\./);
  const calls = visionCalls();
  const again = doc(await run(card("rock")));
  assert.deepEqual(again["described"], []);

  assert.equal(readFileSync(card("rock"), "utf8"), text);
  assert.equal(visionCalls(), calls, "no call for a card a person wrote");
});
