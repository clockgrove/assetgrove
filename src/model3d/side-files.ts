import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { InputError } from "../errors.ts";
import type { StagedCandidate } from "../loop.ts";
import { isInside } from "../real-path.ts";
import { sha256 } from "../request.ts";
import { bufferViewBytes, type Glb } from "./glb.ts";
import { baseColorImage } from "./lookdev/edit.ts";

export interface SideFile {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
  field: string;
  extra?: Record<string, unknown>;
}

/**
 * The side images a given model references by a plain relative `uri` inside its directory (a
 * look-dev'd model's groom maps, tint and eye mask), each with the output field look-dev gave it.
 */
export async function sidesBeside(glb: Glb, dir: string): Promise<SideFile[]> {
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
  const root = await realpath(dir);
  const out: SideFile[] = [];
  for (const [index, image] of (glb.json.images ?? []).entries()) {
    const uri = image.uri;
    if (uri === undefined || /^[a-z][a-z0-9+.-]*:/i.test(uri)) continue;
    let bytes: Uint8Array;
    let path: string;
    try {
      path = decodeURIComponent(uri);
      if (win32.isAbsolute(path) || path.includes(":") || path.split(/[\\/]/).includes(".."))
        continue;
      const file = await realpath(join(dir, path));
      if (!isInside(file, root)) continue;
      bytes = new Uint8Array(await readFile(file));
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
    out.push({
      name: path,
      bytes,
      mediaType: image.mimeType ?? "image/png",
      field,
      ...(typeof maxLengthM === "number" && { extra: { maxLengthM } }),
      ...(material && { extra: { material } }),
    });
  }
  // Look-dev also ships a copy of the embedded albedo. The mask identifies
  // the original asset even when the target layout renames the model.
  const mask = out.find((side) => side.field === "eyes");
  if (mask?.name.endsWith(".eyes.mask.png")) {
    const base = baseColorImage(glb.json);
    const image = base && glb.json.images?.[base.image];
    if (image?.bufferView !== undefined && image.mimeType === "image/png") {
      out.push({
        name: mask.name.slice(0, -".eyes.mask.png".length) + ".baseColor.png",
        bytes: bufferViewBytes(glb, image.bufferView),
        mediaType: image.mimeType,
        field: "textures.baseColor",
      });
    }
  }
  return out;
}

export async function stageSideFiles(runDir: string, folder: string, sides: SideFile[]) {
  const sidecars: NonNullable<StagedCandidate["sidecars"]> = [];
  for (const { name, bytes, ...fields } of sides) {
    if (win32.isAbsolute(name) || name.split(/[\\/]/).includes("..")) {
      throw new InputError(`invalid side file path "${name}"`);
    }
    const file = posix.join(folder, name);
    await mkdir(dirname(join(runDir, file)), { recursive: true });
    await writeFile(join(runDir, file), bytes);
    sidecars.push({ file, name, ...fields, sha256: sha256(bytes) });
  }
  return sidecars;
}
