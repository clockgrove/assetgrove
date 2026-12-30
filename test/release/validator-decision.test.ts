import { EXTENSION_API } from "../../src/extension/api.ts";
import { CORE_ENTRY, ExtensionRegistry } from "../../src/extensions/registry.ts";
import { scriptedAdapter } from "../../src/providers/adapter.ts";
import { approveProfile, writeSettings, useAttended, SCRIPTED_LIMIT } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readConfirmation } from "../../src/confirm/records.ts";
import { SpendLedger } from "../../src/spend.ts";
import { loadSettings } from "../../src/settings.ts";
import { readNamedProvenance } from "../../src/provenance-binding.ts";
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
console.log(JSON.stringify({reply, second: await ask(), key: "OPENAI_API_KEY" in process.env || "ELEVENLABS_API_KEY" in process.env}));
process.exitCode = reply.refusal === "provider_error" ? 1 : 0;
process.stdin.destroy();
`;

async function stageValidator(
  mode:
    | "atlas"
    | "pack"
    | "workItem"
    | "embedded"
    | "sidecar"
    | "cap_reached"
    | "provider_error"
    | "no_provider",
) {
  const world = await syntheticWorld();
  const { profile, targetDir } = world;
  await writeFile(join(targetDir, "check.mjs"), validator);
  profile.validator = { command: [process.execPath, "check.mjs", "{{decide}}"] };
  if (mode === "atlas") {
    profile.handoff = [{ preset: "atlas-json" }];
    profile.layout.manifest = "assets/source/fern/shelter.atlas.json";
  }
  if (mode === "sidecar") profile.manifest = { media: "{{output.path}}" };
  const registry = new ExtensionRegistry([
    CORE_ENTRY,
    {
      extension: {
        api: EXTENSION_API,
        name: "example",
        adapters: [
          {
            ...scriptedAdapter,
            id: "example",
            create(config) {
              assert.ok(config.run);
              return scriptedAdapter.create(config);
            },
          },
        ],
      },
      info: { package: "example", version: "1.0.0", entry: null },
    },
  ]);
  writeSettings(
    mode === "no_provider"
      ? { providers: {} }
      : {
          roles: { decisions: route },
          providers: {
            scripted: { limit: SCRIPTED_LIMIT },
            elevenlabs: {},
            ...(mode === "pack" && { example: {} }),
          },
          ...(mode === "workItem" && { caps: { workItemUsd: 0.001 } }),
        },
  );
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
  return { runDir, run, targetDir, registry, candidateId: "c1" };
}

async function validate(mode: Parameters<typeof stageValidator>[0]) {
  const { runDir, run, targetDir, registry } = await stageValidator(mode);
  const requests: DecisionRequest[] = [];
  const eleven = process.env["ELEVENLABS_API_KEY"];
  process.env["ELEVENLABS_API_KEY"] = "synthetic-eleven-test";
  const saved = process.env["OPENAI_API_KEY"];
  process.env["OPENAI_API_KEY"] = "synthetic-validator-test";
  try {
    const result = await pick({
      runDir,
      candidateId: "c1",
      targetDir,
      ...(mode === "pack" && { registry }),
      ...(mode === "workItem" && { validatorContext: { workItem: "halo" } }),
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
    return { result, observed, requests, run, runDir, targetDir, latest: await readRun(runDir) };
  } finally {
    if (eleven === undefined) delete process.env["ELEVENLABS_API_KEY"];
    else process.env["ELEVENLABS_API_KEY"] = eleven;
    if (saved === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = saved;
  }
}

for (const mode of ["embedded", "sidecar"] as const) {
  test(`validator receives one key-free judgement and records it in ${mode} provenance`, async () => {
    const { result, observed, requests, run, latest, runDir, targetDir } = await validate(mode);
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
    if (mode === "sidecar") await checkRepeatPick(runDir, targetDir);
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

test("validator decisions construct configured pack adapters with their tool runner", async () => {
  const { observed } = await validate("pack");
  assert.deepEqual(observed.reply, { answer });
});

test("validator decisions respect the invocation's work item limit", async () => {
  const { observed, requests } = await validate("workItem");
  assert.deepEqual(observed.reply, { refusal: "cap_reached" });
  assert.equal(requests.length, 0);
});

// An accepted refusal on repeat pick must keep the current sidecar bound.
async function checkRepeatPick(runDir: string, targetDir: string) {
  const fail = () => assert.fail();
  const result = await pick({
    runDir,
    targetDir,
    candidateId: "c1",
    validatorScript: { paid: true, image: fail, vision: fail, decide: fail },
  });
  assert.deepEqual(JSON.parse(result.validator!.output.split(/\r?\n/).at(-1)!).reply, {
    refusal: "cap_reached",
  });
  assert.equal(result.validator?.accepted, true);
  const record = await readNamedProvenance(result.provenancePath!, {
    path: result.mediaPath,
    bytes: await readFile(result.mediaPath),
    mediaType: "image/png",
  });
  assert.equal(record.validatorDecision, undefined);
}

test("an atlas-only pick records the validator decision beside the media and preserves the atlas", async () => {
  const { result } = await validate("atlas");
  const atlas = JSON.parse(await readFile(result.manifestPath, "utf8"));
  assert.equal(Object.keys(atlas.frames).length, 6);
  assert.equal(
    JSON.parse(await readFile(result.provenancePath!, "utf8")).validatorDecision.question,
    question,
  );
});

const paidScript = {
  paid: true,
  image: () => assert.fail(),
  vision: () => assert.fail(),
  decide: () => ({ answer, costUsd: route.estimatedCostUsd }),
};

test("validator decisions admit the configured Google identity file", async () => {
  const options = await stageValidator("sidecar");
  const stores = { art: { uri: "gs://bucket", auth: { kind: "identity" } } };
  writeSettings({ roles: { decisions: route }, storage: { stores } });
  const env = { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: "synthetic.json" };
  const result = await pick({ ...options, validatorScript: paidScript, validatorContext: { env } });
  assert.deepEqual(JSON.parse(result.validator!.output.split(/\r?\n/).at(-1)!).reply, { answer });
});

test("a lower current run cap refuses the validator before payment", async () => {
  const options = await stageValidator("sidecar");
  writeSettings({ roles: { decisions: route }, caps: { runUsd: 0.001 } });
  const result = await pick({ ...options, validatorScript: paidScript });
  assert.equal(
    JSON.parse(result.validator!.output.split(/\r?\n/).at(-1)!).reply.refusal,
    "cap_reached",
  );
  assert.equal((await readRun(options.runDir)).spentUsd, options.run.spentUsd);
});

for (const answered of [true, false]) {
  test(`a lost run update ${answered ? "replays the validator answer" : "retains the unanswered charge"}`, async () => {
    const options = await stageValidator("sidecar");
    const { runDir, run } = options;
    const file = join(runDir, "run.json");
    const script = {
      ...paidScript,
      async decide() {
        // Block persistence after reservation, leaving the journal and ledger intact.
        await rm(file);
        await mkdir(file);
        if (!answered) throw new Error("synthetic failure");
        return paidScript.decide();
      },
    };
    await assert.rejects(pick({ ...options, validatorScript: script }));
    await rm(file, { recursive: true });
    await writeRun(runDir, run);
    const result = await pick({ ...options, validatorScript: paidScript });
    const calls = SpendLedger.fromSettings(loadSettings()).runCalls(run.runId);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]?.callKey);
    assert.deepEqual(
      JSON.parse(result.validator!.output.split(/\r?\n/).at(-1)!).reply,
      answered ? { answer } : { refusal: "cap_reached" },
    );
    assert.equal((await readRun(runDir)).spentUsd, run.capUsd);
  });
}

test("an attended validator spend is bound to the run directory and consumed", async () => {
  const options = await stageValidator("sidecar");
  useAttended();
  const settings = loadSettings();
  let digest = "";
  const gate = {
    settings,
    prompt: {
      method: "tty" as const,
      async confirm(request: { kind: string; id: string }) {
        if (request.kind === "spend") digest = request.id;
        return true;
      },
    },
  };
  await pick({ ...options, gate, validatorScript: paidScript });
  const record = await readConfirmation(settings.configDir, "spend", digest);
  assert.equal(record?.run?.runDir, await realpath(options.runDir));
  assert.ok(record?.run?.consumedAt);
});
