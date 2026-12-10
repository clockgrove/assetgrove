/**
 * The live measure of filling a character's direction set (#820). Two made-up, neutral characters,
 * each with one-sided features in its identity lock, each on a four- and an eight-direction set,
 * `REPEATS` times over. For each, through the product's own commands, run in this process by the
 * CLI runner:
 *
 * 1. its locked turnaround is drawn once (one `still` call) and written into the bible's identity
 *    lock, with its `sidedFeatures`;
 * 2. `fill-facings` fills the empty library's walk: north and south generated, one side of each
 *    mirrored pair generated and the other its mirror (the default), every candidate judged for
 *    handedness against the lock;
 * 3. each import is confirmed and written with `write-families`, except a mirror the handedness
 *    check flagged, which a developer would not write;
 * 4. `fill-facings` runs again for what is still missing: each flagged mirror listed in
 *    `generateFacings` (the override for an asymmetric character), and each direction whose sheet
 *    failed tried once more; its imports are written;
 * 5. `animation-qa --action` checks the whole set, every direction against the others.
 *
 * Per direction it records how it was filled, its handedness verdicts, its strip's QA and the
 * cross-direction reasons that name it; per paid call, the model, the request ID and the cost the
 * gateway reported, read from the spend ledger's settlements. `results.json` holds those and the
 * pass rates; images stay in the work directory, only their sha256 are committed.
 *
 *   node scripts/fill-facings-bench.ts [--work <dir>] [--rehearse] [--model <id>]
 *
 * `--model <id>` (#864) draws the direction sheets (`sheet`) on that model instead of the route's
 * default (scripts/sample-model.ts), set as the bench's settings `routes.sheet`. Both arms fill the
 * same locked turnarounds, drawn once on the default `still` route and kept in the work directory;
 * each arm's runs and its `results-<model as a slug>.json` are its own. Each run records its
 * wall-clock time; each call its route, which names its model.
 *
 * Needs AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 * `--rehearse` answers every call from a scripted provider instead, spends nothing and writes no
 * results but into the work directory: a check of the bench's own steps before a paid run.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scriptIdentity, writeApproval } from "../src/approvals.ts";
import { Budget } from "../src/budget.ts";
import { Caller } from "../src/calls.ts";
import { digestOf } from "../src/confirm/records.ts";
import { VercelGateway } from "../src/gateway/vercel.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import { REFUSED_VARIABLES } from "../src/env.ts";
import { defaultRoutes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { ledgerFor, SpendLedger } from "../src/spend.ts";
import { syntheticSheet } from "../test/fixtures/sheet.ts";
import { withConfirmedSpend } from "../test/fixtures/clearance.ts";
import { bibleMarkdown } from "../src/testing/samples.ts";
import { cli } from "../src/testing/cli.ts";
import { armSettings, armSuffix, takeModel } from "./sample-model.ts";
import type { TargetProfile } from "../src/types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { model: MODEL } = takeModel(process.argv);
/** An arm's own file and directory names: none for the defaults. */
const ARM = armSuffix(MODEL);
const RESULTS = join(ROOT, `bench/fill-facings/results${ARM}.json`);
const REHEARSE = process.argv.includes("--rehearse");
/** Six frames fill the sheet route's 3 × 2 grid; with four, the model drew a fifth figure. */
const FRAMES = 6;
/** Each character and set is filled this many times over, each from an empty library. */
const REPEATS = 2;
// A rehearsal reaches no provider: the prompt-policy check, too, then runs without its model.
if (REHEARSE) delete process.env["AI_GATEWAY_API_KEY"];

type FacingSet = "four" | "eight";
const SETS: FacingSet[] = ["four", "eight"];

interface Character {
  id: string;
  description: string;
  sided: Array<{ feature: string; side: "left" | "right" }>;
}

const CHARACTERS: Character[] = [
  {
    id: "lamplighter",
    description:
      "a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole in the right hand, a yellow satchel on the left hip",
    sided: [
      { feature: "lantern pole", side: "right" },
      { feature: "yellow satchel", side: "left" },
    ],
  },
  {
    id: "courier",
    description:
      "a stout badger courier in a blue vest, a red mailbag hanging on the left hip and a black eye patch over the right eye",
    sided: [
      { feature: "red mailbag", side: "left" },
      { feature: "eye patch", side: "right" },
    ],
  },
];

const PALETTE = ["#2b2a33", "#3f7a4a", "#8a5a3a", "#e2c04a", "#c2452b", "#3a5a9a", "#f1e6cf"];

function workDir(): string {
  const i = process.argv.indexOf("--work");
  const base =
    i > 0 && process.argv[i + 1] ? (process.argv[i + 1] as string) : join(tmpdir(), "fill-bench");
  return REHEARSE ? `${base}-rehearse` : base;
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The holds the bench acknowledged, each a call that settled a little above its route's estimate. */
const acknowledged: Array<Record<string, unknown>> = [];

/**
 * A spend hold for a call that settled above its route's estimate (`settle-above-ceiling`: the
 * gateway's own cost, under a cent over) is acknowledged in the bench's settings and recorded in
 * its results; any other hold stops the bench. A `--model` arm also takes a gap under the estimate
 * again (a Gemini image call's output tokens run past its estimate, #867).
 */
async function acknowledgeHolds(): Promise<boolean> {
  const config = process.env["ASSETGROVE_CONFIG"] as string;
  const file = JSON.parse(await readFile(config, "utf8"));
  const state = join(file.stateDir, "holds.jsonl");
  const known: string[] = file.spend?.acknowledgedHolds ?? [];
  const holds = existsSync(state)
    ? (await readFile(state, "utf8"))
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  const fresh = holds.filter((h) => !known.includes(h.id));
  if (
    fresh.length === 0 ||
    fresh.some(
      (h) =>
        h.reason !== "settle-above-ceiling" ||
        !(h.gapUsd < (MODEL ? Math.max(0.01, h.ledgerUsd) : 0.01)),
    )
  )
    return false;
  acknowledged.push(...fresh);
  file.spend = { acknowledgedHolds: [...known, ...fresh.map((h) => h.id)] };
  await writeFile(config, JSON.stringify(file, null, 2));
  return true;
}

/** Runs one command line; any exit but the allowed ones stops the bench with its output. */
async function run(args: string[], allowed = [0]): Promise<Record<string, unknown>> {
  const r = await cli([...args, "--json"]);
  if (r.code === 3 && r.stdout.includes('"spend_hold"') && (await acknowledgeHolds()))
    return run(args, allowed);
  if (!allowed.includes(r.code))
    throw new Error(`${args[0]} exited ${r.code}\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

/** The scripted provider of a rehearsal: a sheet of the spec's figures, its grouping and passing decisions. */
const REHEARSAL_SCRIPT = `import { syntheticSheet } from ${JSON.stringify(join(ROOT, "test/fixtures/sheet.ts"))};
const png = syntheticSheet({ families: [{ name: "walk", count: ${FRAMES}, facing: 1, walk: true }] }).png;
export default {
  image: () => ({ images: [{ mediaType: "image/png", bytes: png }] }),
  vision: () => ({ text: JSON.stringify({ families: [{ name: "walk", frames: [1, 2, 3, 4, 5, 6] }] }) }),
  decide: (r) =>
    r.question.type === "choice"
      ? { answer: { type: "choice", choice: r.prompt.includes("west") ? "left" : "right" } }
      : r.question.type === "boolean"
        ? { answer: { type: "boolean", probability: 0.1 } }
        : { answer: { type: "score", score: 4 }, confidence: 0.9 },
};
`;

/** Developer settings of the bench's own: its ledger, its caps, a headless operator, the gateway. */
async function settings(dir: string): Promise<string[]> {
  const config = join(dir, "config");
  await mkdir(config, { recursive: true });
  const path = join(config, "settings.json");
  process.env["ASSETGROVE_CONFIG"] = path;
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  // A restarted bench keeps the holds it already acknowledged, so it never records them twice.
  const earlier = existsSync(path) ? JSON.parse(await readFile(path, "utf8")).spend : undefined;
  const file: Record<string, unknown> = {
    ...(earlier && { spend: earlier }),
    format: "assetgrove-settings/2",
    stateDir: join(dir, "state"),
    caps: { runUsd: 3, dailyUsd: 12, workItemUsd: 12 },
    headless: { operator: "fill-facings-bench" },
    // The machine's proxy, when one is set, carries the gateway calls.
    environment: { allow: REFUSED_VARIABLES.filter((v) => process.env[v] !== undefined) },
    // A rehearsal's only provider is the scripted one, so every route is its.
    providers: REHEARSE
      ? { scripted: { limit: { kind: "prepaid", usd: 100 } } }
      : {
          "vercel-ai-gateway": {
            limit: { kind: "key-budget", usd: 12 },
            ...(baseURL && { baseURL }),
          },
        },
    // The arm's model, on the sheets this bench measures; none for the defaults.
    routes: armSettings(
      MODEL,
      ["sheet"],
      defaultRoutes,
      REHEARSE ? "scripted" : "vercel-ai-gateway",
    ),
  };
  if (!REHEARSE) {
    await writeFile(path, JSON.stringify(file, null, 2));
    return [];
  }
  const script = join(dir, "script.mjs");
  await writeFile(script, REHEARSAL_SCRIPT);
  const identity = scriptIdentity(script);
  await writeApproval(config, identity, "terminal");
  const { hash, kind, argv, cwd } = identity;
  file["commands"] = { approved: [{ hash, kind, argv, cwd }] };
  await writeFile(path, JSON.stringify(file, null, 2));
  return ["--provider-script", script];
}

/**
 * The character's turnaround, the lock's approved view sheet: one `still` call through the
 * gateway, reserved on the bench's ledger (a rehearsal draws a synthetic one instead).
 */
async function turnaround(c: Character, dir: string): Promise<string> {
  const path = join(dir, "bible", `${c.id}-turnaround.png`);
  if (existsSync(path)) return path;
  if (REHEARSE) {
    const sheet = syntheticSheet({
      families: [{ name: "views", count: 4, facing: 1, walk: false }],
    });
    await writeFile(path, sheet.png);
    return path;
  }
  const settings = loadSettings();
  const ledger = SpendLedger.fromSettings(settings, { workItem: "fill-facings-bench" });
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const provider = new VercelGateway({
    apiKey: process.env["AI_GATEWAY_API_KEY"],
    billing: {
      adapter: "vercel-ai-gateway",
      providerId: "vercel-ai-gateway",
      paid: true,
      settle: "reported",
      reconcile: "lookup",
      limit: { kind: "key-budget", usd: 12 },
    },
    ...(baseURL && { baseURL }),
  });
  const prompt = `A character turnaround sheet of ${c.description}: four full-body views side by side (front, three-quarter, side, back), the same figure in each, standing, on a plain light grey background. Flat-shaded game sprite style, no text.`;
  const request = {
    command: "fill-facings-bench",
    what: `${c.id} turnaround`,
    inputs: { prompt },
    forecastUsd: defaultRoutes.still.estimatedCostUsd,
    capUsd: 1,
  };
  const image = await withConfirmedSpend(
    { kind: "spend", id: digestOf(request), summary: request.what, details: {}, body: request },
    { settings },
    () => {
      const budget = new Budget(1, ledgerFor(ledger, provider, undefined));
      return new Caller({ provider, budget, routes: defaultRoutes }).image("still", prompt, []);
    },
  );
  await writeFile(path, encodePng(decodeImage(image.bytes)));
  return path;
}

async function writeBible(c: Character, dir: string, lock: boolean) {
  await mkdir(join(dir, "bible"), { recursive: true });
  const md = bibleMarkdown(
    {
      version: "fill-bench-1",
      referenceLicense: "NOASSERTION",
      palette: PALETTE,
      // The turnaround's front three-quarter view shows the camera angle the sheets are drawn at.
      references: [{ path: `${c.id}-turnaround.png`, role: "perspective" }],
      perspective: `${c.id}-turnaround.png`,
      subjects: { [c.id]: { description: c.description } },
    },
    (b) => {
      if (!lock) return;
      b.identities = {
        [c.id]: {
          version: "1",
          approved: true,
          turnaround: `${c.id}-turnaround.png`,
          signatureFeatures: c.sided.map((s) => s.feature),
          proportions: "a short, sturdy figure about two heads tall",
          palette: PALETTE.slice(0, 4),
          sidedFeatures: c.sided,
        },
      };
    },
  );
  await writeFile(join(dir, "bible", "BIBLE.md"), md);
}

const profileOf = (set: FacingSet): TargetProfile => ({
  format: "assetgrove-target-profile/1",
  name: "fill-bench",
  license: "MIT",
  frames: { width: 128, height: 128, maxEdge: 1024, durationMs: 120 },
  layout: {
    media: "assets/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
    manifest: "assets/{{spec.assetId}}/{{spec.animationFamily}}.json",
  },
  manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
  review: { path: "review.status", pending: "pending" },
  animation: { facings: { set, actions: ["walk"] } },
});

/** Whether the handedness check put a one-sided feature on the wrong side (advisory or not). */
const flagged = (d: Direction) =>
  Array.isArray(d.handedness) &&
  (d.handedness as Array<{ passed: boolean }>).some((r) => !r.passed);

interface Direction {
  facing: string;
  how: string;
  pass: 1 | 2;
  handedness?: unknown;
  failed?: string;
  written?: boolean;
  stripQa?: { passed: boolean; failing: string[] };
  stripSha256?: string;
  writeError?: string;
}

/** Confirms and writes each import of a fill; returns the directions it reports. */
async function fillAndWrite(
  c: Character,
  dir: string,
  provider: string[],
  pass: 1 | 2,
  generate?: string[],
): Promise<Direction[]> {
  const files = {
    target: join(dir, "game"),
    spec: join(dir, `walk${pass}.json`),
    bible: join(dirname(dir), "bible", "BIBLE.md"),
    profile: join(dir, "profile.json"),
  };
  await writeFile(
    files.spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: c.id,
      subject: c.id,
      action: "walk",
      template: "walk",
      frames: { count: FRAMES },
      ...(generate && { generateFacings: generate }),
    }),
  );
  const out = await run(
    [
      ...["fill-facings", "--target", files.target, "--spec", files.spec, "--bible", files.bible],
      ...[
        "--profile",
        files.profile,
        "--imports",
        join(dir, "imports"),
        "--runs",
        join(dir, "runs"),
      ],
      ...provider,
    ],
    [0, 5],
  );
  const imports = (out["imports"] ?? []) as Array<Record<string, unknown>>;
  const directions: Direction[] = imports.map((i) => ({
    facing: i["facing"] as string,
    how: i["how"] as string,
    pass,
    ...(i["handedness"] !== undefined && { handedness: i["handedness"] }),
    ...(typeof i["failed"] === "string" && { failed: i["failed"] }),
  }));
  // One write per import: a generated direction's carries its mirror as a mirrorOf family, which
  // is dropped when the mirror was flagged.
  const byImport = new Map<string, Direction[]>();
  imports.forEach((i, n) => {
    if (typeof i["importDir"] !== "string" || i["failed"] !== undefined) return;
    byImport.set(i["importDir"], [
      ...(byImport.get(i["importDir"]) ?? []),
      directions[n] as Direction,
    ]);
  });
  for (const [importDir, ds] of byImport) {
    const keep = ds.filter((d) => !(d.how === "mirror" && flagged(d)));
    if (keep.length === 0) continue;
    const grouping = JSON.parse(await readFile(join(importDir, "grouping.json"), "utf8"));
    grouping.status = "confirmed";
    // As a person confirming it would: the generated direction's own family is named for its
    // facing (the grouping model names families as it sees them), and its mirror points at it.
    const own = ds.find((d) => d.how !== "mirror");
    type Family = {
      name: string;
      frames?: number[];
      facing?: string;
      mirrorOf?: string;
      action?: string;
    };
    const families = grouping.families as Family[];
    if (own) {
      const mine = families.filter((f) => f.mirrorOf === undefined);
      const first =
        mine.find((f) => f.name === `walk-${own.facing}`) ??
        mine.find((f) => f.facing === own.facing) ??
        mine[0];
      for (const f of mine)
        if (f !== first)
          grouping.unassigned = [...(grouping.unassigned ?? []), ...(f.frames ?? [])];
      const from = first?.name;
      if (first)
        Object.assign(first, { name: `walk-${own.facing}`, action: "walk", facing: own.facing });
      for (const f of families) if (f.mirrorOf === from) f.mirrorOf = `walk-${own.facing}`;
    }
    grouping.families = families.filter(
      (f) =>
        (f.mirrorOf === undefined && (own === undefined || f.name === `walk-${own.facing}`)) ||
        (f.mirrorOf !== undefined &&
          (own === undefined || f.mirrorOf === `walk-${own.facing}`) &&
          keep.some((d) => d.facing === f.facing)),
    );
    const path = join(importDir, "grouping.confirmed.json");
    await writeFile(path, JSON.stringify(grouping, null, 2));
    const written = await run(
      ["write-families", "--import", importDir, "--target", files.target, "--grouping", path],
      [0, 2, 5],
    );
    // A write refused as a whole (exit 2) leaves its directions unwritten, with the refusal kept.
    const refused = (written["error"] as { message?: string } | undefined)?.message;
    if (refused) for (const d of keep) d.writeError = refused;
    for (const f of (written["families"] ?? []) as Array<Record<string, unknown>>) {
      const d = keep.find((k) => `walk-${k.facing}` === f["name"] || k.facing === f["facing"]);
      if (!d) continue;
      const animation = f["animation"] as {
        passed: boolean;
        reasons: Array<{ check: string; passed: boolean }>;
      };
      d.written = true;
      d.stripQa = {
        passed: animation.passed,
        failing: animation.reasons.filter((r) => !r.passed).map((r) => r.check),
      };
      const media = (f["result"] as { mediaPath?: string } | undefined)?.mediaPath;
      if (media) d.stripSha256 = sha(new Uint8Array(await readFile(media)));
    }
  }
  return directions;
}

/** One character on one facing set: `<work>/<character>/<set>`, beside the character's bible. */
async function measure(
  c: Character,
  set: FacingSet,
  repeat: number,
  base: string,
  provider: string[],
) {
  const home = join(base, c.id);
  const dir = join(home, `${set}-${repeat}${ARM}`);
  const bible = join(home, "bible", "BIBLE.md");
  // A fresh library each time; the runs go too, so no earlier run's report is replayed.
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, "game"), { recursive: true });
  const profile = profileOf(set);
  await writeFile(join(dir, "profile.json"), JSON.stringify(profile));
  await writeBible(c, home, false);
  const turn = await turnaround(c, home);
  await writeBible(c, home, true);
  const first = await fillAndWrite(c, dir, provider, 1);
  const flaggedMirrors = first.filter((d) => d.how === "mirror" && flagged(d)).map((d) => d.facing);
  // The second pass fills what the first left: the flagged mirrors, generated now, and any
  // direction whose sheet failed (or whose mirror source did), tried once more.
  const second = first.some((d) => !d.written)
    ? await fillAndWrite(
        c,
        dir,
        provider,
        2,
        flaggedMirrors.length > 0 ? flaggedMirrors : undefined,
      )
    : [];
  const out = join(dir, "qa");
  const qa = await run(
    [
      ...["animation-qa", "--target", join(dir, "game"), "--subject", c.id, "--action", "walk"],
      ...["--profile", join(dir, "profile.json"), "--spec", join(dir, "walk1.json")],
      ...["--bible", bible, "--out", out, "--runs", join(dir, "runs")],
      ...provider,
    ],
    [0, 5],
  );
  const report = JSON.parse(await readFile(join(out, `${c.id}-walk.directions.json`), "utf8"));
  return {
    character: c.id,
    set,
    repeat,
    turnaroundSha256: sha(new Uint8Array(await readFile(turn))),
    directions: [...first, ...second],
    across: {
      exitCode: (qa["exitCode"] as number | undefined) ?? 0,
      reasons: report.reasons as Array<{
        check: string;
        passed: boolean;
        facings?: string[];
        shadow?: boolean;
      }>,
      identity: report.identity,
      skipped: report.skipped,
    },
  };
}

/** Every paid call of the bench's ledger, with the cost and request ID the gateway reported. */
async function vendorCalls(base: string) {
  const ledger = join(base, "state", "spend.jsonl");
  if (!existsSync(ledger)) return [];
  const lines = (await readFile(ledger, "utf8"))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const settled = new Map(lines.filter((l) => l.op === "settle").map((l) => [l.id, l]));
  return lines
    .filter((l) => l.op === "reserve")
    .map((l) => ({
      route: l.route,
      at: l.at,
      requestId: settled.get(l.id)?.requestId,
      costUsd: settled.get(l.id)?.costUsd,
      estimateUsd: l.amountUsd,
    }));
}

type Run = Awaited<ReturnType<typeof measure>>;

interface Rate {
  candidates: number;
  generated: number;
  mirrored: number;
  handednessPassed: number;
  written: number;
  stripPassed: number;
  acrossPassed: number;
}

/**
 * Per set and facing, over every character: each candidate made (both passes) and how it was
 * filled, how many passed the handedness check, and of the directions written (the set's final
 * ones) how many passed their strip's QA and every cross-direction check naming them (deterministic
 * and advisory alike).
 */
function rates(runs: Run[]) {
  const rows: Record<string, Record<string, Rate>> = {};
  for (const r of runs) {
    for (const d of r.directions) {
      const row = ((rows[r.set] ??= {})[d.facing] ??= {
        candidates: 0,
        generated: 0,
        mirrored: 0,
        handednessPassed: 0,
        written: 0,
        stripPassed: 0,
        acrossPassed: 0,
      });
      row.candidates++;
      if (d.how === "mirror") row.mirrored++;
      else row.generated++;
      if (Array.isArray(d.handedness) && !flagged(d)) row.handednessPassed++;
      if (!d.written) continue;
      row.written++;
      if (d.stripQa?.passed) row.stripPassed++;
      if (!r.across.reasons.some((x) => !x.passed && x.facings?.includes(d.facing)))
        row.acrossPassed++;
    }
  }
  return rows;
}

async function main() {
  const base = workDir();
  await mkdir(base, { recursive: true });
  const provider = await settings(base);
  const runs: Array<
    Run & { calls: Awaited<ReturnType<typeof vendorCalls>>; acknowledgedHolds?: unknown[] }
  > = [];
  for (const c of CHARACTERS)
    for (const set of SETS)
      for (let repeat = 1; repeat <= REPEATS; repeat++) {
        // A finished run is kept, so an interrupted bench does not pay for it again.
        const done = join(base, `${c.id}-${set}-${repeat}${ARM}.json`);
        if (existsSync(done)) {
          runs.push(JSON.parse(await readFile(done, "utf8")));
          continue;
        }
        console.error(`${c.id}, ${set} directions, repeat ${repeat}`);
        const before = (await vendorCalls(base)).length;
        const started = performance.now();
        const measured = await measure(c, set, repeat, base, provider);
        const ms = Math.round(performance.now() - started);
        const calls = (await vendorCalls(base)).slice(before);
        // A run keeps the holds acknowledged during it, so runs resumed from their files keep theirs.
        const row = { ...measured, ms, calls, acknowledgedHolds: acknowledged.splice(0) };
        await writeFile(done, JSON.stringify(row, null, 2));
        runs.push(row);
      }
  const calls = runs.flatMap((r) => r.calls);
  const summary = {
    perDirection: rates(runs),
    calls: calls.length,
    vendorCostUsd: calls.reduce((s, c) => s + (c.costUsd ?? 0), 0),
    unsettled: calls.filter((c) => c.costUsd === undefined).length,
    byRoute: Object.fromEntries(
      [...new Set(calls.map((c) => c.route))].map((route) => {
        const of = calls.filter((c) => c.route === route);
        return [route, { calls: of.length, costUsd: of.reduce((s, c) => s + (c.costUsd ?? 0), 0) }];
      }),
    ),
  };
  const doc = {
    measuredAt: new Date().toISOString(),
    method: {
      sheetModel: MODEL ?? defaultRoutes.sheet.model,
      frames: FRAMES,
      repeats: REPEATS,
      action: "walk",
      sets: SETS,
      characters: CHARACTERS,
    },
    summary,
    // One record per hold, should a run's file repeat one an earlier run already holds.
    acknowledgedHolds: [
      ...new Map(
        runs
          .flatMap((r) => (r.acknowledgedHolds ?? []) as Array<{ id: string }>)
          .map((h) => [h.id, h]),
      ).values(),
    ],
    runs,
  };
  console.log(JSON.stringify(summary, null, 2));
  // A rehearsal's results stay in its work directory.
  const path = REHEARSE ? join(base, `results${ARM}.json`) : RESULTS;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(doc, null, 2)}\n`);
}

await main();
