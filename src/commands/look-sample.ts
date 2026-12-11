/**
 * `look sample` (#923): measures the colours of the art in a reference image into look tokens that
 * `init --look` takes unchanged. Without a `#mask=` it first segments the image as `look segment`
 * does (#932) and measures only the art. Local, deterministic and free.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { InputError } from "../errors.ts";
import { decodeImage, encodePng } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { crop, readMask, regionBox, splitImageArg } from "../image/region.ts";
import {
  ACCENT_MIN_CHROMA,
  ACCENT_MULTIPLE,
  INK_SHARE,
  MERGE_DELTA_E,
  NEUTRAL_CHROMA,
  measure,
  swatchRaster,
} from "../image/sample.ts";
import type { Histogram, WhitePoint } from "../image/sample.ts";
import { decodeWebp } from "../image/webp-decode.ts";
import { sha256, sniffMediaType } from "../request.ts";
import { noteRead, suffixSource } from "../local-use.ts";
import { fileIdentity, segmentImage } from "./look-segment.ts";
import { defineCommand } from "./types.ts";

interface LookSampleArgs {
  image?: string;
  colours?: number;
  whitePoint?: string;
  segment?: string;
  exclude?: string[];
  include?: string[];
  swatches?: string;
}

const BOX = /^(\d+),(\d+),(\d+),(\d+)$/;
const MAX_COLOURS = 32;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The pixels of `image` inside `box` whose alpha is at least 128 and `included` (when given) sets. */
function histogram(image: Raster, box: Box, included?: Uint8Array): Histogram {
  const counts: Histogram = new Map();
  const d = image.data;
  for (let y = box.y; y < box.y + box.h; y++)
    for (let x = box.x; x < box.x + box.w; x++) {
      const p = y * image.width + x;
      if ((d[p * 4 + 3] as number) < 128) continue;
      if (included !== undefined && !included[(y - box.y) * box.w + (x - box.x)]) continue;
      const key =
        ((d[p * 4] as number) << 16) | ((d[p * 4 + 1] as number) << 8) | (d[p * 4 + 2] as number);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  return counts;
}

/** Reads `value` (`--image`, or the source segmentation printed): the file, its region and its mask. */
async function readMeasured(value: string) {
  const { path, selector, mask, use } = splitImageArg(value, "--image");
  const full = resolve(path);
  let bytes: Uint8Array;
  let image: Raster;
  try {
    bytes = new Uint8Array(await readFile(full));
    // A local image is read as usual and recorded by sha256 (#939).
    noteRead(full, path, bytes, use === "local" ? suffixSource("--image") : undefined);
    image =
      sniffMediaType(bytes) === "image/webp" ? await decodeWebp(bytes, path) : decodeImage(bytes);
  } catch (error) {
    throw new InputError(
      `cannot read --image ${full} as a PNG, JPEG or WebP image: ${(error as Error).message}`,
      { cause: error },
    );
  }
  let region: Box = { x: 0, y: 0, w: image.width, h: image.height };
  if (selector !== undefined) {
    const box = regionBox(selector, image.width, image.height);
    if (box === undefined || box.width === 0 || box.height === 0)
      throw new InputError(
        `--image ${value}: the region lies outside the ${image.width}x${image.height} image or has zero size`,
      );
    region = { x: box.x, y: box.y, w: box.width, h: box.height };
  }
  const masked =
    mask === undefined ? undefined : await readMask(mask, "--image", value, region.w, region.h);
  const pixels = histogram(image, region, masked?.included);
  if (pixels.size === 0)
    throw new InputError(`--image ${value}: the region and mask include no opaque pixel`);
  return {
    image,
    pixels,
    measured: {
      image: path,
      sha256: sha256(bytes),
      width: image.width,
      height: image.height,
      region: selector === undefined ? null : region,
      mask: mask ?? null,
      maskSha256: masked?.sha256 ?? null,
      pixels: [...pixels.values()].reduce((n, c) => n + c, 0),
    },
  };
}

/** `--white-point`: auto, none, or a box in the file's pixels that must lie inside it. */
function parseWhitePoint(value: string): { mode: "auto" | "none" } | { mode: "box"; box: Box } {
  if (value === "auto" || value === "none") return { mode: value };
  const match = BOX.exec(value.replaceAll(" ", ""));
  if (!match)
    throw new InputError(
      `--white-point ${value}: write auto, none or a box <x>,<y>,<w>,<h> in pixels`,
    );
  const [x, y, w, h] = match.slice(1).map(Number) as [number, number, number, number];
  if (w === 0 || h === 0) throw new InputError(`--white-point ${value}: the box has zero size`);
  return { mode: "box", box: { x, y, w, h } };
}

const component = (byte: number) => Number((byte / 255).toFixed(4));
const numberToken = ($value: number) => ({ $type: "number", $value });

export const lookSampleCommand = defineCommand<LookSampleArgs>({
  name: "look sample",
  tool: "look_sample",
  summary: "measure the colours of the art in a reference image into look tokens for init --look",
  details: `Measures only the pixels the #xywh= region and #mask= include (and whose alpha is at
least 128). Given no #mask=, it first runs look segment's detection on the image (with --exclude and
--include boxes, in the file's pixels), measures only the art, and writes <name>.mask.png, its
<name>.mask.art.png and the preview <name>.preview.png beside --swatches (else beside the image),
reporting mask, preview, source and parts as look segment does; a #mask= or --segment none turns
detection off. --white-point auto (the default) takes the lightest cluster with OKLCH chroma below
${NEUTRAL_CHROMA} as white and adapts every colour from its chromaticity to D65 with the Bradford
transform; a box <x>,<y>,<w>,<h> in the file's pixels takes its mean colour as white; none measures
as captured. Colours are clustered in OKLab (k-means, at most --colours, default 12) and clusters
closer than ΔE OK ${MERGE_DELTA_E} are merged. Roles: ground is the largest cluster; ink the darkest
other holding at least ${INK_SHARE * 100}% of the pixels; accent a colour with chroma above ${ACCENT_MULTIPLE}x the
pixels' median chroma and above ${ACCENT_MIN_CHROMA}; mid the rest. Prints {look: {tokens: {palette,
valueRange, saturation}}, colours: [{name, role, hex, oklch, share, pixels}], whitePoint, measured};
look passes to init --look unchanged. valueRange and saturation are the 2nd and 98th percentiles of
the pixels' HSV value and saturation after the white point. --swatches writes a PNG with one block per
colour, grouped by role, and may not name the image, the mask or a file segmentation writes. An unreadable image, a region or box outside the image, or a mask that
includes no pixel exits 2 invalid_input naming the option. Deterministic and free: no model call.
colorjs.io does the colour science.`,
  input: {
    type: "object",
    properties: {
      image: {
        type: "string",
        description: "the reference image, optionally with a #xywh= region and a &mask=",
        placeholder: "<file>[#xywh=…][&mask=…]",
      },
      colours: {
        type: "integer",
        minimum: 1,
        description: "the most colours the palette holds (default 12)",
        placeholder: "<n>",
      },
      whitePoint: {
        type: "string",
        description: "auto (default), none, or a neutral box x,y,w,h in pixels",
        placeholder: "auto|none|<x>,<y>,<w>,<h>",
      },
      segment: {
        type: "string",
        description: "auto (default) segments an image given no mask; none measures it whole",
        placeholder: "auto|none",
      },
      exclude: {
        type: "array",
        items: { type: "string" },
        description: "a box segmentation leaves out of the art, x,y,w,h in pixels",
        placeholder: "<x>,<y>,<w>,<h>",
      },
      include: {
        type: "array",
        items: { type: "string" },
        description: "a box segmentation keeps in the art, x,y,w,h in pixels",
        placeholder: "<x>,<y>,<w>,<h>",
      },
      swatches: {
        type: "string",
        description: "where a PNG of the measured colours is written",
        placeholder: "<swatches.png>",
      },
    },
    required: ["image"],
    additionalProperties: false,
  },
  effect: { readOnly: false, spends: "never", writes: "out" },
  async run(args) {
    if (args.image === undefined || args.image === "") throw new InputError("--image needs a file");
    if (args.swatches === "") throw new InputError("--swatches needs a file");
    const colours = args.colours ?? 12;
    if (!Number.isInteger(colours) || colours < 1 || colours > MAX_COLOURS)
      throw new InputError(`--colours ${colours}: give a whole number from 1 to ${MAX_COLOURS}`);
    const segmentMode = args.segment ?? "auto";
    if (segmentMode !== "auto" && segmentMode !== "none")
      throw new InputError(`--segment ${segmentMode}: use auto or none`);
    const white = parseWhitePoint(args.whitePoint ?? "auto");
    const { path, mask } = splitImageArg(args.image, "--image");
    const segments = mask === undefined && segmentMode === "auto";
    const boxes = (args.exclude?.length ?? 0) + (args.include?.length ?? 0);
    if (!segments && boxes > 0)
      throw new InputError(
        `--${args.exclude?.length ? "exclude" : "include"}: boxes apply only when look sample segments the image (no #mask= and no --segment none)`,
      );
    const dir = dirname(args.swatches ?? path);
    const stem = basename(path, extname(path));
    const out = join(dir, `${stem}.mask.png`);
    const preview = join(dir, `${stem}.preview.png`);
    if (args.swatches !== undefined) {
      // Each file the command reads or segmentation writes; the swatches may overwrite none of them.
      const files: [string, string][] = [
        [path, "the image"],
        ...(mask !== undefined ? [[mask, "the mask"] as [string, string]] : []),
        ...(segments
          ? ([
              [out, "the segmentation mask"],
              [join(dir, `${stem}.mask.art.png`), "the art mask"],
              [preview, "the preview"],
            ] as [string, string][])
          : []),
      ];
      const swatches = await fileIdentity(args.swatches);
      for (const [file, what] of files)
        if ((await fileIdentity(file)) === swatches)
          throw new InputError(
            `--swatches ${args.swatches}: the swatches would overwrite ${what} ${file}; give them their own path`,
          );
    }
    let segmentation: Awaited<ReturnType<typeof segmentImage>> | undefined;
    if (segments)
      segmentation = await segmentImage({
        image: args.image,
        exclude: args.exclude ?? [],
        include: args.include ?? [],
        out,
        preview,
      });
    const { image, pixels, measured } = await readMeasured(
      segmentation?.fields.source ?? args.image,
    );
    let whitePoint: WhitePoint = { mode: white.mode === "box" ? "none" : white.mode };
    if (white.mode === "box") {
      const { x, y, w, h } = white.box;
      if (x + w > image.width || y + h > image.height)
        throw new InputError(
          `--white-point ${args.whitePoint}: the box lies outside the ${image.width}x${image.height} image`,
        );
      const box = histogram(image, white.box);
      if (box.size === 0)
        throw new InputError(`--white-point ${args.whitePoint}: the box holds no opaque pixel`);
      whitePoint = { mode: "box", pixels: box };
    }
    const result = await measure(pixels, colours, whitePoint);
    if (args.swatches !== undefined) {
      await mkdir(dirname(resolve(args.swatches)), { recursive: true });
      await writeFile(resolve(args.swatches), encodePng(swatchRaster(result.colours)));
    }
    const palette = Object.fromEntries(
      result.colours.map((c) => [
        c.name,
        {
          $type: "color",
          $value: { colorSpace: "srgb", components: c.rgb.map(component), hex: c.hex },
          $extensions: { assetgrove: { role: c.role } },
        },
      ]),
    );
    const range = (r: { min: number; max: number }) => ({
      min: numberToken(r.min),
      max: numberToken(r.max),
    });
    const fields = {
      look: {
        tokens: {
          palette,
          valueRange: range(result.valueRange),
          saturation: range(result.saturation),
        },
      },
      colours: result.colours.map(({ name, role, hex, oklch, share, pixels: count }) => ({
        name,
        role,
        hex,
        oklch,
        share,
        pixels: count,
      })),
      whitePoint: {
        mode: white.mode,
        ...(white.mode === "box" && { box: white.box }),
        white: result.white ?? null,
      },
      measured,
      ...(args.swatches !== undefined && { swatches: args.swatches }),
      ...(segmentation !== undefined && segmentation.fields),
    };
    return {
      exitCode: 0,
      fields,
      human: [
        ...(segmentation !== undefined ? [segmentation.human] : []),
        `measured ${measured.pixels} pixels, white point ${white.mode}${result.white ? ` ${result.white}` : ""}`,
        ...result.colours.map((c) => `${c.name} ${c.hex} ${(c.share * 100).toFixed(1)}%`),
        `value ${result.valueRange.min}–${result.valueRange.max}, saturation ${result.saturation.min}–${result.saturation.max}`,
        ...(args.swatches !== undefined ? [`wrote ${args.swatches}`] : []),
      ].join("\n"),
    };
  },
});
