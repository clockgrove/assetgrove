import "../fixtures/env.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve, ledgerPath, stateDir } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { fixtureLibrary } from "../fixtures/library.ts";
const script = fileURLToPath(new URL("../fixtures/staleness-script.ts", import.meta.url));
approve(script);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

const doc = (r: Result): Doc => JSON.parse(r.stdout) as Doc;
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    encoding: "utf8",
  });

const lib = fixtureLibrary();
after(() => rm(lib.dir, { recursive: true, force: true }));
const bible = join(lib.dir, ".assetgrove", "art-direction", "BIBLE.md");
const writeBible = (version: string, glow: string) =>
  writeFileSync(
    bible,
    `---\nversion: ${version}\n---\n# Bible\n\nLanterns glow ${glow}.\nPlants are drawn with soft edges.\n`,
  );
// The bible's history: version 2, then 3, committed; the fixture's cards were made under them.
writeBible("2", "amber");
git(lib.dir, "add", ".assetgrove/art-direction/BIBLE.md");
git(lib.dir, "commit", "-q", "-m", "bible 2");
writeBible("3", "amber");
git(lib.dir, "commit", "-q", "-am", "bible 3");

const target = ["--target", lib.dir];
const runs = ["--runs", join(lib.dir, ".assetgrove", "runs")];
const judgeCalls = () =>
  existsSync(ledgerPath)
    ? readFileSync(ledgerPath, "utf8")
        .split("\n")
        .filter((l) => l.includes("bible-staleness")).length
    : 0;

const judge = (...more: string[]) =>
  cli([
    "library",
    "judge-stale",
    ...target,
    ...runs,
    "--provider-script",
    script,
    ...more,
    "--json",
  ]);

test("a lost cache is refilled by running judge-stale again, from its journal and with no new call", async () => {
  // A version nothing was judged against, so the first run judges all six.
  writeBible("5", "blue");
  const first = await judge("--round", "5");
  assert.equal(first.code, 0, first.stdout + first.stderr);
  await rm(join(stateDir, "staleness"), { recursive: true, force: true });
  const lost = doc(await cli(["library", "drift", ...target, "--json"]));
  assert.ok(lost["otherVersion"].every((o: Doc) => o.judgement === "unjudged"));
  const before = judgeCalls();
  const again = await judge("--round", "5");
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.deepEqual(doc(again)["stale"], ["lantern"]);
  assert.equal(judgeCalls(), before, "the journal answers; nothing is paid twice");
  const drift = doc(await cli(["library", "drift", ...target, "--json"]));
  assert.deepEqual(
    drift["stale"].map((s: Doc) => s.asset),
    ["lantern"],
  );
  assert.equal(drift["otherVersion"].filter((o: Doc) => o.judgement === "unjudged").length, 0);
});
