import { approveProfile, writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { DecisionRequest } from "../../src/gateway/provider.ts";
import { imageGenerators } from "../../src/generators/image.ts";
import { pick } from "../../src/handoff.ts";
import { decodeImage } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { readRun, stage, writeRun } from "../../src/loop.ts";
import { defaultRoutes } from "../../src/routes.ts";
import { scriptedProvider, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const question = "Does the image have a halo?";
const answer = { type: "boolean", probability: 0.9 } as const;
const route = { provider: "scripted", model: "halo-test", estimatedCostUsd: 0.01 };
const validator = `
import { createInterface } from "node:readline";
const input = createInterface({input: process.stdin})[Symbol.asyncIterator]();
async function ask() {
  process.stdout.write('ASSETGROVE_DECIDE {"question":"${question}","shape":"boolean"}\\r\\n');
  return JSON.parse((await input.next()).value);
}
if (!process.argv.includes("--assetgrove-decide")) process.exit(2);
const reply = await ask();
console.log(JSON.stringify({reply, second: await ask(), key: "OPENAI_API_KEY" in process.env}));
process.exitCode = reply.refusal === "provider_error" ? 1 : 0;
process.stdin.destroy();
`;

async function validate(
  mode: "embedded" | "sidecar" | "cap_reached" | "provider_error" | "no_provider",
) {
  const world = await syntheticWorld();
  const { profile, targetDir } = world;
  await writeFile(join(targetDir, "check.mjs"), validator);
  profile.validator = { command: [process.execPath, "check.mjs", "{{decide}}"] };
  if (mode === "sidecar") profile.manifest = { media: "{{output.path}}" };
  writeSettings(mode === "no_provider" ? { providers: {} } : { roles: { decisions: route } });
  approveProfile(profile, { targetDir });
  const { runDir, run } = await stage({
    spec: shelterSpec,
    specDir: world.dir,
    bible: world.bible,
    bibleDir: world.bibleDir,
    profile,
    routes: defaultRoutes,
    provider: scriptedProvider(),
    providerName: "scripted",
    generators: imageGenerators,
    runsDir: world.runsDir,
    candidates: 1,
  });
  run.capUsd = run.spentUsd + (mode === "cap_reached" ? 0 : route.estimatedCostUsd);
  await writeRun(runDir, run);
  const requests: DecisionRequest[] = [];
  const saved = process.env["OPENAI_API_KEY"];
  process.env["OPENAI_API_KEY"] = "synthetic-validator-test";
  try {
    const result = await pick({
      runDir,
      candidateId: "c1",
      targetDir,
      validatorScript: {
        paid: true,
        image: () => assert.fail(),
        vision: () => assert.fail(),
        decide(request) {
          requests.push(request);
          if (mode === "provider_error") throw new Error("synthetic failure");
          return { answer, costUsd: route.estimatedCostUsd };
        },
      },
    });
    const { validator } = result;
    assert.ok(validator);
    const observed = JSON.parse(validator.output.split(/\r?\n/).at(-1)!);
    assert.equal(validator.accepted, mode !== "provider_error");
    return { result, observed, requests, run, latest: await readRun(runDir) };
  } finally {
    if (saved === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = saved;
  }
}

for (const mode of ["embedded", "sidecar"] as const) {
  test(`validator receives one key-free judgement and records it in ${mode} provenance`, async () => {
    const { result, observed, requests, run, latest } = await validate(mode);
    assert.deepEqual(observed, {
      reply: { answer },
      second: { refusal: "limit_reached" },
      key: false,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.model, route.model);
    assert.equal(requests[0]?.question.instructions, question);
    const written = await readFile(result.mediaPath);
    assert.deepEqual(decodeImage(requests[0]!.images[0]!.bytes), decodeImage(written));
    assert.equal(latest.spentUsd, run.capUsd);
    const file = JSON.parse(await readFile(result.provenancePath ?? result.manifestPath, "utf8"));
    const decision = (mode === "embedded" ? file.provenance.generated : file).validatorDecision;
    assert.equal(decision.question, question);
    assert.deepEqual(decision.answer, answer);
    assert.equal(decision.call.model, route.model);
    assert.deepEqual(decision.call.referenceHashes, [sha256(written)]);
    assert.equal(decision.call.costUsd, route.estimatedCostUsd);
  });
}

for (const refusal of ["cap_reached", "no_provider", "provider_error"] as const) {
  test(`validator acts on ${refusal} and controls the pick verdict`, async () => {
    const { observed, requests, latest, run } = await validate(refusal);
    assert.deepEqual(observed.reply, { refusal });
    assert.equal(requests.length, refusal === "provider_error" ? 1 : 0);
    assert.equal(latest.spentUsd, refusal === "provider_error" ? run.capUsd : run.spentUsd);
    assert.equal(latest.picked?.candidateId, "c1");
  });
}
