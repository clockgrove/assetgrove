import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import { fill, fit, COMPARE_CELL_PX } from "./contact.ts";
import { InputError } from "./errors.ts";
import { decodeAs } from "./image/decode.ts";
import { drawText, textWidth } from "./image/digits.ts";
import { createRaster } from "./image/raster.ts";
import { checkPixelCount } from "./image/size.ts";
import { loadAsset, locateAsset, selectVersion } from "./library/actions.ts";
import { creditsAsset } from "./library/credits.ts";
import { readRun, RUN_FILE } from "./loop.ts";
import { realPathOf, isInside } from "./real-path.ts";
import { sha256, subjectOf, sniffMediaType } from "./request.ts";
import { blit } from "./sheet/import.ts";

interface Source {
  file: string;
  subject: string;
  model: string;
  candidate: string;
  runDir?: string;
  sha256?: string;
}

async function sources(input: string): Promise<Source[]> {
  const path = resolve(input);
  if (!existsSync(path)) throw new InputError(`No such input: ${input}`);
  const directory = statSync(path).isDirectory();
  const runDir = directory ? path : dirname(path);
  const whole = directory || basename(path) === RUN_FILE;
  if (whole || existsSync(join(runDir, RUN_FILE))) {
    const run = await readRun(runDir);
    if (whole && !Array.isArray(run.candidates))
      throw new InputError(`No staged images in ${runDir}`);
    const rows = (run.candidates ?? [])
      .filter((c) => whole || resolve(runDir, c.file) === path)
      .map((c) => {
        const file = resolve(runDir, c.file);
        if (!isInside(realPathOf(file), realPathOf(runDir)))
          throw new InputError(`Candidate outside run: ${file}`);
        return {
          file,
          runDir,
          sha256: c.sha256,
          subject: subjectOf(run.spec),
          candidate: c.id,
          model: c.provenance.models.join(" + ") || "local",
        };
      });
    if (rows.length) return rows;
    if (whole) throw new InputError(`No staged images in ${runDir}`);
  }
  let location;
  try {
    location = locateAsset(path);
  } catch (error) {
    if (!(error instanceof InputError) || path.endsWith(".md") || path.endsWith(".review.json"))
      throw error;
    return [{ file: path, subject: parse(path).name, model: "local", candidate: "-" }];
  }
  const asset = await loadAsset(location);
  const version = selectVersion(asset.record);
  const credits = creditsAsset(asset.config.root, asset.dir, asset.assetId, asset.card.data);
  return [
    {
      file: asset.mediaPath,
      subject: asset.assetId,
      model: credits.models.join(" + ") || "picked",
      candidate: version.candidate ?? "picked",
    },
  ];
}

const gap = 12;
const ink = [32, 38, 46, 255];

export async function lineup(
  inputs: string[],
  sizes = [String(COMPARE_CELL_PX), "32"],
  backgrounds = ["light", "dark"],
) {
  if (!inputs.length || !sizes.length || !backgrounds.length)
    throw new InputError("Give at least one input, size and background");
  const on = [...new Set(backgrounds.flatMap((b) => (b === "both" ? ["light", "dark"] : [b])))];
  if (on.some((b) => b !== "light" && b !== "dark"))
    throw new InputError("--on takes light, dark or both");
  const rows: Source[] = [];
  for (const input of inputs) rows.push(...(await sources(input)));
  const labels = rows.map((row, i) => [`${i + 1}. ${row.subject}`, row.model, row.candidate]);
  const key = "Subject - model - candidate";
  let width = textWidth(key, 2) + gap * 2;
  for (const lines of labels)
    for (const line of lines) width = Math.max(width, textWidth(line, 2) + gap * 2);
  let rowHeight = 76;
  const columns = sizes.flatMap((raw) => {
    const size = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(size) || size < 1)
      throw new InputError("--size takes positive pixel counts");
    const zoom = size <= 64 ? Math.floor(192 / size) : 1;
    const enlarged = zoom > 1 ? size * zoom : 0;
    rowHeight = Math.max(rowHeight, size * zoom + gap * 2);
    return on.map((background) => {
      const label = `${size}px ${background}${enlarged ? "  " + zoom + "x" : ""}`;
      const w = Math.max(size + (enlarged ? gap + enlarged : 0), textWidth(label, 2)) + gap * 2;
      const x = width;
      width += w;
      return { size, background, zoom, label, x, w };
    });
  });
  const header = 40;
  const height = header + rows.length * rowHeight;
  checkPixelCount({ width, height }, "lineup");
  const sheet = createRaster(width, height);
  fill(sheet, 0, 0, width, height, [230, 234, 239, 255]);
  drawText(sheet, key, gap, 14, 2, ink);
  for (const col of columns) drawText(sheet, col.label, col.x + gap, 14, 2, ink);
  const cells = [];
  for (const [index, row] of rows.entries()) {
    const top = header + index * rowHeight;
    const bytes = await readFile(row.file);
    if (row.sha256 && sha256(bytes) !== row.sha256)
      throw new InputError(`Candidate changed since staging: ${row.file}`);
    const image = await decodeAs(bytes, sniffMediaType(bytes), row.file);
    const lines = labels[index]!;
    for (const [i, line] of lines.entries())
      drawText(sheet, line, gap, top + Math.floor(rowHeight / 2) - 25 + i * 20, 2, ink);
    for (const col of columns) {
      const { size, background, zoom } = col;
      fill(
        sheet,
        col.x,
        top,
        col.w - 1,
        rowHeight - 1,
        background === "light" ? [255, 255, 255, 255] : [28, 31, 38, 255],
      );
      const actual = fit(image, size, true);
      for (const scale of zoom > 1 ? [1, zoom] : [1]) {
        // Enlarge the exact thumbnail, including its rounding and filtering.
        const view = scale === 1 ? actual : fit(actual, size * scale);
        const left = col.x + gap + (scale === 1 ? 0 : size + gap);
        const x = left + Math.floor((size * scale - view.width) / 2);
        const y = top + Math.floor((rowHeight - view.height) / 2);
        blit(sheet, view, x, y);
        cells.push({
          ...row,
          row: index + 1,
          size,
          background,
          scale,
          x,
          y,
          width: view.width,
          height: view.height,
        });
      }
    }
  }
  return { sheet, cells, rows };
}
