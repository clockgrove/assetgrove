/**
 * `card describe` (#432): a vision model writes a card's description and tags, recorded as
 * machine-written in `verified`, never over a person's words. A paid command: plan step, forecast
 * and confirmation, and every call reaches the spend ledger.
 */
import "../fixtures/env.ts";
import { approve, ledgerPath, useAttended } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SUMMARY } from "../fixtures/describe-script.ts";
import { overlap } from "../fixtures/overlap.ts";
import { fixtureLibrary } from "../fixtures/library.ts";
import { cardDescribeCommand } from "../../src/commands/card.ts";
import { cli as inProcess } from "../../src/testing/cli.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import type { ConfirmRequest } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("../fixtures/describe-script.ts", import.meta.url));
approve(script);
const heldScript = fileURLToPath(new URL("../fixtures/describe-held-script.ts", import.meta.url));
approve(heldScript);

// biome-ignore lint/suspicious/noExplicitAny: an untyped JSON document
type Doc = Record<string, any>;
interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env["VERCEL_AI_GATEWAY_API_KEY"];
    const child = execFile(
      process.execPath,
      ["src/cli.ts", ...args],
      { cwd: root, env },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code as unknown as number) : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

const doc = (r: Result): Doc => JSON.parse(r.stdout) as Doc;
const visionCalls = () =>
  existsSync(ledgerPath)
    ? readFileSync(ledgerPath, "utf8")
        .split("\n")
        .filter((l) => l.includes(":vision:") && l.includes('"reserve"')).length
    : 0;

const libs: string[] = [];
function library(provider = script, call: (args: string[]) => Promise<Result> = cli) {
  const lib = fixtureLibrary();
  libs.push(lib.dir);
  const run = (...args: string[]) =>
    call([
      "card",
      "describe",
      ...args,
      "--target",
      lib.dir,
      "--runs",
      join(lib.dir, ".assetgrove", "runs"),
      "--provider-script",
      provider,
      "--json",
    ]);
  return { lib, run, card: (id: string) => join(lib.root, `${id}.md`) };
}
after(() => Promise.all(libs.map((d) => rm(d, { recursive: true, force: true }))));

test("card describe <address> writes the description, tags and a machine-written verified entry", async () => {
  const { run, card } = library();
  const result = await run(card("rock"));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const out = doc(result);
  assert.deepEqual(
    out["described"].map((d: Doc) => d.asset),
    ["rock"],
  );
  assert.deepEqual(out["skipped"], []);
  assert.ok(
    out["sharedText"].some(
      (s: Doc) => s.source === "card.description" && s.text === SUMMARY.description,
    ),
  );
  const text = readFileSync(card("rock"), "utf8");
  assert.match(text, /A brass porch lantern with amber glass/);
  assert.match(text, /- lantern/);
  assert.match(text, /process:assetgrove-summary:vision:/);
  assert.equal(visionCalls(), 1);
});

test("--missing describes every card with no description and leaves a described one untouched", async () => {
  const { run, card } = library();
  const before = readFileSync(card("lantern"), "utf8");
  const result = await run("--missing");
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const out = doc(result);
  assert.deepEqual(out["described"].map((d: Doc) => d.asset).sort(), ["big", "rock"]);
  assert.equal(readFileSync(card("lantern"), "utf8"), before);
  const reasons = Object.fromEntries(out["skipped"].map((s: Doc) => [s.asset, s.reason]));
  assert.match(reasons["fern"], /tags were written by a person/);
  assert.equal(reasons["lantern"], undefined);
  assert.match(readFileSync(card("big"), "utf8"), /process:assetgrove-summary:vision:/);
});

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
  assert.deepEqual(
    again["skipped"].map((s: Doc) => [s.asset, s.reason]),
    [["rock", "its description was written by a person"]],
  );
  assert.equal(readFileSync(card("rock"), "utf8"), text);
  assert.equal(visionCalls(), calls, "no call for a card a person wrote");
});

test("--dry-run forecasts one vision job per card and writes nothing; a declined confirmation spends nothing", async () => {
  const { lib, run, card } = library();
  const before = readFileSync(card("rock"), "utf8");
  const calls = visionCalls();
  const dry = doc(await run("--missing", "--dry-run"));
  assert.deepEqual(
    dry["jobs"].map((j: Doc) => [j.operation, j.count]),
    [["vision", 2]],
  );
  assert.equal(visionCalls(), calls);
  assert.equal(readFileSync(card("rock"), "utf8"), before);

  // A person is asked through the terminal and says no.
  useAttended();
  const asked: ConfirmRequest[] = [];
  const declined = await runCommand(
    cardDescribeCommand,
    parseCommandLine(cardDescribeCommand, [
      ...["--missing", "--target", lib.dir, "--runs", join(lib.dir, ".assetgrove", "runs")],
      ...["--provider-script", script],
    ]).args,
    {
      settings: loadSettings(),
      log: () => {},
      prompt: {
        method: "tty",
        confirm: async (request) => {
          asked.push(request);
          return false;
        },
      },
    },
  );
  assert.equal(declined.exitCode, 8, declined.error?.message);
  assert.equal(declined.error?.code, "confirmation_declined");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.kind, "spend");
  assert.equal(visionCalls(), calls);
  assert.equal(readFileSync(card("rock"), "utf8"), before);
});

test("an audio asset has no image view: it is skipped and listed, and no call is made", async () => {
  const { lib, run, card } = library();
  writeFileSync(join(lib.root, "sound.wav"), Buffer.from("RIFF\0\0\0\0WAVEfmt "));
  copyFileSync(join(lib.root, "rock.review.json"), join(lib.root, "sound.review.json"));
  writeFileSync(
    card("sound"),
    readFileSync(card("rock"), "utf8")
      .replaceAll("rock.png", "sound.wav")
      .replaceAll("rock.review.json", "sound.review.json"),
  );
  const calls = visionCalls();
  const out = doc(await run(card("sound")));
  assert.deepEqual(out["described"], []);
  assert.deepEqual(out["skipped"], [{ asset: "sound", reason: "no image view" }]);
  assert.equal(visionCalls(), calls);
});

test("a 3D asset is described from its turntable views, and one with none is skipped", async () => {
  const { lib, run, card } = library();
  for (const id of ["boat", "raft"]) {
    writeFileSync(join(lib.root, `${id}.glb`), Buffer.from("glTF\u0002\0\0\0"));
    copyFileSync(join(lib.root, "rock.review.json"), join(lib.root, `${id}.review.json`));
    writeFileSync(
      card(id),
      readFileSync(card("rock"), "utf8")
        .replaceAll("rock.png", `${id}.glb`)
        .replaceAll("rock.review.json", `${id}.review.json`),
    );
  }
  // Only the boat has turntable renders beside it.
  mkdirSync(join(lib.root, "boat-turntable"));
  for (const view of ["front", "side"])
    copyFileSync(join(lib.root, "rock.png"), join(lib.root, "boat-turntable", `${view}.png`));
  const boat = doc(await run(card("boat")));
  assert.deepEqual(
    boat["described"].map((d: Doc) => d.asset),
    ["boat"],
  );
  assert.match(readFileSync(card("boat"), "utf8"), /process:assetgrove-summary:vision:/);
  const calls = visionCalls();
  const raft = doc(await run(card("raft")));
  assert.deepEqual(raft["skipped"], [{ asset: "raft", reason: "no image view" }]);
  assert.equal(visionCalls(), calls);
});

test("give an address or --missing, not both and not neither", async () => {
  const { run, card } = library();
  assert.equal((await run()).code, 2);
  assert.equal((await run(card("rock"), "--missing")).code, 2);
});

test("--missing sends its vision calls together and changes no result, order or spend", {
  timeout: 20_000,
}, async () => {
  const base = doc(await library().run("--missing"));
  const n = base["described"].length;
  const held = library(heldScript, inProcess);
  const before = visionCalls();
  overlap.expect(n);
  const out = doc(await held.run("--missing"));
  assert.equal(overlap.peak, n);
  assert.equal(visionCalls() - before, n);
  for (const key of ["described", "skipped"])
    assert.deepEqual(
      out[key].map((d: Doc) => d.asset),
      base[key].map((d: Doc) => d.asset),
    );
  assert.equal(out["spentUsd"], base["spentUsd"]);
  for (const [id, subject] of Object.entries({ big: "noise", rock: "rock" })) // reverse order
    assert.ok(readFileSync(held.card(id), "utf8").includes(`${subject}: ${SUMMARY.description}`));
});
