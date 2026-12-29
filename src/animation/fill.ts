/**
 * Filling a character's facings: which missing facings are generated and which are the
 * horizontal mirror of one that exists, and the import of a mirrored strip.
 */
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { InputError } from "../errors.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../image/raster.ts";
import { recordedFrameParameters } from "../frames.ts";
import { readStripRecord } from "../library/extent.ts";
import { libraryPath } from "../library/paths.ts";
import { provenanceLayout } from "../handoff.ts";
import type { PresetRegistry } from "../handoff/presets/index.ts";
import { layoutValues, relativeRecordPath } from "../paths.ts";
import { libraryConfig, scanCards } from "../library/write.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../metadata.ts";
import type { DigitalSourceType } from "../metadata.ts";
import { originSourceType } from "../origin.ts";
import { readFile } from "node:fs/promises";
import { sha256 } from "../request.ts";
import { GROUPING_FILE, importSheet } from "../sheet/import.ts";
import type { ImportRecord } from "../sheet/import.ts";
import type { Grouping } from "../sheet/types.ts";
import { RENDER_ROUTE, renderFrames } from "../sprite/render.ts";
import type { KindTraits } from "../frames.ts";
import type { AssetSpec, Point, Size, TargetProfile } from "../types.ts";
import { basename } from "node:path";
import { writeFile } from "node:fs/promises";
import { FACINGS, FACING_SETS, checkGenerate, isFacing, mirrorFacing } from "./facing.ts";
import type { Facing, FacingRequirement } from "./facing.ts";
import type { LocalImage } from "../local-use.ts";
import { noteRead } from "../local-use.ts";

export type FillStep =
  | { facing: Facing; how: "generate" }
  | {
      facing: Facing;
      how: "mirror";
      /** assetId and strip when the source is a family in the library; absent when generated in the same request. */
      from: { facing: Facing; assetId?: string; strip?: string };
    };

export interface ExistingFamily {
  facing: Facing;
  assetId: string;
  /** The strip's absolute media path. */
  strip: string;
}

/** The steps that fill the set's missing facings: mirror where a source exists or is generated, else generate. */
export function fillPlan(input: {
  subject: string;
  action: string;
  requirement: FacingRequirement;
  existing: ExistingFamily[];
  generate?: readonly Facing[];
}): FillStep[] {
  const { requirement, existing } = input;
  const set = FACING_SETS[requirement.set] as readonly Facing[];
  const generate = input.generate
    ? checkGenerate("generate", requirement.set, [...input.generate])
    : (requirement.generate ?? []);
  const have = new Map<Facing, ExistingFamily>();
  for (const e of existing) if (!have.has(e.facing)) have.set(e.facing, e);
  const missing = FACINGS.filter((f) => set.includes(f) && !have.has(f));
  return missing.map((facing): FillStep => {
    const m = mirrorFacing(facing);
    if (generate.includes(facing) || m === facing) return { facing, how: "generate" };
    const source = have.get(m);
    if (source)
      return {
        facing,
        how: "mirror",
        from: { facing: m, assetId: source.assetId, strip: source.strip },
      };
    if (!missing.includes(m)) return { facing, how: "generate" };
    // Both missing: the generated one is the mirror's source, the first in FACINGS order unless forced.
    const generated = generate.includes(m) || FACINGS.indexOf(m) < FACINGS.indexOf(facing);
    return generated ? { facing, how: "mirror", from: { facing: m } } : { facing, how: "generate" };
  });
}

export type LibraryFamily = ExistingFamily & {
  record: Awaited<ReturnType<typeof readStripRecord>>;
};

export function familyReads(families: LibraryFamily[]) {
  return Object.fromEntries(
    families.flatMap((f) => {
      const key = `existing/${f.facing}/${f.assetId}`;
      return [
        [key, f.strip],
        [`${key}/provenance`, f.record.path],
      ];
    }),
  );
}

/** The library's families of `subject` showing `action` with a facing, sorted by facing then asset id. */
export async function libraryFamilies(
  profile: TargetProfile,
  target: string,
  registry: PresetRegistry | undefined,
  subject: string,
  action: string,
): Promise<LibraryFamily[]> {
  const { root } = libraryConfig(profile, target);
  const found: LibraryFamily[] = [];
  for (const card of scanCards(root)) {
    if (card.subject !== subject || card.action !== action || card.resource === undefined) continue;
    if (!isFacing(card.facing)) continue;
    const strip = join(card.dir, card.resource);
    let path = `${strip}.provenance.json`;
    if (card.provenanceResource !== undefined) {
      path = libraryPath(root, card.dir, card.provenanceResource, join(card.dir, `${card.id}.md`));
    } else {
      // The card cannot link to a sibling of the library root. Undo assetIdOf's family suffix.
      const family = card.animationFamily;
      const spec: AssetSpec = {
        kind: card.kind ?? "sprite-strip",
        assetId:
          family && card.id.endsWith(`-${family}`) ? card.id.slice(0, -family.length - 1) : card.id,
        ...(family && { animationFamily: family }),
        subject,
        action,
        facing: card.facing,
      };
      const context = {
        ...layoutValues(profile, spec),
        bible: { version: card.bible },
        output: { extension: extname(strip).slice(1) },
      };
      const rel = provenanceLayout(
        { profile, spec, ...(registry && { registry }), context },
        relativeRecordPath(target, strip),
      );
      if (rel !== undefined) {
        const configured = libraryPath(target, target, rel, "profile provenance");
        // Older strips may still have a sidecar even under a profile that now embeds records.
        if (existsSync(configured)) path = configured;
      }
    }
    found.push({
      facing: card.facing,
      assetId: card.id,
      strip,
      record: await readStripRecord(path),
    });
  }
  return found.sort(
    (a, b) =>
      FACINGS.indexOf(a.facing) - FACINGS.indexOf(b.facing) || a.assetId.localeCompare(b.assetId),
  );
}

/** What a mirror of a library strip needs from the source family's own records. */
export interface MirrorSourceStrip {
  /** The source family's frame size and count: its provenance's, else the request's frame width. */
  frame: Size;
  frameCount: number;
  /** The ground point the source was registered at, when its provenance records one. */
  anchor?: Point;
  /** The strip's embedded digital source type, else its provenance's. Never undeclared. */
  digitalSourceType: DigitalSourceType;
  sha256: string;
}

/**
 * Reads a library strip a mirror is made from, with its provenance when
 * there is one: the frame size and count it was written at and its digital source type. Refuses,
 * naming the source, a strip that is not a PNG, that is not a whole number of frames, or whose
 * source type neither its bytes nor its provenance declare (write-families would refuse it).
 */
export async function readMirrorSource(
  source: { assetId: string; strip: string; record?: LibraryFamily["record"] },
  fallbackFrame: Size,
): Promise<MirrorSourceStrip> {
  const read = await readSourceStrip(source, fallbackFrame);
  const { digitalSourceType, ...rest } = read;
  if (digitalSourceType === undefined)
    throw new InputError(
      `${read.name} declares no digital source type, in its bytes or its provenance, so write-families would refuse its mirror. Generate this facing instead (generateFacings).`,
    );
  if (
    rest.frameCount < 1 ||
    rest.width % rest.frameCount !== 0 ||
    rest.width / rest.frameCount !== rest.frame.width
  )
    throw new InputError(
      `${read.name} is ${rest.width}px wide: not ${rest.frameCount} frames of ${rest.frame.width}px. Generate this facing instead (generateFacings).`,
    );
  return {
    frame: rest.frame,
    frameCount: rest.frameCount,
    ...(rest.anchor && { anchor: rest.anchor }),
    digitalSourceType,
    sha256: rest.sha256,
  };
}

/**
 * A library strip and what its provenance (when there is one) says of
 * it: the frame size and count it was written at (else the fallback frame and the count that
 * fits), the ground point it was registered at (when whole and inside the frame) and its declared digital source type, if any. Refuses a strip that is not a PNG.
 */
export async function readSourceStrip(
  source: { assetId: string; strip: string; record?: LibraryFamily["record"] },
  fallbackFrame: Size,
): Promise<{
  name: string;
  bytes: Uint8Array;
  width: number;
  frame: Size;
  frameCount: number;
  anchor?: Point;
  digitalSourceType?: DigitalSourceType;
  sha256: string;
  /** Set when the strip is marked `use: local`: no frame of it may be sent. */
  local?: LocalImage;
}> {
  const name = `the ${source.assetId} strip (${source.strip})`;
  let bytes: Uint8Array;
  let width: number;
  try {
    bytes = new Uint8Array(await readFile(source.strip));
    width = decodePng(bytes).width;
  } catch (error) {
    throw new InputError(`${name} cannot be read as a PNG: ${(error as Error).message}`, {
      cause: error,
    });
  }
  const record = source.record ?? (await readStripRecord(`${source.strip}.provenance.json`));
  const local = noteRead(source.strip, source.strip, bytes, undefined, record);
  const provenance = record.data;
  const parameters = recordedFrameParameters(provenance["parameters"]);
  const recorded = parameters.frame;
  const frame = {
    width:
      typeof recorded?.width === "number" && recorded.width > 0
        ? recorded.width
        : fallbackFrame.width,
    height:
      typeof recorded?.height === "number" && recorded.height > 0
        ? recorded.height
        : fallbackFrame.height,
  };
  const frameCount =
    typeof parameters.frameCount === "number"
      ? parameters.frameCount
      : Math.round(width / frame.width);
  const at = parameters.anchor as Partial<Point> | undefined;
  const anchor =
    Number.isInteger(at?.x) &&
    Number.isInteger(at?.y) &&
    (at?.x as number) >= 0 &&
    (at?.x as number) < frame.width &&
    (at?.y as number) >= 0 &&
    (at?.y as number) < frame.height
      ? (at as Point)
      : undefined;
  const declared = (provenance["sourceDeclaration"] ?? {}) as Record<string, unknown>;
  const digitalSourceType = [
    readDigitalSourceType(bytes, "image/png"),
    originSourceType(provenance["digitalSourceType"]),
    originSourceType(declared["value"]),
  ].find((t) => t !== undefined && t !== DIGITAL_SOURCE_TYPES.undeclared);
  return {
    name,
    bytes,
    width,
    frame,
    frameCount,
    ...(anchor && { anchor: { x: anchor.x, y: anchor.y } }),
    ...(digitalSourceType !== undefined && { digitalSourceType }),
    sha256: sha256(bytes),
    ...(local && { local }),
  };
}

/**
 * Imports the horizontal mirror of a library strip as a proposed family of the mirrored facing:
 * each frame flipped in place, frame order kept. Nothing is spent. The import carries the source's
 * digital source type, names its path as the sheet, records the source asset, facing and sha256 as
 * its `mirrorSource` (and so in each written family's provenance), and the spec's motion template
 * and gait, as a generated direction does. It declares no origin, as none would be true of a
 * derived strip. A source that recorded its ground point is mirrored as drawn: the family states
 * its frame and the mirrored point, so write-families keeps each frame at scale 1; otherwise the
 * frames are registered together.
 */
export async function mirrorImport(options: {
  strip: string;
  /** The source as `readMirrorSource` read it. */
  read: MirrorSourceStrip;
  source: { assetId: string; facing: Facing };
  action: string;
  subject: string;
  profile: TargetProfile;
  importsDir: string;
  /** The spec's declared motion template, for the mirrored family. */
  template?: string;
  gait?: string;
  anchor?: Point;
  durationMs?: number;
  now?: () => Date;
}): Promise<{ importDir: string; record: ImportRecord; grouping: Grouping }> {
  const { read, action, subject } = options;
  const { frameCount } = read;
  const anchor = read.anchor && {
    x: read.frame.width - 1 - read.anchor.x,
    y: read.anchor.y,
  };
  const bytes = new Uint8Array(await readFile(options.strip));
  const strip = decodePng(bytes);
  if (sha256(bytes) !== read.sha256)
    throw new InputError(`${options.strip} changed after it was read as a mirror source`);
  const cell = strip.width / frameCount;
  const flipped = createRaster(strip.width, strip.height);
  for (let y = 0; y < strip.height; y++)
    for (let x = 0; x < strip.width; x++) {
      const base = x - (x % cell);
      setPixel(flipped, base + cell - 1 - (x - base), y, getPixel(strip, x, y));
    }
  const facing = mirrorFacing(options.source.facing);
  const family = `${action}-${facing}`;
  const sheet = embedDigitalSourceType(encodePng(flipped), "image/png", read.digitalSourceType);
  const made = await importSheet({
    sheet,
    sheetPath: options.strip,
    tool: "assetgrove mirror",
    assetId: subject,
    subject,
    spec: { animationFamily: family, action, facing },
    mirrorSource: { ...options.source, sha256: read.sha256 },
    ...(options.template !== undefined && {
      templates: { [family]: options.template },
    }),
    ...(options.gait !== undefined && { gait: options.gait }),
    profile: options.profile,
    importsDir: options.importsDir,
    slice: { grid: { columns: frameCount, rows: 1 }, count: frameCount },
    frame: read.frame,
    ...((anchor ?? options.anchor) && { anchor: anchor ?? options.anchor }),
    ...(options.durationMs !== undefined && { durationMs: options.durationMs }),
    ...(options.now && { now: options.now }),
  });
  const grouping: Grouping = {
    status: "proposed",
    families: [
      {
        name: family,
        frames: made.record.frames.map((f) => f.id),
        ...(anchor && { frame: read.frame, anchor }),
        reason: `The horizontal mirror of ${options.source.assetId} (${options.source.facing}, sha256 ${read.sha256}), each frame flipped in place.`,
        action,
        facing,
        ...(options.template !== undefined && { template: options.template }),
      },
    ],
    unassigned: [],
  };
  await writeFile(join(made.importDir, GROUPING_FILE), `${JSON.stringify(grouping, null, 2)}\n`);
  return { importDir: made.importDir, record: made.record, grouping };
}

/**
 * The yaw added to the profile camera's for each facing. Facings are screen-relative: the camera's
 * own yaw shows the model's front (+z) as `south`, and at yaw 90 the eye is at +x with screen-right
 * -z, so a +z-facing model faces screen-left (`west`).
 */
export const FACING_YAW_DEG: Readonly<Record<Facing, number>> = {
  south: 0,
  southwest: 45,
  west: 90,
  northwest: 135,
  north: 180,
  northeast: 225,
  east: 270,
  southeast: 315,
};

/**
 * Imports a direction rendered from a rigged model at the profile camera turned to `facing`, as a
 * proposed family `<action>-<facing>` of all its frames. Nothing is spent. The import names the
 * model as its sheet and carries `digitalSourceType` in its strip.
 */
export async function renderedImport(options: {
  spec: AssetSpec;
  facing: Facing;
  /** The clip to render. */
  clip: string;
  modelBytes: Uint8Array;
  modelPath: string;
  digitalSourceType: DigitalSourceType;
  traits: KindTraits;
  action: string;
  subject: string;
  profile: TargetProfile;
  importsDir: string;
  template?: string;
  gait?: string;
  now?: () => Date;
}): Promise<{
  importDir: string;
  record: ImportRecord;
  grouping: Grouping;
  /** The camera's yaw the direction was rendered at, 0 to 360. */
  yawDeg: number;
}> {
  const { action, subject, facing } = options;
  const yaw = FACING_YAW_DEG[facing];
  const rendered = await renderFrames({
    spec: options.spec,
    profile: options.profile,
    bytes: options.modelBytes,
    path: options.modelPath,
    traits: options.traits,
    yawOffsetDeg: yaw,
    clip: options.clip,
  });
  if (rendered.failures.length) {
    throw new InputError(rendered.failures.map((f) => f.reason).join(". "));
  }
  const family = `${action}-${facing}`;
  const sheet = embedDigitalSourceType(
    encodePng(rendered.strip),
    "image/png",
    options.digitalSourceType,
  );
  const model = basename(options.modelPath);
  const made = await importSheet({
    sheet,
    sheetPath: `(rendered from ${model})`,
    tool: "assetgrove render",
    render: {
      route: RENDER_ROUTE,
      prompt: `Rendered from the model ${model} at the profile's camera turned to the ${facing} facing; no model call.`,
      editableSource: rendered.editableSource,
      camera: rendered.camera,
      ...(rendered.clipName !== undefined && { clip: rendered.clipName }),
      groundPoint: rendered.groundPoint,
    },
    assetId: subject,
    subject,
    spec: { animationFamily: family, action, facing },
    ...(options.template !== undefined && { templates: { [family]: options.template } }),
    ...(options.gait !== undefined && { gait: options.gait }),
    profile: options.profile,
    importsDir: options.importsDir,
    slice: { grid: { columns: rendered.count, rows: 1 }, count: rendered.count },
    frame: rendered.frame,
    anchor: rendered.groundPoint,
    ...(rendered.durationMs !== undefined && { durationMs: rendered.durationMs }),
    ...(options.now && { now: options.now }),
  });
  const grouping: Grouping = {
    status: "proposed",
    families: [
      {
        name: family,
        frames: made.record.frames.map((f) => f.id),
        reason: `Rendered from the model ${model} (sha256 ${rendered.modelSha}) at yaw ${rendered.camera.yawDeg} for the ${facing} facing, clip ${rendered.clipName}.`,
        action,
        facing,
        // Registered on its own frame and ground point by the renderer: written as drawn, at scale 1.
        frame: rendered.frame,
        anchor: rendered.groundPoint,
        ...(options.template !== undefined && { template: options.template }),
      },
    ],
    unassigned: [],
  };
  await writeFile(join(made.importDir, GROUPING_FILE), `${JSON.stringify(grouping, null, 2)}\n`);
  return {
    importDir: made.importDir,
    record: made.record,
    grouping,
    yawDeg: rendered.camera.yawDeg,
  };
}
