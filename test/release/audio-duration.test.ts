import { rm } from "node:fs/promises";
import { syntheticWorld } from "../fixtures/synthetic.ts";
import { audioProfile } from "../fixtures/audio-stage.ts";
import { stage as stageRun, planStage } from "../../src/loop.ts";
import { CORE_REGISTRY } from "../../src/extensions/registry.ts";
import { classify } from "../../src/commands/result.ts";
import { EXIT } from "../../src/errors.ts";
import { approve, ledgerPath } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { CORE_ADAPTERS, scriptedAdapter } from "../../src/providers/adapter.ts";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import { InputError } from "../../src/errors.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import tone from "../fixtures/audio-script.ts";
import { sampleRate } from "../fixtures/long-tone.ts";
import { defaultRoutes, resolveRoute, STABILITY_DEFAULT_ROUTES } from "../../src/routes.ts";
import { cli } from "../../src/testing/cli.ts";
import { audioProject, cleanAudioProjects } from "../fixtures/audio-project.ts";
import { useSigning } from "../fixtures/signing.ts";

after(cleanAudioProjects);

const loop = (loopS: number) => ({ kind: "ambience", loopS });
const track = (durationS: number) => ({ kind: "music", form: "track", durationS });
const effect = (maxDurationS: number) => ({ kind: "sfx", maxDurationS });
const ledger = () => (existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "");

async function project(cost: number) {
  const p = await audioProject({ sampleRate });
  const script = join(p.dir, "paid.ts");
  await writeFile(
    script,
    `import tone from "${new URL("../fixtures/long-tone.ts", import.meta.url).href}";
    export default { ...tone, paid:true, audio(req) { return {...tone.audio(req), costUsd:${cost}}; } };`,
  );
  approve(script);
  await useSigning();
  return { p, script };
}

// Resolve the provider's actual route, then serve it offline with paid scripted calls.
function route(provider: string, model: string | undefined) {
  const adapter = CORE_ADAPTERS.find((a) => a.id === provider)!;
  const audio = resolveRoute(
    { roles: model ? { audio: { provider, model } } : {}, routes: {} },
    "audio",
    [{ id: provider, adapter, settings: {} }],
  );
  return audio;
}
async function stage(
  { p, script }: Awaited<ReturnType<typeof project>>,
  provider: string,
  model: string | undefined,
  spec: object,
  dry: boolean,
) {
  const audio = route(provider, model);
  const defaults = scriptedAdapter.defaultRoutes!;
  scriptedAdapter.defaultRoutes = { ...defaults, audio };
  try {
    const file = await p.spec({ assetId: "sample", brief: "gentle wind", ...spec });
    const r = await cli([
      ...["stage", "--spec", file, "--profile", p.profilePath, "--bible", p.bible],
      ...["--runs", p.runs, "--candidates", "1", "--provider-script", script, "--json"],
      ...(dry ? ["--dry-run"] : []),
    ]);
    return { code: r.code, doc: JSON.parse(r.stdout), detail: r.stdout + r.stderr };
  } finally {
    scriptedAdapter.defaultRoutes = defaults;
  }
}

for (const [name, provider, model, examples] of [
  [
    "Seed",
    "openrouter",
    undefined,
    [
      [loop(120), 120.51, 120],
      [track(180), 180, 120],
    ],
  ],
  [
    "Stability",
    "stability",
    undefined,
    [
      [effect(0.5), 0.5, 1],
      [track(200), 200, 190],
    ],
  ],
  [
    "Stability 3",
    "stability",
    "stable-audio-3.0",
    [
      [effect(0.5), 0.5, 1],
      [track(381), 381, 380],
    ],
  ],
  ["ElevenLabs", "elevenlabs", undefined, [[loop(30), 30.51, 30]]],
  [
    "existing Lyria",
    "openrouter",
    "google/lyria-4",
    [
      [track(44.99), 44.99, 45],
      [track(307.01), 307.01, 307],
    ],
  ],
  [
    "existing Cloudflare",
    "cloudflare",
    undefined,
    [
      [effect(0.49), 0.49, 0.5],
      [loop(30), 30.51, 30],
    ],
  ],
  ["existing Sound", "codex-sound", "sound", [[track(180.1), 180.1, 180]]],
] as const) {
  test(`${name} dry run and stage refuse impossible lengths before spend`, async (t) => {
    const world = await syntheticWorld();
    t.after(() => rm(world.dir, { recursive: true, force: true }));
    const audio = route(provider, model);
    const range = audio.audioModel ?? audio.audioDuration;
    const before = ledger();
    const scripted = new ScriptedProvider(tone);
    for (const [spec, asked, bound] of examples) {
      const options = {
        spec: { assetId: "sample", brief: "gentle wind", ...spec },
        specDir: world.dir,
        bible: world.bible,
        bibleDir: world.bibleDir,
        profile: audioProfile(),
        routes: { ...defaultRoutes, audio },
        generators: [...CORE_REGISTRY.kinds],
        runsDir: world.runsDir,
        provider: scripted,
        candidates: 1,
      };
      const refused = (error: unknown) => {
        const failure = classify(error);
        assert.deepEqual([EXIT[failure.code], failure.code], [2, "invalid_input"], failure.message);
        if (provider === "codex-sound") assert.match(failure.message, /180 seconds/);
        else {
          const numbers: string[] = failure.message.match(/\d+(?:\.\d+)?/g) ?? [];
          for (const value of [asked, bound])
            assert.ok(numbers.includes(String(value)), failure.message);
        }
        return true;
      };
      assert.throws(() => planStage(options), refused);
      await assert.rejects(stageRun(options), refused);
      assert.deepEqual(scripted.calls, []);
      assert.equal(ledger(), before);
      if (provider === "codex-sound") continue;
      assert.equal(asked < bound ? range?.minDurationS : range?.maxDurationS, bound);
      // A route accepting only the expected length also checks the planner's loop overlap.
      const limits = { minDurationS: asked, maxDurationS: asked };
      const exact = audio.audioModel
        ? { ...audio, audioModel: { ...audio.audioModel, ...limits } }
        : { ...audio, audioDuration: limits };
      planStage({ ...options, routes: { ...defaultRoutes, audio: exact } });
      assert.equal(ledger(), before);
    }
  });
}

for (const [provider, model, spec, estimate] of [
  ["openrouter", undefined, loop(119), 0.3],
  ["stability", undefined, track(190), 0.08],
  ["elevenlabs", undefined, loop(20), 0.06],
  ["stability", "stable-audio-3.0", track(200), 0.08],
] as const) {
  const seeded = provider === "stability";
  test(`${model ?? provider} fits ${seeded ? "seeded " : ""}audio at the original estimate`, async () => {
    const input = seeded ? { ...spec, seed: 42 } : spec;
    const world = await project(estimate);
    const dry = await stage(world, provider, model, input, true);
    assert.equal(dry.code, 0, dry.detail);
    const job = dry.doc.jobs.find((j: { operation: string }) => j.operation === "audio");
    assert.equal(job.estimatedCostUsd, estimate);
    const made = await stage(world, provider, model, input, false);
    assert.equal(made.code, 0, made.detail);
    const run = JSON.parse(readFileSync(join(made.doc.runDir, "run.json"), "utf8"));
    const [call] = run.candidates[0].provenance.calls;
    assert.equal(call.model, job.model);
    const entries = ledger()
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    const held = entries.findLast((e) => e.op === "reserve" && e.route.includes(":audio:"));
    assert.equal(held.amountUsd, estimate);
    if (seeded) assert.equal(call.seed, 42);
  });
}

test("a direct Stability call refuses a short clip before generation", async () => {
  const provider = new ScriptedProvider(tone);
  const caller = new Caller({
    provider,
    budget: new Budget(1),
    routes: { ...defaultRoutes, ...STABILITY_DEFAULT_ROUTES },
  });
  await assert.rejects(
    caller.audio("audio", "wind", { parameters: { durationS: 0.5 } }),
    InputError,
  );
  assert.deepEqual(provider.calls, []);
});
