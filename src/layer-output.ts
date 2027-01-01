import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fit } from "./contact.ts";
import { InputError } from "./errors.ts";
import { plannedMedia } from "./handoff.ts";
import { drawText } from "./image/digits.ts";
import type { buildLayers, LayerPiece } from "./image/layers.ts";
import { createRaster, encodePng, type Raster } from "./image/raster.ts";
import { writeRun, type StagedCandidate } from "./loop.ts";
import { embedDigitalSourceType } from "./metadata.ts";
import { overContrast } from "./postprocess.ts";
import { sha256 } from "./request.ts";
import type { WorkPlan } from "./runs/plan.ts";
import { blit } from "./sheet/import.ts";
import type { AssetSpec, Provenance, TargetProfile } from "./types.ts";

function png(image: Raster, provenance: Provenance) {
  return embedDigitalSourceType(encodePng(image), "image/png", provenance.digitalSourceType!, {
    models: provenance.models,
  });
}

export async function reviewLayers(
  dir: string,
  approved: Raster,
  background: Raster,
  result: ReturnType<typeof buildLayers>,
  provenance: Provenance,
) {
  const path = join(dir, "review.png");
  const columns = 3,
    edge = 448;
  const sheet = createRaster(
    columns * edge,
    Math.ceil((3 + result.pieces.length) / columns) * (edge + 24),
  );
  sheet.data.fill(255);
  function tile(i: number, label: string, image: Raster, contrast = false) {
    const x = (i % columns) * edge,
      y = Math.floor(i / columns) * (edge + 24);
    drawText(sheet, label.slice(0, 54), x + 8, y + 6, 2, [20, 20, 20, 255]);
    const reduced = fit(image, edge - 12, true);
    blit(
      sheet,
      contrast ? overContrast(reduced).image : reduced,
      x + Math.floor((edge - reduced.width) / 2),
      y + 24 + Math.floor((edge - reduced.height) / 2),
    );
  }
  tile(0, "Approved", approved);
  tile(1, "Background", background);
  tile(2, "Rebuilt", result.rebuilt);
  result.pieces.forEach((piece, i) =>
    tile(i + 3, piece.depth + 1 + " " + piece.name, piece.image, true),
  );
  await Promise.all([
    writeFile(path, png(sheet, provenance)),
    writeFile(path + ".provenance.json", JSON.stringify(provenance, null, 2)),
  ]);
  return path;
}

// A single candidate makes the entire set indivisible even outside the batch picker.
export async function stageLayers(
  work: WorkPlan,
  profile: { value: TargetProfile; dir: string },
  spec: AssetSpec,
  target: string,
  background: Raster,
  pieces: LayerPiece[],
  provenance: Provenance,
) {
  const { runDir } = work;
  const { width, height } = background;
  const id = spec.assetId;
  const bytes = png(background, provenance);
  const sidecars: NonNullable<StagedCandidate["sidecars"]> = [];
  const candidate: StagedCandidate = {
    id: "c1",
    file: "background.png",
    mediaType: "image/png",
    extension: "png",
    sha256: sha256(bytes),
    reasons: [
      {
        check: "layer-scene",
        passed: true,
        source: "deterministic",
        reason: "Scene reconstructed within tolerance",
      },
    ],
    fields: { frames: { width, height, count: 1 } },
    sidecars,
    provenance,
    artifacts: ["review.png"],
  };
  const run = { runId: basename(runDir), spec, bibleVersion: provenance.bibleVersion };
  const media = plannedMedia(profile.value, run, candidate, target);
  if (!media) throw new InputError("The target must give the background a predictable media name");
  const writes: Promise<void>[] = [];
  function add(field: string, data: Uint8Array, json = false) {
    const name = id + "-" + field + (json ? ".json" : ".png");
    sidecars.push({
      name,
      file: name,
      field: "scene." + field,
      sha256: sha256(data),
      mediaType: json ? "application/json" : "image/png",
    });
    writes.push(writeFile(join(runDir, name), data));
    return name;
  }
  const scene = {
    width,
    height,
    background: basename(media),
    pieces: pieces.map(({ image, shadow, ...placement }) => ({
      ...placement,
      file: add("piece" + placement.depth, png(image, provenance)),
      ...(shadow && {
        shadow: {
          x: shadow.x,
          y: shadow.y,
          file: add("shadow" + placement.depth, png(shadow.image, provenance)),
        },
      }),
    })),
  };
  const manifest = add("scene", Buffer.from(JSON.stringify(scene, null, 2) + "\n"), true);
  await Promise.all([...writes, writeFile(join(runDir, candidate.file), bytes)]);
  await writeRun(runDir, {
    ...run,
    runDir,
    createdAt: provenance.finishedAt,
    specDir: profile.dir,
    profile: profile.value,
    profileDir: profile.dir,
    capUsd: work.capUsd,
    estimateUsd: work.forecastUsd,
    spentUsd: provenance.costUsd ?? 0,
    requested: 1,
    filtered: 0,
    errors: [],
    candidates: [candidate],
  });
  const batch = join(runDir, "pick.json");
  await writeFile(
    batch,
    JSON.stringify([{ run: runDir, candidate: candidate.id, target }], null, 2),
  );
  return { batch, manifest, scene };
}
