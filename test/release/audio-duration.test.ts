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

async function project(valid = false, cost = 0) {
  const p = await audioProject({ sampleRate });
  const script = join(p.dir, "paid.ts");
  await writeFile(
    script,
    `import tone from "${new URL("../fixtures/long-tone.ts", import.meta.url).href}";
    export default { ...tone, paid:true, audio(req) { ${valid ? "" : 'throw new Error("unexpected call");'} return {...tone.audio(req), costUsd:${cost}}; } };`,
  );
  approve(script);
  await useSigning();
  return { p, script };
}

// Resolve the provider's actual route, then serve it offline with paid scripted calls.
async function stage(
  { p, script }: Awaited<ReturnType<typeof project>>,
  provider: string,
  model: string | undefined,
  spec: object,
  dry: boolean,
  exact?: number,
) {
  const adapter = CORE_ADAPTERS.find((a) => a.id === provider)!;
  const audio = resolveRoute(
    { roles: model ? { audio: { provider, model } } : {}, routes: {} },
    "audio",
    [{ id: provider, adapter, settings: {} }],
  );
  const defaults = scriptedAdapter.defaultRoutes!;
  const range = audio.audioModel ?? audio.audioDuration;
  if (exact !== undefined) {
    const limits = { minDurationS: exact, maxDurationS: exact };
    if (audio.audioModel) audio.audioModel = { ...audio.audioModel, ...limits };
    else audio.audioDuration = limits;
  }
  scriptedAdapter.defaultRoutes = { ...defaults, audio };
  try {
    const file = await p.spec({ assetId: "sample", brief: "gentle wind", ...spec });
    const r = await cli([
      ...["stage", "--spec", file, "--profile", p.profilePath, "--bible", p.bible],
      ...["--runs", p.runs, "--candidates", "1", "--provider-script", script, "--json"],
      ...(dry ? ["--dry-run"] : []),
    ]);
    return { range, code: r.code, doc: JSON.parse(r.stdout), detail: r.stdout + r.stderr };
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
  for (const dry of [true, false])
    test(`${name} ${dry ? "dry run" : "stage"} refuses impossible lengths before spend`, async () => {
      const world = await project();
      const before = ledger();
      for (const [spec, asked, bound] of examples) {
        const r = await stage(world, provider, model, spec, dry);
        assert.deepEqual([r.code, r.doc.error?.code], [2, "invalid_input"], r.detail);
        if (provider !== "codex-sound") {
          const numbers = r.doc.error.message.match(/\d+(?:\.\d+)?/g) ?? [];
          for (const value of [asked, bound]) assert.ok(numbers.includes(String(value)), r.detail);
          assert.equal(asked < bound ? r.range?.minDurationS : r.range?.maxDurationS, bound);
          // A route accepting only the expected length also checks the planner's loop overlap.
          const exact = await stage(world, provider, model, spec, true, asked);
          assert.equal(exact.code, 0, exact.detail);
        }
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
    const world = await project(true, estimate);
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
