import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fit } from "./contact.ts";
import { InputError } from "./errors.ts";
import { plannedMedia } from "./handoff.ts";
import { drawText } from "./image/digits.ts";
import type { buildLayers, LayerPiece } from "./image/layers.ts";
import { createRaster, encodePng, setPixel, type Raster } from "./image/raster.ts";
import type { sceneDepth } from "./image/scene-depth.ts";
import type { sceneLight } from "./image/scene-light.ts";
import { layerPlayerSource } from "./layer-player.ts";
import { walkPage } from "./layer-walk.ts";
import { writeRun, type StagedCandidate } from "./loop.ts";
import { embedDigitalSourceType } from "./metadata.ts";
import { overContrast } from "./postprocess.ts";
import { sha256 } from "./request.ts";
import type { WorkPlan } from "./runs/plan.ts";
import { blit } from "./sheet/import.ts";
import type { AssetSpec, Provenance, SceneFault, TargetProfile } from "./types.ts";

function png(image: Raster, provenance: Provenance) {
  return embedDigitalSourceType(encodePng(image), "image/png", provenance.digitalSourceType!, {
    models: provenance.models,
  });
}

type Perspective = ReturnType<typeof sceneDepth> & {
  vanish: number;
  foot: number;
  person: number;
};

type Scene = ReturnType<typeof sceneLight> & {
  mirror: Raster;
  perspective: Perspective | undefined;
};

// Use three different ground rows and favour open space near each third of the frame.
function figures(background: Raster, scene: Scene) {
  const image = { ...background, data: background.data.slice() };
  const { width, height } = image;
  const { ground, person, foot, vanish } = scene.perspective!;
  const { sun, shadowColour } = scene;
  const rows: number[] = [];
  for (let y = Math.max(0, vanish + 1); y < height; y++) {
    for (let x = 0; x < width; x++)
      if (ground.data[4 * (y * width + x)]) {
        rows.push(y);
        break;
      }
  }
  for (const fraction of [0.2, 0.5, 0.8]) {
    const y = rows[Math.floor(fraction * rows.length)];
    if (y === undefined) break;
    const h = (person * (y - vanish)) / (foot - vanish);
    const target = width * fraction;
    let centre = -1;
    for (let x = 0; x < width; x++)
      if (
        ground.data[4 * (y * width + x)] &&
        (centre < 0 || Math.abs(x - target) < Math.abs(centre - target))
      )
        centre = x;
    // Horizontal sections through legs, torso and head. Limit samples even for extreme scales.
    function section(t: number, draw: (x: number) => void) {
      const radius =
        t < 0.5 ? 0.085 : t < 0.84 ? 0.12 : Math.sqrt(Math.max(0, 0.08 ** 2 - (t - 0.92) ** 2));
      const half = Math.min(width, Math.round(h * radius));
      for (let dx = -half; dx <= half; dx++)
        if (t >= 0.5 || half < 2 || Math.abs(dx) > half / 4) draw(dx);
    }
    if (sun) {
      const steps = Math.min(
        width + height,
        Math.ceil(h * Math.max(1, Math.abs(sun.x), Math.abs(sun.y))),
      );

      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const row = y + Math.round(t * h * sun.y);
        if (row < 0 || row >= height) break;
        section(t, (dx) => {
          const x = centre + dx + Math.round(t * h * sun.x);
          const p = 4 * (row * width + x);
          if (x >= 0 && x < width && ground.data[p] && !scene.shade.data[p])
            for (let c = 0; c < 3; c++)
              image.data[p + c] = Math.round(background.data[p + c]! * shadowColour[c]!);
        });
      }
    }
    for (let i = 0; i < h && i <= y; i++)
      section(i / h, (dx) => {
        const x = centre + dx;
        if (x >= 0 && x < width) setPixel(image, x, y - i, [242, 91, 35, 255]);
      });
  }
  return image;
}

export async function reviewLayers(
  dir: string,
  approved: Raster,
  background: Raster,
  result: ReturnType<typeof buildLayers>,
  geometry: Scene,
  provenance: Provenance,
) {
  const path = join(dir, "review.png");
  const columns = 3,
    edge = 448;
  const height =
    Math.ceil(((geometry.perspective ? 8 : 5) + result.pieces.length) / columns) * (edge + 24);
  const sheet = createRaster(columns * edge, height + result.faults.length * 24);
  sheet.data.fill(255);
  result.faults.forEach(({ name, detail }, i) =>
    drawText(sheet, name + "  " + detail, 8, height + i * 24 + 6, 2, [160, 30, 20, 255]),
  );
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
  result.pieces.forEach((piece, i) => tile(i + 3, i + 1 + " " + piece.name, piece.image, true));
  let offset = 3 + result.pieces.length;
  if (geometry.perspective) {
    tile(offset++, "Depth", geometry.perspective.depth);
    tile(offset++, "Ground", geometry.perspective.ground);
  }
  tile(offset++, "Shade", geometry.shade);
  tile(offset++, "Mirror", geometry.mirror);
  if (geometry.perspective) tile(offset, "Scale and sun", figures(result.rebuilt, geometry));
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
  geometry: Scene,
  provenance: Provenance,
  spentUsd: number,
  faults: SceneFault[],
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
    ...(faults.length && { sceneFaults: faults }),
    reasons: [
      {
        check: "layer-scene",
        passed: true,
        source: "deterministic",
        reason: faults.length
          ? "Layers placed. Review named faults before pick"
          : "Scene reconstructed within tolerance",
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
  function add(field: string, data: Uint8Array, extension = ".png", mediaType = "image/png") {
    const name = id + "-" + field + extension;
    sidecars.push({
      name,
      file: name,
      field: "scene." + field,
      sha256: sha256(data),
      mediaType,
    });
    writes.push(writeFile(join(runDir, name), data));
    return name;
  }
  const { perspective } = geometry;
  const scene = {
    width,
    height,
    background: basename(media),
    ...(perspective && {
      depth: add("depth", png(perspective.depth, provenance)),
      ground: add("ground", png(perspective.ground, provenance)),
      vanish: perspective.vanish,
      person: perspective.person,
      foot: perspective.foot,
    }),
    shade: add("shade", png(geometry.shade, provenance)),
    mirror: add("mirror", png(geometry.mirror, provenance)),
    sun: geometry.sun,
    shadowColour: geometry.shadowColour,
    pieces: pieces.map(({ image, shadow, depth, ...placement }) => ({
      ...placement,
      ...(perspective && { depth: perspective.depths[depth]! }),
      file: add("piece" + depth, png(image, provenance)),
      ...(shadow && {
        shadow: {
          x: shadow.x,
          y: shadow.y,
          file: add("shadow" + depth, png(shadow.image, provenance)),
        },
      }),
    })),
  };
  const manifest = add(
    "scene",
    Buffer.from(JSON.stringify(scene, null, 2) + "\n"),
    ".json",
    "application/json",
  );
  const module = add("player", Buffer.from(layerPlayerSource()), ".js", "text/javascript");
  add(
    "walk",
    Buffer.from(walkPage("./" + encodeURIComponent(module), "./" + encodeURIComponent(manifest))),
    ".html",
    "text/html",
  );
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
    spentUsd,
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
