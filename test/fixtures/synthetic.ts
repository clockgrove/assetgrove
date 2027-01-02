/**
 * A synthetic world for tests: a style bible (its style view, written as a BIBLE.md by
 * `writeStyleBible`) whose reference images are drawn in code, a target
 * profile with a typical asset manifest, and a scripted provider
 * that "generates" opaque images of a blob on a plain background. Nothing here is private art.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ArtBible } from "../../src/bible.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type {
  ImageRequest,
  ReportedImageSettings,
  VisionRequest,
} from "../../src/gateway/provider.ts";
import { createRaster, encodePng, encodeReferencePng, setPixel } from "../../src/image/raster.ts";
import { encodePngChunk } from "../../src/metadata.ts";
import { bibleMarkdown } from "../../src/testing/samples.ts";
import type { Raster } from "../../src/image/raster.ts";
import type { AssetSpec, StyleBible, TargetProfile } from "../../src/types.ts";

export const PALETTE = ["#26242c", "#5f6470", "#8d939e", "#c4c9d2"];
export const VALIDATOR = fileURLToPath(new URL("./validator.ts", import.meta.url));

function fill(r: Raster, rgb: [number, number, number]): void {
  for (let y = 0; y < r.height; y++)
    for (let x = 0; x < r.width; x++) setPixel(r, x, y, [...rgb, 255]);
}

/** `png` with a made-up text chunk before its IEND, as a tool or a camera writes one. */
export function withComment(png: Uint8Array): Buffer {
  const comment = encodePngChunk({ type: "tEXt", data: Buffer.from("Comment\0taken at 0,0") });
  const b = Buffer.from(png);
  return Buffer.concat([b.subarray(0, -12), comment, b.subarray(-12)]);
}

/** A grey "fox" blob: body, a darker mask band and a light belly, offset by `dx`. */
export function drawSubject(
  size: number,
  dx = 0,
  background: [number, number, number] = [245, 243, 238],
): Raster {
  const r = createRaster(size, size);
  fill(r, background);
  const cx = size / 2 + dx;
  const cy = size * 0.6;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x - cx) / (size * 0.3);
      const ny = (y - cy) / (size * 0.22);
      if (nx * nx + ny * ny > 1) continue;
      let colour: [number, number, number] = [96, 100, 110];
      if (ny < -0.4) colour = [40, 36, 44];
      else if (ny > 0.4 && Math.abs(nx) < 0.5) colour = [190, 200, 210];
      setPixel(r, x, y, [...colour, 255]);
    }
  }
  return r;
}

/** A 2 x 2 turnaround sheet of 96 px subject blobs; `edit` may redraw one cell (0..3). */
export function sheetOf(edit: (cell: number, raster: Raster) => Raster = (_, r) => r): Raster {
  const cellSize = 96;
  const sheet = createRaster(cellSize * 2, cellSize * 2);
  for (let cell = 0; cell < 4; cell++) {
    const drawn = edit(cell, drawSubject(cellSize));
    for (let y = 0; y < cellSize; y++)
      for (let x = 0; x < cellSize; x++) {
        const i = (y * cellSize + x) * 4;
        setPixel(sheet, (cell % 2) * cellSize + x, Math.floor(cell / 2) * cellSize + y, [
          drawn.data[i] as number,
          drawn.data[i + 1] as number,
          drawn.data[i + 2] as number,
          255,
        ]);
      }
  }
  return sheet;
}

export interface World {
  dir: string;
  bibleDir: string;
  bible: StyleBible;
  profile: TargetProfile;
  targetDir: string;
  runsDir: string;
}

export function syntheticProfile(overrides: Partial<TargetProfile> = {}): TargetProfile {
  return {
    format: "assetgrove-target-profile/2",
    name: "synthetic-grove",
    license: "MIT",
    values: { creator: "Synthetic Grove" },
    frames: { width: 32, height: 32, maxEdge: 256, durationMs: 250 },
    layout: {
      media: "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.{{output.extension}}",
      manifest: "assets/manifests/{{spec.assetId}}/{{spec.animationFamily}}.json",
    },
    manifest: {
      assetManifestVersion: 1,
      assetId: "{{spec.assetId}}",
      animationFamily: "{{spec.animationFamily}}",
      source: {
        kind: "generated",
        path: "{{output.path}}",
        mediaType: "{{output.mediaType}}",
        creator: "{{profile.creator}}",
        tool: "assetgrove",
      },
      license: "{{profile.license}}",
      provenance: {
        prompt: "{{provenance.prompt}}",
        references: "{{provenance.referenceHashes}}",
        generated: "{{provenance}}",
      },
      review: { status: "pending" },
      semantic: "{{spec.fields.semantic?}}",
      frames: "{{output.frames}}",
      anchor: "{{output.anchor}}",
      bounds: "{{output.bounds}}",
      palette: "{{output.palette?}}",
      contentHash: "{{output.sha256}}",
      accessibilityLabel: "{{spec.fields.accessibilityLabel?}}",
    },
    review: { path: "review.status", pending: "pending" },
    validator: { command: [process.execPath, VALIDATOR, "{{manifest}}"] },
    ...overrides,
  };
}

export async function syntheticWorld(): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), "assetgrove-"));
  const bibleDir = join(dir, "bible");
  await mkdir(join(bibleDir, "refs"), { recursive: true });
  await writeFile(join(bibleDir, "refs/fern-sheet.png"), encodeReferencePng(drawSubject(48)));
  await writeFile(
    join(bibleDir, "refs/fern-turnaround.png"),
    encodeReferencePng(drawSubject(48, 4)),
  );
  await writeFile(join(bibleDir, "refs/den.png"), encodeReferencePng(drawSubject(48, -2)));
  await writeFile(
    join(bibleDir, "refs/perspective.png"),
    encodeReferencePng(drawSubject(48, 0, [200, 220, 200])),
  );
  const bible: StyleBible = {
    version: "synthetic-1",
    referenceLicense: "NOASSERTION",
    palette: PALETTE,
    references: [
      { path: "refs/fern-sheet.png", role: "character sheet", subject: "fern" },
      { path: "refs/fern-turnaround.png", role: "turnaround", subject: "fern" },
      { path: "refs/den.png", role: "prop", subject: "den" },
      { path: "refs/perspective.png", role: "perspective" },
    ],
    perspective: "refs/perspective.png",
    subjects: {
      fern: { description: "a grey adult fox with a dark mask" },
      den: { description: "a wooden fox den" },
    },
    mood: ["quiet", "storybook realism"],
  };
  // An author-approved key pose beside the spec, which shelterSpec names.
  await writeFile(join(dir, "key-pose.png"), encodeReferencePng(drawSubject(96, 3)));
  const targetDir = join(dir, "target");
  await mkdir(targetDir);
  return {
    dir,
    bibleDir,
    bible,
    profile: syntheticProfile(),
    targetDir,
    runsDir: join(dir, "runs"),
  };
}

export const shelterSpec: AssetSpec = {
  kind: "sprite-strip",
  assetId: "fern",
  animationFamily: "shelter",
  frames: { count: 6 },
  anchor: { x: 16, y: 30 },
  keyPose: "key-pose.png",
  fields: {
    semantic: { role: "actor", entity: "grove.fern" },
    accessibilityLabel: "Fern sheltering",
  },
};

export interface ScriptOptions {
  contents?: Partial<Record<"missing" | "forbidden" | "copied" | "differences", string[]>>;
  /** Candidate indices (zero-based) whose vision verdict fails identity. */
  failIdentity?: number[];
  imageCostUsd?: number;
  visionCostUsd?: number;
  /** Draws the image for a frame number an edit prompt asks for; drawSubject(96, frame) else. */
  drawFrame?: (frame: number, request: ImageRequest) => Raster;
  /** The `cutout` decision's probability of a fault per call (zero-based); 0 (no fault) else. */
  cutout?: (index: number) => number;
  cutoutCostUsd?: number;
  /** Answers a request to transcribe the picture's lettering. */
  lettering?: (request: VisionRequest) => string;
  /** Checks each image against what its call asked, with this report of its settings. */
  reported?: ReportedImageSettings;
}

/** The frame number an edit prompt asks for, so scripted frames differ. */
function frameOf(request: ImageRequest): number {
  const m = /frame (\d+) of/.exec(request.prompt);
  return m?.[1] ? Number(m[1]) : 0;
}

export function scriptedProvider(options: ScriptOptions = {}): ScriptedProvider {
  let cutouts = 0;
  return new ScriptedProvider({
    ...(options.reported !== undefined && { outputChecked: true }),
    ...(options.cutout !== undefined && {
      cutout: () => ({
        answer: { type: "boolean" as const, probability: options.cutout?.(cutouts++) ?? 0 },
        ...(options.cutoutCostUsd !== undefined && { costUsd: options.cutoutCostUsd }),
      }),
    }),
    holes: () => ({ answer: { type: "boolean" as const, probability: 0 }, costUsd: 0 }),
    image: (request) => ({
      images: [
        {
          mediaType: "image/png",
          bytes: encodePng(
            options.drawFrame?.(frameOf(request), request) ?? drawSubject(96, frameOf(request)),
          ),
        },
      ],
      ...(options.imageCostUsd !== undefined && { costUsd: options.imageCostUsd }),
      ...(options.reported !== undefined && { reported: options.reported }),
      ...(request.seed !== undefined && { seed: request.seed }),
    }),
    vision: (request, index) => {
      if (options.lettering && request.prompt.startsWith("Transcribe"))
        return { text: options.lettering(request) };
      const identity = !(options.failIdentity ?? []).includes(index);
      return {
        text:
          "```json\n" +
          JSON.stringify({
            contents: {
              missing: [],
              forbidden: [],
              copied: [],
              differences: [],
              ...options.contents,
            },
            checks: [
              {
                check: "background",
                passed: true,
                reason: "no background remains",
              },
              {
                check: "frame-count",
                passed: true,
                reason: "the frames are distinct and in their cells",
              },
              {
                check: "identity",
                passed: identity,
                reason: identity
                  ? "same grey fox with a dark mask as the sheet"
                  : "a different animal",
              },
              {
                check: "perspective",
                passed: true,
                reason: "three-quarter view matches the sample",
              },
            ],
          }) +
          "\n```",
        ...(options.visionCostUsd !== undefined && { costUsd: options.visionCostUsd }),
      };
    },
  });
}

/** Writes `view` as a BIBLE.md at `path` (`bibleMarkdown`, the pack test kit's); returns `path`. */
export async function writeStyleBible(
  path: string,
  view: StyleBible,
  edit: (bible: ArtBible) => void = () => {},
): Promise<string> {
  await writeFile(path, bibleMarkdown(view, edit));
  return path;
}

/** The synthetic world's bible as `bible/BIBLE.md` (`writeStyleBible`); returns its path. */
export async function syntheticBibleMd(
  world: World,
  edit: (bible: ArtBible) => void = () => {},
): Promise<string> {
  return writeStyleBible(join(world.bibleDir, "BIBLE.md"), world.bible, edit);
}
