/**
 * Re-judges the walk sheets of the Nano Banana 3 measurement (#867) with another decision model
 * (#870). No image is generated: every input is a file #867 committed under
 * `bench/nano-banana-3/fill-facings/{default,nano-banana-3}/`.
 *
 * For each committed run, a work directory is rebuilt from those files alone:
 *
 * - each import that wrote a family: its `import.json`, with the committed strip (whose sha256 the
 *   run recorded) as `preview/<family>.png`. #867 committed no frame crops from before background
 *   removal, so each frame's `source` is dropped and the holes check judges the strip's enclosed
 *   see-through areas, as it does on a library strip;
 * - the run's library: its committed strips, one card each, its profile and spec as the bench
 *   wrote them, and the character's bible with its identity lock on the committed turnaround.
 *
 * Then, through the product's own command, run in this process by the CLI runner:
 * `animation-qa --import` on each import, and `animation-qa --action walk --bible` on the library,
 * as #867's bench step 5 ran it. The judge is set through the developer settings as the route of
 * every decision animation QA makes: `flicker`, `holes`, `identity` and `motion-template`.
 *
 * Before any judge's verdict counts, each import's pixel checks must give the verdicts #867
 * recorded for its strip (`stripQa`); a difference stops the script. The profiles (the rebuild's
 * and each import record's) carry the walk template as #867 had it, before #912 measured the
 * footprint over both feet.
 *
 *   node scripts/rejudge-walk-sheets.ts --judge <model> [--work <dir>]
 *   node scripts/rejudge-walk-sheets.ts --no-vision [--work <dir>]
 *
 * `--judge` writes `bench/nano-banana-3/rejudge/<judge as a slug>/`: per arm and run
 * (`<arm>/<run>.json`), each check's verdict per import and across directions and every raw
 * decision (label, probability, model, request ID, cost; for the cross-direction decisions, as
 * `scripts/rejudge-walk-sheets-records.ts` completes them); in `judge.json`, the spend ledger's
 * settled calls. `--no-vision` makes no judge call: it checks the rebuild's pixel verdicts against
 * #867's and writes nothing else. It still needs the key, since each `animation-qa` run checks its
 * spec's text with the prompt policy.
 *
 * Needs VERCEL_AI_GATEWAY_API_KEY; AI_GATEWAY_BASE_URL, when set, is the gateway endpoint (a relay).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_TEMPLATES, templateFor } from "../src/animation/templates.ts";
import { REFUSED_VARIABLES } from "../src/env.ts";
import { MOTION_TEMPLATE_OPERATION } from "../src/routes.ts";
import { bibleMarkdown } from "../src/testing/samples.ts";
import { completeDecisions } from "./rejudge-walk-sheets-records.ts";
import { cli } from "../src/testing/cli.ts";
import type { TargetProfile } from "../src/types.ts";
import { requireFetched } from "./lfs-fetched.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BENCH = join(ROOT, "bench/nano-banana-3/fill-facings");
const OUT = join(ROOT, "bench/nano-banana-3/rejudge");
const ARMS = ["default", "nano-banana-3"] as const;
/** Every decision route animation QA uses. */
const DECISIONS = ["flicker", "holes", "identity", MOTION_TEMPLATE_OPERATION];
/**
 * The ceiling of each judge call. Neither new judge is in the gateway adapter's model table, so the
 * route sets its own; ten times today's judge's $0.001, so a higher price settles under it.
 */
const ESTIMATE_USD = 0.01;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const JUDGE = arg("--judge");
const NO_VISION = process.argv.includes("--no-vision");
if (!JUDGE && !NO_VISION) {
  console.error("give --judge <model>, such as google/gemini-decision-1, or --no-vision");
  process.exit(2);
}
requireFetched(BENCH);
const SLUG = JUDGE ? JUDGE.replace(/\W+/g, "-") : "no-vision";
const BASE = resolve(arg("--work") ?? join(tmpdir(), "rejudge"), SLUG);

/** The bench's characters (scripts/fill-facings-bench.ts), as their bibles were written. */
const CHARACTERS: Record<
  string,
  { description: string; sided: Array<{ feature: string; side: "left" | "right" }> }
> = {
  lamplighter: {
    description:
      "a short round lamplighter in a long green coat and a brown cap, holding a tall lantern pole in the right hand, a yellow satchel on the left hip",
    sided: [
      { feature: "lantern pole", side: "right" },
      { feature: "yellow satchel", side: "left" },
    ],
  },
  courier: {
    description:
      "a stout badger courier in a blue vest, a red mailbag hanging on the left hip and a black eye patch over the right eye",
    sided: [
      { feature: "red mailbag", side: "left" },
      { feature: "eye patch", side: "right" },
    ],
  },
};
const PALETTE = ["#2b2a33", "#3f7a4a", "#8a5a3a", "#e2c04a", "#c2452b", "#3a5a9a", "#f1e6cf"];

/**
 * The walk template #867 was judged by: #912 later measured the footprint over both feet
 * (`footprintBand`), which moves #867's `footprint-drift` verdicts, so the rebuild keeps the lowest
 * foot's.
 */
const { footprintBand: _, ...WALK_867 } = templateFor("walk", BUILTIN_TEMPLATES)!;

const profileOf = (set: string): TargetProfile => ({
  format: "assetgrove-target-profile/2",
  name: "fill-bench",
  license: "MIT",
  frames: { width: 128, height: 128, maxEdge: 1024, durationMs: 120 },
  layout: {
    media: "assets/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
    manifest: "assets/{{spec.assetId}}/{{spec.animationFamily}}.json",
  },
  manifest: { assetId: "{{spec.assetId}}", review: { status: "pending" } },
  review: { path: "review.status", pending: "pending" },
  animation: {
    facings: { set: set as "four" | "eight", actions: ["walk"] },
    templates: [WALK_867],
  },
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The judge's own settings: its ledger, its caps, a headless operator, the gateway, its routes. */
async function settings(): Promise<void> {
  const path = join(BASE, "config", "settings.json");
  await mkdir(dirname(path), { recursive: true });
  process.env["ASSETGROVE_CONFIG"] = path;
  const baseURL = process.env["AI_GATEWAY_BASE_URL"];
  const earlier = existsSync(path) ? JSON.parse(await readFile(path, "utf8")).spend : undefined;
  const provider = "vercel-ai-gateway";
  const file = {
    ...(earlier && { spend: earlier }),
    format: "assetgrove-settings/2",
    stateDir: join(BASE, "state"),
    caps: { runUsd: 3, dailyUsd: 12, workItemUsd: 12 },
    headless: { operator: "rejudge-walk-sheets" },
    environment: { allow: REFUSED_VARIABLES.filter((v) => process.env[v] !== undefined) },
    providers: {
      [provider]: { limit: { kind: "key-budget", usd: 12 }, ...(baseURL && { baseURL }) },
    },
    routes: JUDGE
      ? Object.fromEntries(
          DECISIONS.map((op) => [op, { provider, model: JUDGE, estimatedCostUsd: ESTIMATE_USD }]),
        )
      : {},
  };
  await writeFile(path, JSON.stringify(file, null, 2));
}

/**
 * A call that settled above its route's ceiling holds the ledger (`settle-above-ceiling`). The
 * gateway's own cost is recorded; the hold is acknowledged in the settings, and listed in the
 * results. Any other hold stops the script.
 */
const acknowledged: Array<Record<string, unknown>> = [];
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
  if (fresh.length === 0 || fresh.some((h) => h.reason !== "settle-above-ceiling")) return false;
  acknowledged.push(...fresh);
  file.spend = { acknowledgedHolds: [...known, ...fresh.map((h) => h.id)] };
  await writeFile(config, JSON.stringify(file, null, 2));
  return true;
}

async function run(
  args: string[],
  attempt = 1,
): Promise<{ code: number; out: Record<string, unknown> }> {
  const r = await cli([...args, ...(NO_VISION ? ["--no-vision"] : []), "--json"]);
  if (r.code === 3 && r.stdout.includes('"spend_hold"') && (await acknowledgeHolds()))
    return run(args, attempt);
  // The relay drops a call now and then (HTTP 502); the run resumes the calls already made.
  if (r.code === 4 && r.stdout.includes('"provider_error"') && attempt < 3)
    return run(args, attempt + 1);
  // 0 passed, 5 a check failed (or pending): both carry the report.
  if (r.code !== 0 && r.code !== 5)
    throw new Error(`${args.join(" ")} exited ${r.code}\n${r.stdout}\n${r.stderr}`);
  return { code: r.code, out: JSON.parse(r.stdout) as Record<string, unknown> };
}

interface Reason {
  check: string;
  passed: boolean;
  shadow?: boolean;
  source?: string;
  reason?: string;
  frames?: number[];
  facings?: string[];
}

interface Committed {
  file: string;
  character: string;
  set: string;
  repeat: number;
  turnaroundSha256: string;
  directions: Array<{
    facing: string;
    how: string;
    pass: number;
    written?: boolean;
    stripQa?: { passed: boolean; failing: string[] };
    stripSha256?: string;
  }>;
  across: { reasons: Reason[] };
}

/** The verdicts of one family's QA: each reason's, the strip's overall, and its decisions. */
function familyRecord(family: Record<string, unknown>) {
  const reasons = (family["reasons"] ?? []) as Reason[];
  return {
    passed: !reasons.some((r) => !r.passed && !r.shadow) && family["passed"] !== false,
    reasons: reasons.map(({ check, passed, shadow, source, frames, reason }) => ({
      check,
      passed,
      ...(shadow && { shadow }),
      ...(source && { source }),
      ...(frames && { frames }),
      ...(reason && { reason }),
    })),
    flicker: family["decisions"] ?? [],
    holes: family["holeDecisions"] ?? [],
  };
}

/** Rebuilds one committed run and runs animation QA on its imports and its library. */
async function rejudge(arm: string, file: string) {
  const committed = JSON.parse(await readFile(join(BENCH, arm, file), "utf8")) as Committed;
  const runDir = join(BENCH, arm, file.slice(0, -".json".length));
  const { character: id, set } = committed;
  const work = join(BASE, arm, file.slice(0, -".json".length));
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const profile = join(work, "profile.json");
  await writeFile(profile, JSON.stringify(profileOf(set)));
  const spec = join(work, "walk1.json");
  await writeFile(
    spec,
    JSON.stringify({
      kind: "sprite-strip",
      assetId: id,
      subject: id,
      action: "walk",
      template: "walk",
      frames: { count: 6 },
    }),
  );
  const byFacing = new Map(committed.directions.filter((d) => d.written).map((d) => [d.facing, d]));

  // Each import that wrote a family, with its committed strip as the family's preview.
  const imports = [];
  for (const name of (await readdir(join(runDir, "imports"))).sort()) {
    const recordPath = join(runDir, "imports", name, "import.json");
    if (!existsSync(recordPath)) continue;
    const record = JSON.parse(await readFile(recordPath, "utf8"));
    const families: string[] = [
      ...new Set<string>((record.written ?? []).flatMap((w: { families: string[] }) => w.families)),
    ];
    if (families.length === 0) continue;
    const dir = join(work, "imports", name);
    await mkdir(join(dir, "preview"), { recursive: true });
    for (const f of record.frames) delete f.source;
    // Import QA reads the record's own profile: it gets #867's walk template too.
    record.profile.animation = { ...record.profile.animation, templates: [WALK_867] };
    await writeFile(join(dir, "import.json"), JSON.stringify(record, null, 2));
    for (const family of families) {
      const strip = join(runDir, "strips", `${family}.png`);
      const facing = family.replace(/^walk-/, "");
      const d = byFacing.get(facing);
      if (!d || d.stripSha256 !== sha(new Uint8Array(await readFile(strip))))
        throw new Error(`${arm}/${file}: ${family}'s committed strip is not the one #867 wrote`);
      await copyFile(strip, join(dir, "preview", `${family}.png`));
    }
    const { code, out } = await run([
      ...["animation-qa", "--import", dir, "--out", join(dir, "qa")],
      ...["--spec", spec, "--subject", id],
    ]);
    const fams = (out["families"] ??
      (out["error"] as Record<string, unknown>)?.["families"] ??
      []) as Array<Record<string, unknown>>;
    for (const family of families) {
      const found = fams.find((f) => f["family"] === family);
      if (!found)
        throw new Error(
          `${arm}/${file}: no report for ${family} of ${name}\n${JSON.stringify(out)}`,
        );
      const rec = familyRecord(found);
      const facing = family.replace(/^walk-/, "");
      const d = byFacing.get(facing) as Committed["directions"][number];
      // The pixel checks are the inputs every judge shares: each must give #867's verdict.
      const pixelFailing = rec.reasons
        .filter((r) => !r.passed && !r.shadow && r.source !== "decision")
        .map((r) => r.check)
        .sort();
      const was = [...(d.stripQa?.failing ?? [])].sort();
      if (JSON.stringify(pixelFailing) !== JSON.stringify(was))
        throw new Error(
          `${arm}/${file} ${family}: pixel checks fail ${pixelFailing.join(", ") || "none"}, #867 recorded ${was.join(", ") || "none"}`,
        );
      imports.push({
        import: name,
        family,
        facing,
        how: d.how,
        pass: d.pass,
        exitCode: code,
        stripQa867: d.stripQa,
        ...rec,
        templateDecisions: out["templateDecisions"] ?? [],
      });
    }
  }

  // The run's library: its strips, one card each, and the bible with the identity lock.
  const assets = join(work, "game", "assets", id);
  await mkdir(assets, { recursive: true });
  for (const facing of byFacing.keys()) {
    await copyFile(
      join(runDir, "strips", `walk-${facing}.png`),
      join(assets, `walk-${facing}.png`),
    );
    await writeFile(
      join(assets, `${id}-walk-${facing}.md`),
      `---\nformat: assetgrove-card/1\ntype: Game Asset\ntitle: ${id} walk ${facing}\nkind: sprite-strip\nsubject: ${id}\nanimationFamily: walk-${facing}\naction: walk\nfacing: ${facing}\nresource: walk-${facing}.png\n---\n`,
    );
  }
  const bibleDir = join(work, "bible");
  await mkdir(bibleDir, { recursive: true });
  const turnaround = join(BENCH, "turnarounds", `${id}-turnaround.png`);
  if (sha(new Uint8Array(await readFile(turnaround))) !== committed.turnaroundSha256)
    throw new Error(`${arm}/${file}: the committed turnaround is not the run's`);
  await copyFile(turnaround, join(bibleDir, `${id}-turnaround.png`));
  const c = CHARACTERS[id] as (typeof CHARACTERS)[string];
  await writeFile(
    join(bibleDir, "BIBLE.md"),
    bibleMarkdown(
      {
        version: "fill-bench-1",
        referenceLicense: "NOASSERTION",
        palette: PALETTE,
        references: [{ path: `${id}-turnaround.png`, role: "perspective" }],
        perspective: `${id}-turnaround.png`,
        subjects: { [id]: { description: c.description } },
      },
      (b) => {
        b.identities = {
          [id]: {
            version: "1",
            approved: true,
            turnaround: `${id}-turnaround.png`,
            signatureFeatures: c.sided.map((s) => s.feature),
            proportions: "a short, sturdy figure about two heads tall",
            palette: PALETTE.slice(0, 4),
            sidedFeatures: c.sided,
          },
        };
      },
    ),
  );
  const qaOut = join(work, "qa");
  const action = await run([
    ...["animation-qa", "--target", join(work, "game"), "--subject", id, "--action", "walk"],
    ...[
      "--profile",
      profile,
      "--spec",
      spec,
      "--bible",
      join(bibleDir, "BIBLE.md"),
      "--out",
      qaOut,
    ],
  ]);
  const report = JSON.parse(await readFile(join(qaOut, `${id}-walk.directions.json`), "utf8"));
  const actionFamilies = (action.out["families"] ??
    (action.out["error"] as Record<string, unknown>)?.["families"] ??
    []) as Array<Record<string, unknown>>;
  return {
    arm,
    run: file.slice(0, -".json".length),
    character: id,
    set,
    repeat: committed.repeat,
    imports,
    action: {
      exitCode: action.code,
      strips: actionFamilies.map((f) => ({ family: f["family"], ...familyRecord(f) })),
      across: report.reasons as Reason[],
      across867: committed.across.reasons,
      flicker: report.decisions,
      identity: report.identity,
    },
  };
}

/** Every paid call of the judge's ledger, with the cost and request ID the gateway reported. */
async function ledgerCalls() {
  const ledger = join(BASE, "state", "spend.jsonl");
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

async function main() {
  await mkdir(BASE, { recursive: true });
  // The commands' run journals go in the judge's directory, not the caller's: a journaled run is
  // reused without writing its outputs again, so it must go when its run's files do.
  process.chdir(BASE);
  await settings();
  const runs = [];
  for (const arm of ARMS) {
    const files = (await readdir(join(BENCH, arm))).filter((f) => f.endsWith(".json")).sort();
    for (const file of files) {
      // A finished run is kept, so an interrupted re-judge does not pay for it again.
      const done = join(BASE, `${arm}-${file}`);
      if (existsSync(done)) {
        runs.push(JSON.parse(await readFile(done, "utf8")));
        continue;
      }
      console.error(`${arm} ${file}`);
      const r = await rejudge(arm, file);
      await writeFile(done, JSON.stringify(r, null, 2));
      runs.push(r);
    }
  }
  if (NO_VISION) {
    const n = runs.reduce((s, r) => s + r.imports.length, 0);
    console.log(`${n} imports: every pixel verdict is the one #867 recorded`);
    return;
  }
  const calls = await ledgerCalls();
  // The directions report omits some raw fields of its decisions; complete them from the ledger.
  completeDecisions(runs, calls);
  // Work-directory paths are written as `<work>`, as #867's results are.
  const write = (path: string, value: unknown) =>
    writeFile(path, `${JSON.stringify(value, null, 2)}\n`.replaceAll(BASE, "<work>"));
  const dir = join(OUT, SLUG);
  for (const arm of ARMS) await mkdir(join(dir, arm), { recursive: true });
  for (const r of runs) await write(join(dir, r.arm, `${r.run}.json`), r);
  const spend = {
    calls: calls.length,
    costUsd: calls.reduce((s, c) => s + (c.costUsd ?? 0), 0),
    unsettled: calls.filter((c) => c.costUsd === undefined).length,
  };
  await write(join(dir, "judge.json"), {
    judge: JUDGE,
    measuredAt: calls.at(-1)?.at,
    routes: DECISIONS,
    estimateUsd: ESTIMATE_USD,
    spend,
    acknowledgedHolds: acknowledged,
    calls,
  });
  console.log(JSON.stringify(spend));
}

await main();
