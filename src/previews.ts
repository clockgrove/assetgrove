/**
 * What a person looks at before confirming a pick. A confirmation form holds no image, so
 * a run's result lists the files the agent sends into the chat just before the form, in order: per
 * candidate, its comparison picture (the candidate beside the photos or references it was made
 * from), a 3D candidate's USDZ to turn and its clips as loops, and an audio candidate's master.
 * Each carries a caption naming its asset and candidate, sent with the file; the pick's form names
 * the previews of what it picks by the same caption and file name.
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { VIEWS_COMPARISON_FILE, candidateNumber, comparisonFile } from "./contact.ts";
import { within } from "./library/write.ts";
import { readMedia } from "./library/lfs.ts";
import { RUN_FILE, readRun } from "./loop.ts";
import type { RunRecord, StagedCandidate } from "./loop.ts";
import { MP4_MEDIA_TYPE } from "./image/mp4.ts";
import { GLB_MEDIA_TYPE } from "./model3d/glb.ts";
import { LOOP_PREVIEW_CHECK, turntableFiles } from "./model3d/render.ts";
import { imageSize } from "./model3d/scene.ts";
import { USDZ_MEDIA_TYPE } from "./model3d/usdz.ts";
import { readRecordPath } from "./paths.ts";
import { isTurnaroundRun, readTurnaround } from "./turnaround.ts";

/**
 * What a preview shows: `candidates` is several candidates side by side, `before-after` look-dev's
 * before and after a repaint, `palette` a bible's palette swatch, and `frames` a loop's frames in
 * order on one numbered sheet (a clip's, or a prop's turn), the picture of a loop that a phone shows
 * whole where it shows an MP4 still.
 */
export type PreviewShows =
  | "image"
  | "comparison"
  | "model"
  | "clip"
  | "frames"
  | "turntable"
  | "audio"
  | "candidates"
  | "before-after"
  | "palette";

export interface PickPreview {
  /** Absent on a preview of several candidates. */
  candidate?: string;
  shows: PreviewShows;
  /** The clip a `clip` preview plays. */
  clip?: string;
  /** One line saying what it shows: sent with the file, and repeated in the confirmation. */
  caption: string;
  /** The file's absolute path, what the agent sends. */
  path: string;
  /** The same file as a `file:` URL. */
  file: string;
  mediaType: string;
  /** An image preview's pixels, read from its header. */
  width?: number;
  height?: number;
  /** An audio preview's sha256: it is the staged file the pick's digest covers. */
  sha256?: string;
}

export const SOURCE_PREVIEW = "source-preview.png";

const LOOP_PREVIEW = /-preview\.mp4$/;

/** A candidate whose loop previews were not made, and why (its `loop-preview` reason). */
export interface SkippedPreview {
  candidate: string;
  reason: string;
}

function preview(
  candidate: string | undefined,
  shows: PreviewShows,
  path: string,
  mediaType: string,
  caption: string,
  extra: { clip?: string; sha256?: string } = {},
): PickPreview {
  const size = mediaType === "image/png" ? imageSize(readFileSync(path)) : undefined;
  return {
    ...(candidate !== undefined && { candidate }),
    shows,
    ...(extra.clip !== undefined && { clip: extra.clip }),
    caption,
    path,
    file: pathToFileURL(path).href,
    mediaType,
    ...(size && { width: size.width, height: size.height }),
    ...(extra.sha256 !== undefined && { sha256: extra.sha256 }),
  };
}

/** A PNG preview of no one candidate, with its width and height; `extra.candidate` names one. */
export function imagePreview(
  path: string,
  shows: PreviewShows,
  caption: string,
  extra: { candidate?: string; clip?: string } = {},
): PickPreview {
  return preview(extra.candidate, shows, path, "image/png", caption, { clip: extra.clip });
}

export function puppetPreview(runDir: string) {
  return imagePreview(
    join(runDir, "review.png"),
    "comparison",
    "Puppet c1 beside the approved side view, poses and stride",
    { candidate: "c1" },
  );
}

/** Check before reading even an image header. The run itself may be under a symlinked temp root. */
function runFile(runDir: string, path: string): boolean {
  if (!within(runDir, path)) return false;
  try {
    return (
      lstatSync(runDir).isDirectory() &&
      lstatSync(path).isFile() &&
      realpathSync.native(path) === join(realpathSync.native(runDir), relative(runDir, path))
    );
  } catch {
    return false;
  }
}

/** A candidate's comparison picture, when its run wrote one; `name` is `<asset> <candidate>`. */
function comparison(
  runDir: string,
  id: string,
  n: number,
  name: string,
  of: string,
): PickPreview[] {
  const path = join(runDir, comparisonFile(candidateNumber(id, n)));
  if (!runFile(runDir, path)) return [];
  return [preview(id, "comparison", path, "image/png", `${name} on top, the ${of} below (tinted)`)];
}

/**
 * The previews of a staged run's `candidates` of `asset`, in order, but those `verified` does not
 * hold (their staged bytes changed, so a picture of them may be stale), each one's: its comparison
 * picture, its audio master, its model’s turntable views, its USDZ, its looping MP4s, each a clip (`<clip>-preview.mp4`)
 * or a prop's turn, and each loop's frames sheet (`<loop>-frames.png`); a look-dev run's
 * (`runKind` is `look-dev`) also each `compare-<view>.png` before/after picture.
 */
export function stagedPreviews(
  runDir: string,
  asset: string,
  candidates: readonly StagedCandidate[],
  verified: ReadonlySet<string>,
  runKind?: RunRecord["kind"],
): PickPreview[] {
  return candidates.flatMap((c, i) => {
    if (!verified.has(c.id)) return [];
    const name = `${asset} ${c.id}`;
    const out = comparison(runDir, c.id, i + 1, name, "references it was made from");
    const words = c.reasons.find((r) => r.words);
    if (words)
      out.push(
        preview(
          c.id,
          "image",
          join(runDir, readRecordPath(c.file, "staged file")),
          c.mediaType,
          `${name}: ${words.reason}`,
        ),
      );
    if (
      c.mediaType.startsWith("audio/") &&
      runFile(runDir, join(runDir, readRecordPath(c.file, "staged file")))
    )
      out.push(
        preview(
          c.id,
          "audio",
          join(runDir, readRecordPath(c.file, "staged file")),
          c.mediaType,
          `${name}, to play`,
          { sha256: c.sha256 },
        ),
      );
    const artifacts = (c.artifacts ?? [])
      .map((a) => ({
        name: basename(a),
        path: join(runDir, readRecordPath(a, "preview")),
      }))
      .filter(({ path }) => runFile(runDir, path));
    if (c.reasons.some((r) => r.check === "relight")) {
      const original = artifacts.find((a) => a.name === "original.png");
      if (original)
        out.push(
          imagePreview(original.path, "image", `${name} before lighting`, { candidate: c.id }),
        );
      out.push(
        imagePreview(
          join(runDir, readRecordPath(c.file, "staged file")),
          "image",
          `${name} candidate`,
          { candidate: c.id },
        ),
      );
      for (const a of artifacts)
        if (/^lighting-\d+\.png$/.test(a.name))
          out.push(
            imagePreview(a.path, "image", `${name} rejected lighting edit`, { candidate: c.id }),
          );
    }
    const paths = artifacts.map((a) => a.path);
    // Generated models already show the views together on the comparison preview.
    if (
      c.mediaType === GLB_MEDIA_TYPE &&
      runKind !== "look-dev" &&
      !out.some((p) => p.shows === "comparison")
    ) {
      for (const { file, camera } of turntableFiles(paths)) {
        if (camera)
          out.push(imagePreview(file, "turntable", `${name} ${camera}`, { candidate: c.id }));
      }
    }
    for (const { name, path } of artifacts) {
      if (name === SOURCE_PREVIEW)
        out.push(imagePreview(path, "image", `${asset} ${c.id}`, { candidate: c.id }));
      if (name.endsWith(".usdz"))
        out.push(
          preview(
            c.id,
            "model",
            path,
            USDZ_MEDIA_TYPE,
            `${name} as a 3D model: turn it; saved to Files, it stands in your room at real size`,
          ),
        );
    }
    if (runKind === "look-dev") {
      const comparisons = turntableFiles(paths, "comparison");
      const close = artifacts.find((a) => a.name === "compare-close-up.png");
      if (close) comparisons.push({ file: close.path, camera: "close-up" });
      for (const { file: path, camera: view } of comparisons) {
        out.push(
          imagePreview(
            path,
            "before-after",
            `${name} ${view}: left to right the approved reference, before the repaint, then after it, one per season`,
            { candidate: c.id },
          ),
        );
      }
    }
    for (const { name: file, path } of artifacts) {
      if (!LOOP_PREVIEW.test(file)) continue;
      const clip = file.replace(LOOP_PREVIEW, "");
      // The Claude iPhone app shows an MP4 still until it is tapped.
      out.push(
        clip === "turntable"
          ? preview(c.id, "turntable", path, MP4_MEDIA_TYPE, `${name} turning loop (tap to play)`)
          : preview(c.id, "clip", path, MP4_MEDIA_TYPE, `${name} ${clip} loop (tap to play)`, {
              clip,
            }),
      );
    }
    for (const { name: file, path } of artifacts) {
      const loop = /^(.+)-frames\.png$/.exec(file)?.[1];
      if (loop === undefined) continue;
      out.push(
        imagePreview(
          path,
          "frames",
          `${name} ${loop === "turntable" ? "turning" : loop} loop: its frames in order, numbered, left to right, top to bottom`,
          { candidate: c.id, clip: loop },
        ),
      );
    }
    return out;
  });
}

/** The `verified` candidates whose loop previews were not made, each with its reason. */
export function skippedPreviews(
  candidates: readonly StagedCandidate[],
  verified: ReadonlySet<string>,
): SkippedPreview[] {
  return candidates.flatMap((c) =>
    verified.has(c.id)
      ? c.reasons
          .filter((r) => r.check === LOOP_PREVIEW_CHECK)
          .map((r) => ({ candidate: c.id, reason: r.reason }))
      : [],
  );
}

/** The candidates of a staged run whose staged bytes still match the run's record. */
export async function verifiedCandidates(
  runDir: string,
  candidates: readonly Pick<StagedCandidate, "id" | "file" | "sha256">[],
): Promise<Set<string>> {
  const verified = new Set<string>();
  for (const candidate of candidates) {
    const path = join(runDir, readRecordPath(candidate.file, "staged file"));
    if (!runFile(runDir, path)) continue;
    const media = await readMedia(path);
    if (media.kind !== "lfs-pointer" && media.sha256 === candidate.sha256)
      verified.add(candidate.id);
  }
  return verified;
}

/** The comparison pictures of a turnaround run's passing candidates (`candidate` alone if named). */
export async function turnaroundPreviews(
  runDir: string,
  candidate?: string,
): Promise<PickPreview[]> {
  const record = await readTurnaround(runDir);
  return record.candidates.flatMap((c, i) =>
    c.passed && (candidate === undefined || c.id === candidate)
      ? comparison(runDir, c.id, i + 1, `${record.subject} ${c.id}`, "photos it was made from")
      : [],
  );
}

/**
 * A finished run's previews, as its pick lists them for every candidate: what a run's result
 * names, so the agent can send them before calling `pick`. None for a run that is neither a
 * turnaround nor a staged run. A record that cannot be read gives its error instead, which the
 * result carries as `previewsError`, so the agent knows the previews are missing.
 */
export async function runPreviews(
  runDir: string,
): Promise<{ previews: PickPreview[]; skipped: SkippedPreview[] } | { previewsError: string }> {
  try {
    if (runFile(runDir, join(runDir, "puppet.json")) && runFile(runDir, join(runDir, "review.png")))
      return { previews: [puppetPreview(runDir)], skipped: [] };
    if (isTurnaroundRun(runDir)) return { previews: await turnaroundPreviews(runDir), skipped: [] };
    if (!existsSync(join(runDir, RUN_FILE))) return { previews: [], skipped: [] };
    const run = await readRun(runDir);
    const verified = await verifiedCandidates(runDir, run.candidates);
    const rejected: PickPreview[] = [];
    for (const c of run.rejections ?? []) {
      const reason = c.reasons.find((r) => r.notMade) ?? c.reasons.find((r) => r.words);
      const { id, file, sha256, mediaType } = c;
      if (!reason || !id || !file || !sha256 || !mediaType) continue;
      if ((await verifiedCandidates(runDir, [{ id, file, sha256 }])).has(id))
        rejected.push(
          preview(
            id,
            "image",
            join(runDir, file),
            mediaType,
            `${run.spec.assetId} ${id} (filtered): ${reason.notMade ? `${reason.check} not made: ` : ""}${reason.reason}`,
          ),
        );
    }
    const views = join(runDir, VIEWS_COMPARISON_FILE);
    const named = run.candidates.map((c) => c.id);
    // The shared picture shows every candidate: when any one's staged bytes no longer match the
    // record, it shows what is no longer there, so it is not listed at all.
    const side =
      named.length > 0 && named.every((id) => verified.has(id)) && runFile(runDir, views)
        ? [
            imagePreview(
              views,
              "candidates",
              `${run.spec.assetId}: candidates ${named.join(", ")} side by side, numbered columns, from the same angles (front, three-quarter, side, back rows)`,
            ),
          ]
        : [];
    return {
      previews: [
        ...side,
        ...rejected,
        ...stagedPreviews(runDir, run.spec.assetId, run.candidates, verified, run.kind),
      ],
      skipped: skippedPreviews(run.candidates, verified),
    };
  } catch (error) {
    return { previewsError: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * A run result's fields for `runPreviews`'s answer: `previews` and `previewsSkipped` when any,
 * else its error.
 */
export function previewFields(found: Awaited<ReturnType<typeof runPreviews>>): {
  previews?: PickPreview[];
  previewsSkipped?: SkippedPreview[];
  previewsError?: string;
} {
  if ("previewsError" in found) return found;
  return {
    ...(found.previews.length > 0 && { previews: found.previews }),
    ...(found.skipped.length > 0 && { previewsSkipped: found.skipped }),
  };
}
