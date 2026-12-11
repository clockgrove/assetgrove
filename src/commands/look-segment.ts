/**
 * `look segment` (#932): proposes a mask of the art in a reference image, so a look can be measured
 * from the art alone through the `#mask=` suffix (src/image/region.ts). Local and free.
 */
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { InputError } from "../errors.ts";
import { sniffMediaType } from "../request.ts";
import { decodeImage, encodePng } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { crop, regionBox, splitImageArg } from "../image/region.ts";
import { maskRaster, previewRaster, segment } from "../image/segment.ts";
import type { PixelBox } from "../image/segment.ts";
import { decodeWebp } from "../image/webp-decode.ts";
import { LOCAL_SUFFIX, noteRead, suffixSource } from "../local-use.ts";
import type { LocalImage } from "../local-use.ts";
import { defineCommand } from "./types.ts";

export interface LookSegmentArgs {
  image?: string;
  exclude?: string[];
  include?: string[];
  out?: string;
  preview?: string;
}

/**
 * What a path names on disk, so two spellings of one file compare equal: an existing file's device and
 * inode (a symlink, a hard link or another letter case on a case-insensitive volume all reach the same
 * one); otherwise its real parent directory and its name, as a new file there would be created.
 */
export async function fileIdentity(file: string): Promise<string> {
  const info = await stat(file).catch(() => undefined);
  if (info !== undefined) return `inode:${info.dev}:${info.ino}`;
  const parent = await realpath(dirname(resolve(file))).catch(() => dirname(resolve(file)));
  return `path:${join(parent, basename(file))}`;
}

const BOX = /^(\d+),(\d+),(\d+),(\d+)$/;

/** Reads `--image`: the file's pixels, or its `#xywh=` region's, and where the region starts. */
async function readImage(value: string) {
  const { path, selector, mask, use } = splitImageArg(value, "--image");
  if (mask !== undefined)
    throw new InputError(`--image ${value}: look segment takes a region, not a mask`);
  const full = resolve(path);
  let image: Raster;
  let local: LocalImage | undefined;
  try {
    const bytes = new Uint8Array(await readFile(full));
    // A local image is read as usual and recorded by sha256 (#939).
    local = noteRead(full, path, bytes, use === "local" ? suffixSource("--image") : undefined);
    image =
      sniffMediaType(bytes) === "image/webp" ? await decodeWebp(bytes, path) : decodeImage(bytes);
  } catch (error) {
    throw new InputError(
      `cannot read --image ${full} as a PNG, JPEG or WebP image: ${(error as Error).message}`,
      { cause: error },
    );
  }
  if (selector === undefined) return { path, image, origin: { x: 0, y: 0 }, local };
  const box = regionBox(selector, image.width, image.height);
  if (box === undefined || box.width === 0 || box.height === 0)
    throw new InputError(
      `--image ${value}: the region lies outside the ${image.width}x${image.height} image or has zero size`,
    );
  return { path, image: crop(image, box), origin: { x: box.x, y: box.y }, local };
}

/** Parses `option`'s boxes, in the file's pixels, into the segmented image's; each must lie inside it. */
function parseBoxes(
  values: readonly string[],
  option: string,
  image: Raster,
  origin: { x: number; y: number },
): PixelBox[] {
  return values.map((value) => {
    const match = BOX.exec(value.replaceAll(" ", ""));
    if (!match)
      throw new InputError(`${option} ${value}: write a box as <x>,<y>,<w>,<h> in pixels`);
    const [x, y, w, h] = match.slice(1).map(Number) as [number, number, number, number];
    const box = { x: x - origin.x, y: y - origin.y, w, h };
    if (w === 0 || h === 0) throw new InputError(`${option} ${value}: the box has zero size`);
    if (box.x < 0 || box.y < 0 || box.x + w > image.width || box.y + h > image.height)
      throw new InputError(
        `${option} ${value}: the box lies outside the ${image.width}x${image.height} image at ${origin.x},${origin.y}`,
      );
    return box;
  });
}

/**
 * Segments `args.image` and writes the mask, the art mask and, when asked, the preview: what `look segment`
 * does, shared with `look sample` (#923), which segments an image given no mask.
 */
export async function segmentImage(args: LookSegmentArgs) {
  if (args.image === undefined || args.image === "") throw new InputError("--image needs a file");
  if (args.out === undefined || args.out === "") throw new InputError("--out needs a file");
  if (args.preview === "") throw new InputError("--preview needs a file");
  const artMask = join(dirname(args.out), `${basename(args.out, extname(args.out))}.art.png`);
  if (artMask.includes("#"))
    throw new InputError(
      `--out ${args.out}: the art mask ${artMask} would hold "#", which the printed source's #mask= cannot carry`,
    );
  const { path, image, origin, local } = await readImage(args.image);
  // Each file the command reads or writes, the option naming it and what it is; no two may be one.
  const files: [string, string, string][] = [
    ["--image", path, "the image"],
    ["--out", args.out, "the mask"],
    ["--out", artMask, "the art mask"],
    ...(args.preview !== undefined
      ? [["--preview", args.preview, "the preview"] as [string, string, string]]
      : []),
  ];
  const identities = await Promise.all(files.map(([, file]) => fileIdentity(file)));
  for (const [i, [option, file, what]] of files.entries())
    for (const [j, [, , otherWhat]] of files.slice(0, i).entries())
      if (identities[i] === identities[j])
        throw new InputError(
          `${option} ${option === "--out" ? args.out : file}: ${what} ${file} would overwrite ${otherWhat}; give each file its own path`,
        );
  const exclude = parseBoxes(args.exclude ?? [], "--exclude", image, origin);
  const include = parseBoxes(args.include ?? [], "--include", image, origin);
  const result = segment(image, { exclude, include });
  const total = image.width * image.height;
  const art = result.parts[0]!;
  if (art.box === null)
    throw new InputError(
      `--image ${args.image}: no art is left (art share 0): the background, frame and --exclude boxes cover every pixel`,
    );
  const inFile = (box: PixelBox | null) =>
    box === null ? null : { x: box.x + origin.x, y: box.y + origin.y, w: box.w, h: box.h };
  const parts = result.parts.map((p) => ({
    role: p.role,
    share: p.count / total,
    box: inFile(p.box),
  }));
  const artBox = inFile(art.box)!;
  // A local image keeps its mark on the suggested source, so the value passed on stays local.
  const source = `${path}#xywh=${artBox.x},${artBox.y},${artBox.w},${artBox.h}&mask=${artMask}${local ? `&${LOCAL_SUFFIX}` : ""}`;
  const writes: [string, Raster][] = [
    [args.out, maskRaster(result)],
    [artMask, maskRaster(result, art.box)],
    ...(args.preview !== undefined
      ? [[args.preview, previewRaster(image, result)] as [string, Raster]]
      : []),
  ];
  for (const [file, raster] of writes) {
    await mkdir(dirname(resolve(file)), { recursive: true });
    await writeFile(resolve(file), encodePng(raster));
  }
  const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
  return {
    fields: {
      mask: args.out as string,
      source,
      ...(args.preview !== undefined && { preview: args.preview }),
      parts,
    },
    human: [
      `wrote ${args.out}${args.preview !== undefined ? ` and ${args.preview}` : ""}`,
      parts.map((p) => `${p.role} ${percent(p.share)}`).join(", "),
      `source ${source}`,
    ].join("\n"),
  };
}

export const lookSegmentCommand = defineCommand<LookSegmentArgs>({
  name: "look segment",
  tool: "look_segment",
  summary:
    "propose a mask of the art in a reference image, leaving out its background, frame and marked boxes",
  details: `Finds the background (a flood fill from the image's edges through the border's most common
colour) and a frame (a band of one colour just inside it: a mat, frame or torn border), and writes
--out, a PNG mask the image's size (a #xywh= region's size when one is given), opaque white on the
art and transparent elsewhere, in the format a source image's #mask= suffix reads. A pixel in an
--exclude box (lettering, a seal, a logo, a watermark: the caller decides by looking) is excluded;
one in an --include box is art whatever detection says; an exclude wins where they overlap. Boxes
are <x>,<y>,<w>,<h> in the file's pixels. Prints {mask, source, parts: [{role, share, box}]} with
roles art, background, frame and excluded; shares sum to 1 and each box {x, y, w, h} is in the
file's pixels, null for a part with no pixels. source is <file>#xywh=<art box>&mask=<name>.art.png,
the mask cropped to the art box and written beside --out, which every source-image option takes;
it ends in &use=local when the image is marked local.
--preview writes the image with every pixel outside the mask dimmed and the mask's outline drawn.
An unreadable image, a box outside it, or no art left exits 2 invalid_input naming the option.
Deterministic and free: no model call.`,
  input: {
    type: "object",
    properties: {
      image: {
        type: "string",
        description: "the reference image, optionally with a #xywh= region",
        placeholder: "<file>[#xywh=…]",
      },
      exclude: {
        type: "array",
        items: { type: "string" },
        description: "a box left out of the art, x,y,w,h in pixels",
        placeholder: "<x>,<y>,<w>,<h>",
      },
      include: {
        type: "array",
        items: { type: "string" },
        description: "a box kept in the art whatever detection says, x,y,w,h in pixels",
        placeholder: "<x>,<y>,<w>,<h>",
      },
      out: { type: "string", description: "where the mask is written", placeholder: "<mask.png>" },
      preview: {
        type: "string",
        description: "where the preview is written",
        placeholder: "<preview.png>",
      },
    },
    required: ["image", "out"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "out" },
  async run(args) {
    return { exitCode: 0, ...(await segmentImage(args)) };
  },
});
