/**
 * What a person looks at before confirming a pick (#1079). A confirmation form holds no image, so
 * a run's result and its pick's form list the files the agent sends into the chat just before the
 * form, in order: per candidate, its comparison picture (the candidate beside the photos or
 * references it was made from), a 3D candidate's USDZ to turn and its clips as loops, and an audio
 * candidate's master. Each entry carries a caption the agent sends with it and the form repeats,
 * so the person knows what to look at above the form.
 */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { candidateNumber, comparisonFile } from "./contact.ts";
import { readMedia } from "./library/lfs.ts";
import { RUN_FILE, readRun } from "./loop.ts";
import type { StagedCandidate } from "./loop.ts";
import { USDZ_MEDIA_TYPE } from "./model3d/usdz.ts";
import { readRecordPath } from "./paths.ts";
import { isTurnaroundRun, readTurnaround } from "./turnaround.ts";

/** What a preview shows of its candidate. */
export type PreviewShows = "comparison" | "model" | "clip" | "turntable" | "audio";

export interface PickPreview {
  candidate: string;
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
  /** An audio preview's sha256: it is the staged file the pick's digest covers. */
  sha256?: string;
}

const LOOP_PREVIEW = /-preview\.webp$/;

function preview(
  candidate: string,
  shows: PreviewShows,
  path: string,
  mediaType: string,
  caption: string,
  extra: { clip?: string; sha256?: string } = {},
): PickPreview {
  return {
    candidate,
    shows,
    ...(extra.clip !== undefined && { clip: extra.clip }),
    caption,
    path,
    file: pathToFileURL(path).href,
    mediaType,
    ...(extra.sha256 !== undefined && { sha256: extra.sha256 }),
  };
}

/** A candidate's comparison picture, when its run wrote one. */
function comparison(runDir: string, id: string, index: number, of: string): PickPreview[] {
  const path = join(runDir, comparisonFile(candidateNumber(id, index + 1)));
  if (!existsSync(path)) return [];
  return [
    preview(
      id,
      "comparison",
      path,
      "image/png",
      `candidate ${id} on top, the ${of} below (tinted)`,
    ),
  ];
}

/**
 * The previews of a staged run's `candidates`, in order, each one's: its comparison picture, its
 * audio master (only when `verified` holds the candidate, so the bytes are the digest's), its USDZ
 * and its looping previews, each a clip (`<clip>-preview.webp`) or a prop's turn.
 */
export function stagedPreviews(
  runDir: string,
  candidates: readonly StagedCandidate[],
  verified: ReadonlySet<string>,
): PickPreview[] {
  return candidates.flatMap((c, i) => {
    const out = comparison(runDir, c.id, i, "references it was made from");
    if (!verified.has(c.id)) return out;
    if (c.mediaType.startsWith("audio/"))
      out.push(
        preview(
          c.id,
          "audio",
          join(runDir, readRecordPath(c.file, "staged file")),
          c.mediaType,
          `candidate ${c.id}, to play`,
          { sha256: c.sha256 },
        ),
      );
    const artifacts = (c.artifacts ?? []).map((a) => ({
      name: basename(a),
      path: join(runDir, readRecordPath(a, "preview")),
    }));
    for (const { name, path } of artifacts) {
      if (!existsSync(path)) continue;
      if (name.endsWith(".usdz"))
        out.push(
          preview(
            c.id,
            "model",
            path,
            USDZ_MEDIA_TYPE,
            `candidate ${c.id} as a 3D model: turn it; saved to Files, it stands in your room at real size`,
          ),
        );
    }
    for (const { name, path } of artifacts) {
      if (!LOOP_PREVIEW.test(name) || !existsSync(path)) continue;
      const clip = name.replace(LOOP_PREVIEW, "");
      out.push(
        clip === "turntable"
          ? preview(c.id, "turntable", path, "image/webp", `candidate ${c.id} turning, looped`)
          : preview(c.id, "clip", path, "image/webp", `candidate ${c.id} playing ${clip}, looped`, {
              clip,
            }),
      );
    }
    return out;
  });
}

/** The candidates of a staged run whose staged bytes still match the run's record. */
export async function verifiedCandidates(
  runDir: string,
  candidates: readonly StagedCandidate[],
): Promise<Set<string>> {
  const verified = new Set<string>();
  for (const candidate of candidates) {
    const media = await readMedia(join(runDir, readRecordPath(candidate.file, "staged file")));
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
  return record.candidates
    .filter((c) => c.passed && (candidate === undefined || c.id === candidate))
    .flatMap((c, i) => comparison(runDir, c.id, i, "photos it was made from"));
}

/**
 * A finished run's previews, as its pick lists them for every candidate: what a run's result
 * names, so the agent can send them before calling `pick`. None for a run that is neither a
 * turnaround nor a staged run, or that cannot be read.
 */
export async function runPreviews(runDir: string): Promise<PickPreview[]> {
  try {
    if (isTurnaroundRun(runDir)) return await turnaroundPreviews(runDir);
    if (!existsSync(join(runDir, RUN_FILE))) return [];
    const run = await readRun(runDir);
    return stagedPreviews(runDir, run.candidates, await verifiedCandidates(runDir, run.candidates));
  } catch {
    return [];
  }
}
