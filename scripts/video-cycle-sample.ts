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
 * `node scripts/video-cycle-sample.ts <out dir> [<route>:<character>:<action>]` (one run only). Needs AI_GATEWAY_API_KEY (and, behind a relay,
 * ASSETGROVE_GATEWAY_BASE_URL) and FFmpeg on PATH; without them it exits 2 before any call. Key
 * poses already in `<out dir>/<character>-key.png` are reused rather than paid for again.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withConfirmedSpend } from "../test/fixtures/clearance.ts";
import { digestOf } from "../src/confirm/records.ts";
import { videoDecodeToolIdentity } from "../src/animation/video-decode.ts";
import { Budget } from "../src/budget.ts";
import { Caller } from "../src/calls.ts";
import { VercelGateway } from "../src/gateway/vercel.ts";
import { decodeImage, encodePng } from "../src/image/raster.ts";
import { defaultRoutes } from "../src/routes.ts";
import { loadSettings } from "../src/settings.ts";
import { generateSheet } from "../src/sheet/generate.ts";
import { writeFamilies } from "../src/sheet/import.ts";
import { SliceError } from "../src/sheet/slice.ts";
import { generateVideoCycle } from "../src/sheet/video.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../src/types.ts";

const CHARACTERS = {
  pip: "a small round tin robot with a single antenna, stubby arms and two short legs, painted teal and cream",
  moss: "a small upright green frog-like gardener in a straw hat and brown overalls, walking on two legs",
} as const;
const ACTIONS = { walk: 8, idle: 6 } as const;
const PALETTE = ["#2f6f6a", "#e9e2c8", "#6b8f3a", "#8a5a2b", "#d9b44a", "#3a3a3a"];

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

async function main(cleared: (body: () => Promise<void>) => Promise<void>): Promise<void> {
  const out = process.argv[2];
  const ffmpeg = (() => {
    try {
      return realpathSync(execFileSync("which", ["ffmpeg"], { encoding: "utf8" }).trim());
    } catch {
      return undefined;
    }
  })();
  if (out === undefined || !process.env["AI_GATEWAY_API_KEY"] || ffmpeg === undefined) {
    console.error(
      "usage: node scripts/video-cycle-sample.ts <out dir>; needs AI_GATEWAY_API_KEY and ffmpeg",
    );
    process.exitCode = 2;
    return;
  }
  const dir = resolve(out);
  mkdirSync(join(dir, "bible"), { recursive: true });
  // Settings of this run alone: headless, the decode approved, nothing else allowed.
  const settingsPath = join(dir, "settings.json");
  process.env["ASSETGROVE_CONFIG"] = settingsPath;
  const decode = videoDecodeToolIdentity(ffmpeg, dir);
  writeFileSync(
    settingsPath,
    JSON.stringify({
      format: "assetgrove-settings/2",
      stateDir: join(dir, "state"),
      headless: { operator: "operator:video-cycle-sample" },
      audio: { ffmpeg },
      commands: { approved: [{ hash: decode.hash, kind: decode.kind, argv: decode.argv }] },
    }),
  );
  const gate = { settings: loadSettings() };
  await cleared(() => sample(dir, gate));
}

async function sample(
  dir: string,
  gate: { settings: ReturnType<typeof loadSettings> },
): Promise<void> {
  const provider = new VercelGateway({
    apiKey: process.env["AI_GATEWAY_API_KEY"],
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
  const routes = defaultRoutes;

  // The neutral key poses, drawn once.
  let keyPoseUsd = 0;
  for (const [name, description] of Object.entries(CHARACTERS)) {
    const path = join(dir, `${name}-key.png`);
    if (existsSync(path)) continue;
    const call = new Caller({ provider, budget: new Budget(1), routes });
    const image = await call.image(
      "still",
      `A single full-body character, ${description}, standing in a neutral side-facing three-quarter pose, feet on the ground, whole figure in frame, centred, on a plain flat light grey background. Flat painterly game sprite style, no text, no shadow.`,
      [],
    );
    keyPoseUsd += call.records.reduce((s, r) => s + (r.costUsd ?? 0), 0);
    await writeFile(path, encodePng(decodeImage(image.bytes)));
  }
  await writeFile(join(dir, "bible", "perspective.png"), await readFile(join(dir, "pip-key.png")));
  const bible: StyleBible = {
    version: "video-sample-1",
    referenceLicense: "NOASSERTION",
    palette: PALETTE,
    references: [{ path: "perspective.png", role: "perspective" }],
    perspective: "perspective.png",
    subjects: Object.fromEntries(
      Object.entries(CHARACTERS).map(([name, description]) => [name, { description }]),
    ),
  } as StyleBible;

  const runs: Array<Record<string, unknown>> = [];
  for (const route of ["sheet", "video"] as const) {
    for (const character of Object.keys(CHARACTERS)) {
      for (const [action, count] of Object.entries(ACTIONS)) {
        const spec: AssetSpec = {
          kind: "sprite-strip",
          assetId: character,
          subject: character,
          animationFamily: action,
          frames: { count },
          keyPose: `${character}-key.png`,
        } as AssetSpec;
        const options = {
          spec,
          specDir: dir,
          bible,
          bibleDir: join(dir, "bible"),
          profile,
          routes,
          provider,
          importsDir: join(dir, "imports"),
          capUsd: 2,
        };
        const only = process.argv[3];
        if (only !== undefined && only !== `${route}:${character}:${action}`) continue;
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
              families: [
                { name: action, frames, template: action, reason: "every frame in order" },
              ],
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
          // A refused slice is a strip that failed QA; its spend counts.
          row["passed"] = false;
          row["error"] = (error as Error).message.slice(0, 300);
          if (error instanceof SliceError) row["spentUsd"] = error.spentUsd;
        }
        runs.push(row);
        console.error(JSON.stringify(row));
      }
    }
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

// The operator's run is its confirmation: headless settings confirm the sample's spend.
const request = {
  command: "video-cycle-sample",
  what: "#821 sample",
  inputs: {},
  forecastUsd: 0,
  capUsd: 0,
};
await main(async (body) =>
  withConfirmedSpend(
    { kind: "spend", id: digestOf(request), summary: request.what, details: {}, body: request },
    { settings: loadSettings() },
    body,
  ),
);
