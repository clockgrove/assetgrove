/**
 * The live measurement behind the video route of animation cycles (#821), an operator run, never a
 * test. Two neutral characters (each key pose drawn once by the default `still` route from a
 * neutral description, never committed) are animated twice each, `walk` and `idle`, through the
 * contact-sheet route (`generateSheet`) and the video route (`generateVideoCycle`). Each import is
 * written with one confirmed family holding every frame in order (the grouping is not what is
 * measured), and the written family's animation QA decides whether the strip is accepted. Prints
 * one JSON object: per run its route, character, action, spend, QA verdict and failed checks; per
 * route the QA pass rate and the cost per accepted strip.
 *
 * `node scripts/video-cycle-sample.ts <out dir> [<route>:<character>:<action>]` (one run only). Needs VERCEL_AI_GATEWAY_API_KEY (and, behind a relay,
 * ASSETGROVE_GATEWAY_BASE_URL) and FFmpeg on PATH; without them it exits 2 before any call.
 *
 * Spend: every call reserves against the developer's own spend ledger (`spend.jsonl` in the
 * `stateDir` of the developer's settings, work item `video-cycle-sample`) under its caps, as real
 * checks reserve against theirs (test/real/budget.ts). The run is confirmed at its forecast (each
 * strip's planned calls and each key pose still to draw) under a total cap of RUN_CAP_USD per strip
 * plus the key poses; a forecast above what the ledger has left exits 3 before any call. An
 * interrupted sample resumes: key poses in `<out dir>/<character>-key.png` and strips already in
 * `<out dir>/runs.jsonl` are reused rather than paid for again.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withConfirmedSpend } from "../test/fixtures/clearance.ts";
import { digestOf } from "../src/confirm/records.ts";
import { videoDecodeToolIdentity } from "../src/animation/video-decode.ts";
import { Budget } from "../src/budget.ts";
import { Caller } from "../src/calls.ts";
import { currentRunScope, Journal, withRunScope } from "../src/runs/journal.ts";
import { VercelGateway } from "../src/gateway/vercel.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import { defaultRoutes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { generateSheet, planSheet } from "../src/sheet/generate.ts";
import { writeFamilies } from "../src/sheet/import.ts";
import { SliceError } from "../src/sheet/slice.ts";
import { ClipError, generateVideoCycle, planVideoCycle } from "../src/sheet/video.ts";
import { ledgerFor, SpendLedger } from "../src/spend.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../src/types.ts";

const CHARACTERS = {
  pip: "a small round tin robot with a single antenna, stubby arms and two short legs, painted teal and cream",
  moss: "a small upright green frog-like gardener in a straw hat and brown overalls, walking on two legs",
} as const;
const ACTIONS = { walk: 8, idle: 6 } as const;
/** Each strip's own cap, as `generate-sheet --cap` would give it. */
const RUN_CAP_USD = 2;
const WORK_ITEM = "video-cycle-sample";
const PALETTE = ["#2f6f6a", "#e9e2c8", "#6b8f3a", "#8a5a2b", "#d9b44a", "#3a3a3a"];
const routes = defaultRoutes;

const profile: TargetProfile = {
  name: "video-sample",
  license: "MIT",
  style: { alpha: { mode: "soft" }, color: { rule: "full" } },
  frames: { width: 96, height: 96, durationMs: 100 },
  layout: {
    media: "{{spec.assetId}}/{{spec.animationFamily}}.png",
    manifest: "{{spec.assetId}}/{{spec.animationFamily}}.json",
  },
  manifest: { review: { status: "pending" } },
  review: { path: "review.status", pending: "pending" },
} as TargetProfile;

interface Run {
  route: "sheet" | "video";
  character: string;
  action: string;
  spec: AssetSpec;
}

const runKey = (r: { route?: unknown; character?: unknown; action?: unknown }) =>
  `${String(r.route)}:${String(r.character)}:${String(r.action)}`;

/** The runs of this invocation, in order: every one, or the one named on the command line. */
function runsOf(only: string | undefined): Run[] {
  return (["sheet", "video"] as const).flatMap((route) =>
    Object.keys(CHARACTERS).flatMap((character) =>
      Object.entries(ACTIONS).flatMap(([action, count]) => {
        if (only !== undefined && only !== `${route}:${character}:${action}`) return [];
        const spec = {
          kind: "sprite-strip",
          assetId: character,
          subject: character,
          animationFamily: action,
          frames: { count },
          keyPose: `${character}-key.png`,
        } as AssetSpec;
        return [{ route, character, action, spec }];
      }),
    ),
  );
}

/** The strips an earlier, interrupted invocation already made, by run key. */
function doneRuns(dir: string): Map<string, Record<string, unknown>> {
  const path = join(dir, "runs.jsonl");
  if (!existsSync(path)) return new Map();
  const rows = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return new Map(rows.map((row) => [runKey(row), row]));
}

async function main(): Promise<void> {
  const out = process.argv[2];
  const ffmpeg = (() => {
    try {
      return realpathSync(execFileSync("which", ["ffmpeg"], { encoding: "utf8" }).trim());
    } catch {
      return undefined;
    }
  })();
  if (out === undefined || !process.env["VERCEL_AI_GATEWAY_API_KEY"] || ffmpeg === undefined) {
    console.error(
      "usage: node scripts/video-cycle-sample.ts <out dir>; needs VERCEL_AI_GATEWAY_API_KEY and ffmpeg",
    );
    process.exitCode = 2;
    return;
  }
  const dir = resolve(out);
  mkdirSync(join(dir, "bible"), { recursive: true });
  mkdirSync(join(dir, "config"), { recursive: true });
  // The developer's own ledger and caps: the sample's spend is counted with every other run's.
  const developer = loadSettings();
  const ledger = SpendLedger.fromSettings(developer, { workItem: WORK_ITEM });
  // Settings of this run: the developer's state directory and caps, headless, the decode approved.
  // In their own folder, since the families are written into the sample's folder, which a target
  // may not share with the settings.
  const settingsPath = join(dir, "config", "settings.json");
  process.env["ASSETGROVE_CONFIG"] = settingsPath;
  const decode = videoDecodeToolIdentity(ffmpeg, dir);
  writeFileSync(
    settingsPath,
    JSON.stringify({
      format: "assetgrove-settings/2",
      stateDir: developer.stateDir,
      caps: developer.caps,
      headless: { operator: "operator:video-cycle-sample" },
      audio: { ffmpeg },
      commands: { approved: [{ hash: decode.hash, kind: decode.kind, argv: decode.argv }] },
    }),
  );
  const gate = { settings: loadSettings() };

  const done = doneRuns(dir);
  const todo = runsOf(process.argv[3]).filter((r) => !done.has(runKey(r)));
  const poses = Object.keys(CHARACTERS).filter((c) => !existsSync(join(dir, `${c}-key.png`)));
  const stillUsd = routes["still"]!.estimatedCostUsd;
  const planned = (r: Run) =>
    (r.route === "video" ? planVideoCycle : planSheet)(r.spec, profile, routes).reduce(
      (sum, c) => sum + c.estimatedCostUsd,
      0,
    );
  const forecastUsd = poses.length * stillUsd + todo.reduce((sum, r) => sum + planned(r), 0);
  const capUsd = poses.length * stillUsd + todo.length * RUN_CAP_USD;
  const status = ledger.status();
  const over = status.limits.find((l) => forecastUsd > l.remainingUsd + 1e-9);
  if (over !== undefined) {
    console.error(
      `forecast $${forecastUsd.toFixed(4)} exceeds the $${over.remainingUsd.toFixed(4)} left under the ${over.limit} limit of ${status.ledger}`,
    );
    process.exitCode = 3;
    return;
  }
  // The operator's run is its confirmation, at the sample's forecast and total cap.
  const request = {
    command: "video-cycle-sample",
    what: `#821 sample: ${todo.length} strip(s), ${poses.length} key pose(s)`,
    inputs: { runs: todo.map(runKey), poses },
    forecastUsd,
    capUsd,
  };
  await withConfirmedSpend(
    { kind: "spend", id: digestOf(request), summary: request.what, details: {}, body: request },
    gate,
    // A journal in the sample's folder: a video job submitted before an interruption (a job stopped
    // at its deadline, say) is collected on the next invocation instead of paid for again.
    () =>
      withRunScope(
        { ...currentRunScope(), journal: new Journal(join(dir, "run"), "video-cycle-sample") },
        () => sample(dir, gate, ledger, todo, done),
      ),
  );
}

async function sample(
  dir: string,
  gate: { settings: ReturnType<typeof loadSettings> },
  ledger: SpendLedger,
  todo: Run[],
  done: Map<string, Record<string, unknown>>,
): Promise<void> {
  const provider = new VercelGateway({
    apiKey: process.env["VERCEL_AI_GATEWAY_API_KEY"],
    // The operator's key carries this sample's budget at the provider.
    billing: {
      adapter: "vercel-ai-gateway",
      providerId: "vercel-ai-gateway",
      paid: true,
      settle: "reported",
      reconcile: "lookup",
      limit: { kind: "key-budget", usd: 10 },
    },
    ...(process.env["ASSETGROVE_GATEWAY_BASE_URL"] && {
      baseURL: process.env["ASSETGROVE_GATEWAY_BASE_URL"],
    }),
  });

  // The neutral key poses, drawn once.
  let keyPoseUsd = 0;
  for (const [name, description] of Object.entries(CHARACTERS)) {
    const path = join(dir, `${name}-key.png`);
    if (existsSync(path)) continue;
    const budget = new Budget(1, ledgerFor(ledger, provider, undefined));
    const call = new Caller({ provider, budget, routes });
    const image = await call.image(
      "still",
      `A single full-body character, ${description}, standing in a neutral side-facing three-quarter pose, feet on the ground, whole figure in frame, centred, on a plain flat light grey background. Flat painterly game sprite style, no text, no shadow.`,
      [],
    );
    keyPoseUsd += call.records.reduce((s, r) => s + (r.costUsd ?? 0), 0);
    await writeFile(path, encodePng(decodeImage(image.bytes)));
  }
  await writeFile(join(dir, "bible", "perspective.png"), await readFile(join(dir, "pip-key.png")));
  // Each character's key pose is also its subject reference: the sheet route draws from it.
  for (const name of Object.keys(CHARACTERS)) {
    await writeFile(
      join(dir, "bible", `${name}.png`),
      await readFile(join(dir, `${name}-key.png`)),
    );
  }
  const bible: StyleBible = {
    version: "video-sample-1",
    referenceLicense: "NOASSERTION",
    palette: PALETTE,
    references: [
      { path: "perspective.png", role: "perspective" },
      ...Object.keys(CHARACTERS).map((name) => ({
        path: `${name}.png`,
        role: "character",
        subject: name,
      })),
    ],
    perspective: "perspective.png",
    subjects: Object.fromEntries(
      Object.entries(CHARACTERS).map(([name, description]) => [name, { description }]),
    ),
  } as StyleBible;

  const runs: Array<Record<string, unknown>> = [...done.values()];
  for (const { route, character, action, spec } of todo) {
    const options = {
      spec,
      specDir: dir,
      bible,
      bibleDir: join(dir, "bible"),
      profile,
      routes,
      provider,
      ledger,
      importsDir: join(dir, "imports"),
      capUsd: RUN_CAP_USD,
    };
    const row: Record<string, unknown> = { route, character, action };
    try {
      const made =
        route === "video"
          ? await generateVideoCycle({ ...options, decode: { gate, projectDir: dir } })
          : await generateSheet(options);
      row["spentUsd"] = made.spentUsd;
      const frames = made.record.frames.map((_, i) => i + 1);
      const written = await writeFamilies({
        importDir: made.importDir,
        grouping: {
          status: "confirmed",
          families: [{ name: action, frames, template: action, reason: "every frame in order" }],
          unassigned: [],
        },
        targetDir: join(dir, "target", route),
      });
      const family = written.families[0]!;
      row["importDir"] = made.importDir;
      row["passed"] = family.animation.passed;
      row["failed"] = family.animation.reasons.filter((r) => !r.passed).map((r) => r.check);
      if (route === "video") row["cycle"] = made.record.generation?.parameters["cycle"];
    } catch (error) {
      // Only a refused slice or clip is a strip that failed QA, its spend counted. Any other error
      // (a provider refusal, the cap, a job stopped at its deadline) is no QA outcome: it stops the
      // sample without a row, so the next invocation runs that strip again.
      if (!(error instanceof SliceError || error instanceof ClipError)) throw error;
      row["passed"] = false;
      row["error"] = error.message.slice(0, 300);
      row["spentUsd"] = error.spentUsd;
    }
    runs.push(row);
    // Each finished strip is kept, so an interrupted sample does not pay for it again.
    appendFileSync(join(dir, "runs.jsonl"), `${JSON.stringify(row)}\n`);
    console.error(JSON.stringify(row));
  }
  const summary = Object.fromEntries(
    (["sheet", "video"] as const).map((route) => {
      const mine = runs.filter((r) => r["route"] === route);
      const accepted = mine.filter((r) => r["passed"] === true).length;
      const spent = mine.reduce((s, r) => s + ((r["spentUsd"] as number | undefined) ?? 0), 0);
      return [
        route,
        {
          strips: mine.length,
          accepted,
          passRate: accepted / mine.length,
          spentUsd: spent,
          usdPerAcceptedStrip: accepted > 0 ? spent / accepted : null,
        },
      ];
    }),
  );
  console.log(JSON.stringify({ keyPoseUsd, runs, summary }, null, 2));
}

await main();
