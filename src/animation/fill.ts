/**
 * Filling a character's facings (#820): which missing facings are generated and which are the
 * horizontal mirror of one that exists, and the import of a mirrored strip.
 */
import { join } from "node:path";
import { InputError } from "../errors.ts";
import { createRaster, decodePng, encodePng, getPixel, setPixel } from "../image/raster.ts";
import { scanCards } from "../library/write.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../metadata.ts";
import { readFile } from "node:fs/promises";
import { sha256 } from "../request.ts";
import { GROUPING_FILE, importSheet } from "../sheet/import.ts";
import type { ImportRecord } from "../sheet/import.ts";
import type { Grouping } from "../sheet/types.ts";
import type { Point, Size, TargetProfile } from "../types.ts";
import { writeFile } from "node:fs/promises";
import { FACINGS, FACING_SETS, checkGenerate, isFacing, mirrorFacing } from "./facing.ts";
import type { Facing, FacingRequirement } from "./facing.ts";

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

/** The library's families of `subject` showing `action` with a facing, sorted by facing then asset id. */
export function libraryFamilies(root: string, subject: string, action: string): ExistingFamily[] {
  const found: ExistingFamily[] = [];
  for (const card of scanCards(root)) {
    if (card.subject !== subject || card.action !== action || card.resource === undefined) continue;
    if (!isFacing(card.facing)) continue;
    found.push({ facing: card.facing, assetId: card.id, strip: join(card.dir, card.resource) });
  }
  return found.sort(
    (a, b) =>
      FACINGS.indexOf(a.facing) - FACINGS.indexOf(b.facing) || a.assetId.localeCompare(b.assetId),
  );
}

/**
 * Imports the horizontal mirror of a library strip as a proposed family of the mirrored facing:
 * each frame flipped in place, frame order kept. Nothing is spent. The import carries the source
 * strip's digital source type, names its path as the sheet and records the source asset and
 * sha256 in the grouping's notes; it declares no origin, as none would be true of a derived strip.
 */
export async function mirrorImport(options: {
  strip: string;
  frameCount: number;
  source: { assetId: string; facing: Facing };
  action: string;
  subject: string;
  profile: TargetProfile;
  importsDir: string;
  frame?: Size;
  anchor?: Point;
  durationMs?: number;
  now?: () => Date;
}): Promise<{ importDir: string; record: ImportRecord; grouping: Grouping }> {
  const { frameCount, action, subject } = options;
  const bytes = new Uint8Array(await readFile(options.strip));
  const strip = decodePng(bytes);
  if (frameCount < 1 || strip.width % frameCount !== 0)
    throw new InputError(
      `${options.strip} is ${strip.width}px wide: not ${frameCount} equal frames`,
    );
  const cell = strip.width / frameCount;
  const flipped = createRaster(strip.width, strip.height);
  for (let y = 0; y < strip.height; y++)
    for (let x = 0; x < strip.width; x++) {
      const base = x - (x % cell);
      setPixel(flipped, base + cell - 1 - (x - base), y, getPixel(strip, x, y));
    }
  const facing = mirrorFacing(options.source.facing);
  const family = `${action}-${facing}`;
  const sourceType = readDigitalSourceType(bytes, "image/png") ?? DIGITAL_SOURCE_TYPES.undeclared;
  const sheet = embedDigitalSourceType(encodePng(flipped), "image/png", sourceType);
  const made = await importSheet({
    sheet,
    sheetPath: options.strip,
    tool: "assetgrove mirror",
    assetId: subject,
    subject,
    spec: { animationFamily: family, action, facing },
    profile: options.profile,
    importsDir: options.importsDir,
    slice: { grid: { columns: frameCount, rows: 1 }, count: frameCount },
    ...(options.frame && { frame: options.frame }),
    ...(options.anchor && { anchor: options.anchor }),
    ...(options.durationMs !== undefined && { durationMs: options.durationMs }),
    ...(options.now && { now: options.now }),
  });
  const grouping: Grouping = {
    status: "proposed",
    families: [
      {
        name: family,
        frames: made.record.frames.map((f) => f.id),
        reason: `The horizontal mirror of ${options.source.assetId} (${options.source.facing}, sha256 ${sha256(bytes)}), each frame flipped in place.`,
        action,
        facing,
      },
    ],
    unassigned: [],
  };
  await writeFile(join(made.importDir, GROUPING_FILE), `${JSON.stringify(grouping, null, 2)}\n`);
  return { importDir: made.importDir, record: made.record, grouping };
}
