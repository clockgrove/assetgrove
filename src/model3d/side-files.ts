import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { InputError } from "../errors.ts";
import { readRun, type StagedCandidate } from "../loop.ts";
import { isInside } from "../real-path.ts";
import { sha256, sniffMediaType } from "../request.ts";
import { bufferViewBytes, type Glb } from "./glb.ts";
import { imageName } from "./scene.ts";
import { baseColorImage } from "./lookdev/edit.ts";

export interface SideFile {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
  field: string;
  extra?: Record<string, unknown>;
}

export const EYE_MASK_SUFFIX = ".eyes.mask.png";

export function baseColorName(asset: string): string {
  return `${asset}.baseColor.png`;
}

export function baseColorSide(asset: string, bytes: Uint8Array): SideFile {
  return {
    name: baseColorName(asset),
    field: "textures.baseColor",
    mediaType: "image/png",
    bytes,
  };
}

/**
 * The side images a given model references by a plain relative `uri` inside its directory (a
 * look-dev'd model's groom maps, tint and eye mask), each with the output field look-dev gave it.
 */
export async function sidesBeside(
  glb: Glb,
  dir: string,
  sourceSha256?: string,
): Promise<SideFile[]> {
  // A staged model lives at the run root and its named images in the candidate folder.
  const run =
    sourceSha256 && glb.json.images?.some((i) => i.uri)
      ? await readRun(dir).catch(() => undefined)
      : undefined;
  const candidate = Array.isArray(run?.candidates)
    ? run.candidates.find((c) => c.sha256 === sourceSha256)
    : undefined;
  const staged = new Map(candidate?.sidecars?.map((s) => [s.name, s]));

  const extras = glb.json.asset.extras as
    | {
        lookdev?: {
          images?: Record<string, { image?: number }>;
          groom?: { maxLengthM?: Record<string, number> };
          eyes?: { material?: string };
        };
      }
    | undefined;
  const fieldOf = new Map(
    Object.entries(extras?.lookdev?.images ?? {}).map(([field, e]) => [e.image, field]),
  );
  let root: string | undefined;
  const files = new Map<string, SideFile>();
  for (const [index, image] of (glb.json.images ?? []).entries()) {
    const uri = image.uri;
    if (uri === undefined || /^[a-z][a-z0-9+.-]*:/i.test(uri)) continue;
    let bytes: Uint8Array;
    const path = imageName(uri);
    if (!path) continue;
    try {
      if (win32.isAbsolute(path) || path.includes(":") || path.split(/[\\/]/).includes(".."))
        continue;
      // Another look-dev pass appends images. Only the current indices carry fields.
      const previous = files.get(path);
      if (previous && !fieldOf.has(index)) continue;
      if (previous) {
        bytes = previous.bytes;
      } else {
        root ??= await realpath(dir);
        const side = staged.get(path);
        const file = await realpath(join(dir, side?.file ?? path));
        if (!isInside(file, root)) continue;
        bytes = new Uint8Array(await readFile(file));
        if (side && sha256(bytes) !== side.sha256) continue;
      }
    } catch {
      continue; // The validator names an image it cannot load.
    }
    const field = fieldOf.get(index) ?? `images.${index}`;
    const season = /^groom\.([^.]+)\.length$/.exec(field)?.[1];
    const maxLengthM =
      field === "groom.length"
        ? Object.values(extras?.lookdev?.groom?.maxLengthM ?? {})[0]
        : season && extras?.lookdev?.groom?.maxLengthM?.[season];
    const material = field === "eyes" ? extras?.lookdev?.eyes?.material : undefined;
    const type = sniffMediaType(bytes);
    files.set(path, {
      name: path,
      bytes,
      mediaType: image.mimeType ?? (type.startsWith("image/") ? type : "image/png"),
      field,
      ...(typeof maxLengthM === "number" && { extra: { maxLengthM } }),
      ...(material && { extra: { material } }),
    });
  }
  // Look-dev also ships a copy of the embedded albedo. The mask identifies
  // the original asset even when the target layout renames the model.
  const out = [...files.values()];
  const mask = out.find((side) => side.field === "eyes");
  if (mask?.name.endsWith(EYE_MASK_SUFFIX)) {
    const base = baseColorImage(glb.json);
    const image = base && glb.json.images?.[base.image];
    if (image?.bufferView !== undefined && image.mimeType === "image/png") {
      const asset = mask.name.slice(0, -EYE_MASK_SUFFIX.length);
      out.push(baseColorSide(asset, bufferViewBytes(glb, image.bufferView)));
    }
  }
  return out;
}

export function sideFilePath(folder: string, name: string): string {
  if (win32.isAbsolute(name) || name.split(/[\\/]/).includes("..")) {
    throw new InputError(`invalid side file path "${name}"`);
  }
  return posix.join(folder, name);
}

export async function stageSideFiles(runDir: string, folder: string, sides: SideFile[]) {
  const sidecars: NonNullable<StagedCandidate["sidecars"]> = [];
  for (const { name, bytes, ...fields } of sides) {
    const file = sideFilePath(folder, name);
    await mkdir(dirname(join(runDir, file)), { recursive: true });
    await writeFile(join(runDir, file), bytes);
    sidecars.push({ file, name, ...fields, sha256: sha256(bytes) });
  }
  return sidecars;
}
