/**
 * #1014's live run: #999's request (`scripts/edit-fit-bench.ts`) again, now that the default `edit`
 * route (Nano Banana 3 through the Vercel AI Gateway) takes a mask: `request-change` on a picked
 * 128x128 cut-out still under a profile of 128x128 frames, `--region "0%,0%,100%,40% : make the cap
 * red" --candidates 1`. The command runs as shipped, under its own spend confirmation, caps and
 * ledger; Pendulum's relay is reached through `bench-relay.ts`.
 *
 * Writes `bench/masked-edit/live/` (`MASKED_EDIT_LIVE_DIR` elsewhere): the picked still, the
 * candidate, its provenance, the run record, compare and contact sheets, and `results.json` with the
 * job, the mask sent, the candidate's `outsideChange` and reasons, how many pixels outside the
 * region differ from the still (alpha included), whether the transparency outside it is kept, and
 * the cost.
 */
import { readdirSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { requestChangeCommand } from "../src/commands/request-change.ts";
import { runCommand } from "../src/commands/runner.ts";
import { writeToTarget } from "../src/handoff.ts";
import { createRaster, decodePng, encodePng, setPixel, stripBounds } from "../src/image/raster.ts";
import { alphaThreshold } from "../src/style.ts";
import { PROFILE_PRESETS } from "../src/init.ts";
import { gitTarget } from "../test/fixtures/git.ts";
import { libraryProfile } from "../test/fixtures/library.ts";
import { readRun } from "../src/loop.ts";
import { DIGITAL_SOURCE_TYPES } from "../src/metadata.ts";
import { loadSettings } from "../src/settings.ts";
import type { AssetSpec, Provenance, TargetProfile } from "../src/types.ts";
import { ROOT } from "./best-vs-best-lib.ts";
import { benchGatewayURL } from "./bench-relay.ts";

const OUT = process.env["MASKED_EDIT_LIVE_DIR"] ?? join(ROOT, "bench/masked-edit/live");
/** The region asked: the top 40% of the still, as #991 and #999 asked it. */
const REGION_ROWS = Math.round(128 * 0.4);
const CAP_USD = 1;
const SIDE = 128;

/** A cut-out mushroom: a brown, shaded cap with pale spots over a cream stem, transparent around. */
function mushroom() {
  const r = createRaster(SIDE, SIDE);
  for (let y = 0; y < SIDE; y++)
    for (let x = 0; x < SIDE; x++) {
      const cap = ((x - 64) / 48) ** 2 + ((y - 46) / 30) ** 2 <= 1 && y <= 48;
      const stem = Math.abs(x - 64) <= 13 && y > 46 && y < 118;
      const outline = (cx: boolean, d: number) => cx && d > 0.86;
      if (cap) {
        const d = ((x - 64) / 48) ** 2 + ((y - 46) / 30) ** 2;
        const spot = (x - 48) ** 2 + (y - 30) ** 2 < 36 || (x - 78) ** 2 + (y - 26) ** 2 < 25;
        const shade = Math.round(40 * (y / 48));
        setPixel(
          r,
          x,
          y,
          outline(true, d)
            ? [50, 30, 20, 255]
            : spot
              ? [240, 230, 210, 255]
              : [150 - shade, 90 - shade, 50, 255],
        );
      } else if (stem) {
        const edge = Math.abs(x - 64) >= 12 || y >= 116;
        setPixel(r, x, y, edge ? [70, 55, 40, 255] : [225, 210, 180, 255]);
      }
    }
  return r;
}

/** The work directory exported records name: never the machine's own (a public repository). */
const SYNTHETIC_WORK = "/work/masked-edit-live";

async function main(): Promise<void> {
  const work = await mkdtemp(
    join(process.env["PENDULUM_STATE_DIR"] ?? join(ROOT, ".."), "masked-edit-live-"),
  );
  /** A run record copied into the public bench with the machine's work directory made synthetic. */
  const exportJson = async (from: string, to: string) =>
    writeFile(to, (await readFile(from, "utf8")).replaceAll(work, SYNTHETIC_WORK));
  const gateway = await benchGatewayURL();
  const { baseURL } = gateway;
  const settingsPath = join(work, "settings.json");
  await writeFile(
    settingsPath,
    `${JSON.stringify({
      format: "assetgrove-settings/2",
      stateDir: join(work, "state"),
      caps: { runUsd: CAP_USD, dailyUsd: CAP_USD, workItemUsd: CAP_USD },
      headless: { operator: "masked-edit-live" },
      // A sandbox's egress proxy, when one is set, is how the gateway is reached.
      environment: {
        allow: ["NODE_USE_ENV_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].filter(
          (name) => process.env[name] !== undefined,
        ),
      },
      providers: {
        "vercel-ai-gateway": {
          limit: { kind: "key-budget", usd: CAP_USD },
          ...(baseURL !== undefined && { baseURL }),
        },
      },
    })}\n`,
    { mode: 0o600 },
  );
  const target = gitTarget(join(work, "target"));
  // A library profile in the sprite-64 preset's style (soft alpha, full colour), 128x128 frames.
  const profile: TargetProfile = {
    ...libraryProfile(),
    style: PROFILE_PRESETS["sprite-64"]!().style!,
    frames: { width: SIDE, height: SIDE, maxEdge: 1024, durationMs: 250 },
  };
  const spec: AssetSpec = { kind: "still", assetId: "mushroom", subject: "a toadstool mushroom" };
  const still = encodePng(mushroom());
  // The picked still's record, as `stage` leaves one: its frame is the one `frame-count` checks.
  const provenance: Provenance = {
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    generator: "still",
    route: "synthetic",
    models: [],
    prompt: "a toadstool mushroom, drawn by the bench",
    parameters: { frame: { width: SIDE, height: SIDE }, frameCount: 1 },
    requestIds: [],
    referenceHashes: [],
    bibleVersion: "edit-fit-1",
    license: "NOASSERTION",
    providerTerms: [],
    startedAt: "2026-12-11T00:00:00.000Z",
    finishedAt: "2026-12-11T00:00:00.000Z",
    costUsd: 0,
    calls: [],
  };
  await writeToTarget({
    profile,
    spec,
    bibleVersion: "edit-fit-1",
    output: { bytes: still, mediaType: "image/png", extension: "png", fields: {} },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-12-11T00:00:01.000Z" },
    targetDir: target,
  });
  const runs = join(work, "runs");
  await mkdir(join(runs, "r1"), { recursive: true });
  await writeFile(
    join(runs, "r1", "run.json"),
    JSON.stringify({
      runId: "r1",
      createdAt: "2026-12-11T00:00:00.000Z",
      spec,
      specDir: target,
      profile,
      bibleVersion: "edit-fit-1",
      candidates: [{ id: "c1", fields: {}, provenance, mediaType: "image/png", extension: "png" }],
    }),
  );
  const env = { ...process.env, ASSETGROVE_CONFIG: settingsPath };
  process.env["ASSETGROVE_CONFIG"] = settingsPath;
  const settings = loadSettings({ env, cwd: target });
  process.chdir(target);
  const review = readdirSync(join(target, "assets")).find((f) => f.endsWith(".review.json"))!;
  const card = join(target, "assets", review.replace(/\.review\.json$/, ".md"));
  const outcome = await runCommand(
    requestChangeCommand,
    {
      address: card,
      region: ["0%,0%,100%,40% : make the cap red"],
      candidates: 1,
      runs,
    },
    { settings, log: (line) => console.error(line) },
  );
  await gateway.close();
  const dir = outcome.fields["runDir"] as string | undefined;
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "still.png"), still);
  const results: Record<string, unknown> = {
    command: 'request-change <card> --region "0%,0%,100%,40% : make the cap red" --candidates 1',
    profileFrames: { width: SIDE, height: SIDE },
    still: { width: SIDE, height: SIDE },
    exitCode: outcome.exitCode,
    ...(outcome.error && { error: outcome.error }),
  };
  if (dir !== undefined && outcome.exitCode === 0) {
    const run = await readRun(dir);
    const c = run.candidates[0];
    results["spentUsd"] = run.spentUsd;
    results["errors"] = run.errors;
    if (run.rejections) results["rejections"] = run.rejections;
    if (c) {
      const bytes = new Uint8Array(await readFile(join(dir, c.file)));
      const image = decodePng(bytes);
      const before = mushroom();
      let outsideDiffer = 0;
      let outsideTransparent = 0;
      let outsideTransparentBefore = 0;
      for (let y = REGION_ROWS; y < SIDE; y++)
        for (let x = 0; x < SIDE; x++) {
          const i = (y * SIDE + x) * 4;
          if ([0, 1, 2, 3].some((k) => image.data[i + k] !== before.data[i + k])) outsideDiffer++;
          if (image.data[i + 3] === 0) outsideTransparent++;
          if (before.data[i + 3] === 0) outsideTransparentBefore++;
        }
      results["job"] = outcome.fields["job"];
      results["candidate"] = {
        delivered: { width: image.width, height: image.height },
        mask: c.provenance.parameters["mask"],
        composite: c.provenance.parameters["composite"],
        outsideChange: (outcome.fields["candidates"] as Array<{ outsideChange?: number }>)[0]
          ?.outsideChange,
        pixelsOutsideRegion: SIDE * (SIDE - REGION_ROWS),
        pixelsOutsideRegionDiffering: outsideDiffer,
        transparentOutsideRegion: { before: outsideTransparentBefore, after: outsideTransparent },
        fit: c.provenance.parameters["fit"],
        models: c.provenance.models,
        route: c.provenance.route,
        costUsd: c.provenance.costUsd,
        requestIds: c.provenance.requestIds,
        reasons: c.reasons,
        transparentPixels: image.data.filter((v, i) => i % 4 === 3 && v === 0).length,
        // Inside the region, pixels transparent in the version that the delivered image made solid.
        madeSolidInsideRegion: Array.from({ length: SIDE * REGION_ROWS }).filter(
          (_v, k) => before.data[k * 4 + 3] === 0 && image.data[k * 4 + 3] === 255,
        ).length,
        // The staged bounds, and the delivered figure's own at the profile's alpha threshold.
        bounds: {
          staged: c.fields["bounds"],
          measured: stripBounds(
            image,
            { width: SIDE, height: SIDE },
            1,
            alphaThreshold(profile.style),
          ),
        },
      };
      await copyFile(join(dir, c.file), join(OUT, "c1.png"));
      await exportJson(join(dir, `${c.id}.provenance.json`), join(OUT, "c1.provenance.json"));
    }
    await exportJson(join(dir, "run.json"), join(OUT, "run.json")).catch(() => {});
    for (const file of ["compare.png", "contact.png"])
      await copyFile(join(dir, file), join(OUT, file)).catch(() => {});
  }
  await writeFile(join(OUT, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));
}

await main();
