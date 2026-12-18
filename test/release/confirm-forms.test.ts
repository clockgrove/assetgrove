/**
 * Issue #1186: every kind of confirmation reads in a form as one plain decision. The requests come
 * from the real commands (stage, pick, pick --batch, approve, settings change and an unapproved
 * validator), each asked of an injected port that records it and answers yes.
 */
import "../fixtures/env.ts";
import { approve, settingsPath, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commands } from "../../src/commands/registry.ts";
import { parseCommandLine, runCommand } from "../../src/commands/runner.ts";
import { confirmForm } from "../../src/confirm/mcp.ts";
import { FORM_MAX_CHARS, FORM_MAX_LINES, describeRequest } from "../../src/confirm/prompt.ts";
import type { ConfirmPort, ConfirmRequest } from "../../src/confirm/prompt.ts";
import { loadSettings } from "../../src/settings.ts";
import { settingsRequest } from "../../src/settings-write.ts";
import { gitTarget } from "../fixtures/git.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "../fixtures/synthetic.ts";

const free = fileURLToPath(new URL("../fixtures/script.ts", import.meta.url));

test("every kind of confirmation form opens with one plain question and shows no hash, path or URI", async () => {
  writeSettings({ headless: undefined });
  const paid = join(realpathSync(process.env["TMPDIR"] ?? "."), `paid-${process.pid}.mjs`);
  await writeFile(
    paid,
    `import base from ${JSON.stringify(pathToFileURL(free).href)};\nexport default { ...base, paid: true };\n`,
  );
  approve(free, paid);

  const asked: ConfirmRequest[] = [];
  const port: ConfirmPort = {
    method: "tty",
    confirm: async (r) => (asked.push(r), true),
    choose: async (r) => (asked.push(r), r.choices?.[0]),
    chooseBatch: async (r) => (asked.push(r), r.entries?.map((e) => e.choices[0] as string)),
  };
  async function cli(argv: string[]) {
    const two = commands.find((c) => c.name === argv.slice(0, 2).join(" "));
    const command = two ?? commands.find((c) => c.name === argv[0]);
    assert.ok(command, argv[0]);
    const { args } = parseCommandLine(command, argv.slice(two ? 2 : 1));
    return runCommand(command, args, { settings: loadSettings(), log: () => {}, prompt: port });
  }
  async function stage(round: number) {
    const world = await syntheticWorld();
    gitTarget(world.targetDir);
    const [spec, bible, profile] = ["spec.json", "BIBLE.md", "profile.json"].map((n) =>
      join(n === "BIBLE.md" ? world.bibleDir : world.dir, n),
    ) as [string, string, string];
    await writeFile(spec, JSON.stringify(shelterSpec));
    await writeStyleBible(bible, world.bible);
    await writeFile(profile, JSON.stringify(world.profile));
    const staged = await cli(
      ["stage", ...["--spec", spec, "--bible", bible, "--profile", profile]]
        .concat(["--runs", world.runsDir, "--candidates", "1", "--round", String(round)])
        .concat(["--provider-script", paid]),
    );
    assert.equal(staged.exitCode, 0, staged.error?.message);
    return { run: staged.fields["runDir"] as string, target: world.targetDir };
  }

  const [one, two, three] = [await stage(1), await stage(2), await stage(3)] as [
    Awaited<ReturnType<typeof stage>>,
    Awaited<ReturnType<typeof stage>>,
    Awaited<ReturnType<typeof stage>>,
  ];
  const picked = await cli(["pick", "--run", one.run, "--target", one.target]);
  assert.equal(picked.exitCode, 0, picked.error?.message);
  const approved = await cli(["approve", join(one.target, "assets/source/fern/fern-shelter.md")]);
  assert.equal(approved.exitCode, 0, approved.error?.message);
  const list = join(one.target, "..", `batch-${process.pid}.json`);
  await writeFile(
    list,
    JSON.stringify([
      { run: two.run, candidate: "c1", target: two.target },
      { run: three.run, target: three.target },
    ]),
  );
  const batch = await cli(["pick", "--batch", list]);
  assert.equal(batch.exitCode, 0, batch.error?.message);
  // A settings change is asked only of a form, so its real request is built with the real builder.
  asked.push(
    settingsRequest(settingsPath, {
      caps: { runUsd: 7, dailyUsd: 30 },
      limits: [
        {
          provider: "vercel-ai-gateway",
          limit: { kind: "key-budget", usd: 20, period: "monthly" },
        },
      ],
    }),
  );

  const kinds = new Set<string>();
  for (const request of asked) {
    kinds.add(
      request.body?.["command"] === "approve"
        ? "approve"
        : request.entries
          ? "batch"
          : request.kind,
    );
    const form = confirmForm(request);
    const lines = form.message.split("\n");
    assert.ok(lines[0]?.endsWith("?"), form.message);
    assert.equal(lines[0], describeRequest(request).split("\n")[0]);
    assert.ok(lines.length <= FORM_MAX_LINES, form.message);
    assert.ok(form.message.length <= FORM_MAX_CHARS, form.message);
    const everything = `${form.message}\n${JSON.stringify(form.requestedSchema)}`;
    assert.doesNotMatch(everything, /[0-9a-f]{12,}/i, request.kind);
    assert.doesNotMatch(everything, /[a-z][a-z0-9+.-]*:\/\//i, request.kind);
    assert.doesNotMatch(everything, /[\\/]/, request.kind);
    assert.match(request.id, /^[0-9a-f]{64}$/, "the record still binds the whole digest");
  }
  assert.deepEqual([...kinds].sort(), ["approve", "batch", "command", "pick", "settings", "spend"]);
});
