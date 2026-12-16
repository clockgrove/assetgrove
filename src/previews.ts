/**
 * What a person looks at before confirming a pick (#1079). A confirmation form holds no image, so
 * a run's result lists the files the agent sends into the chat just before the form, in order: per
 * candidate, its comparison picture (the candidate beside the photos or references it was made
 * from), a 3D candidate's USDZ to turn and its clips as loops, and an audio candidate's master.
 * Each carries a caption naming its asset and candidate, sent with the file; the pick's form names
 * the previews of what it picks by the same caption and file name.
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

/** A candidate's comparison picture, when its run wrote one; `name` is `<asset> <candidate>`. */
function comparison(
  runDir: string,
  id: string,
  n: number,
  name: string,
  of: string,
): PickPreview[] {
  const path = join(runDir, comparisonFile(candidateNumber(id, n)));
  if (!existsSync(path)) return [];
  return [preview(id, "comparison", path, "image/png", `${name} on top, the ${of} below (tinted)`)];
}

/**
 * The previews of a staged run's `candidates` of `asset`, in order, but those `verified` does not
 * hold (their staged bytes changed, so a picture of them may be stale), each one's: its comparison
 * picture, its audio master, its USDZ and its looping previews, each a clip
 * (`<clip>-preview.webp`) or a prop's turn.
 */
export function stagedPreviews(
  runDir: string,
  asset: string,
  candidates: readonly StagedCandidate[],
  verified: ReadonlySet<string>,
): PickPreview[] {
  return candidates.flatMap((c, i) => {
    if (!verified.has(c.id)) return [];
    const name = `${asset} ${c.id}`;
    const out = comparison(runDir, c.id, i + 1, name, "references it was made from");
    if (c.mediaType.startsWith("audio/"))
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
            `${name} as a 3D model: turn it; saved to Files, it stands in your room at real size`,
          ),
        );
    }
    for (const { name, path } of artifacts) {
      if (!LOOP_PREVIEW.test(name) || !existsSync(path)) continue;
      const clip = name.replace(LOOP_PREVIEW, "");
      out.push(
        clip === "turntable"
          ? preview(c.id, "turntable", path, "image/webp", `${name} turning, looped`)
          : preview(c.id, "clip", path, "image/webp", `${name} playing ${clip}, looped`, { clip }),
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
): Promise<{ previews: PickPreview[] } | { previewsError: string }> {
  try {
    if (isTurnaroundRun(runDir)) return { previews: await turnaroundPreviews(runDir) };
    if (!existsSync(join(runDir, RUN_FILE))) return { previews: [] };
    const run = await readRun(runDir);
    const verified = await verifiedCandidates(runDir, run.candidates);
    return { previews: stagedPreviews(runDir, run.spec.assetId, run.candidates, verified) };
  } catch (error) {
    return { previewsError: error instanceof Error ? error.message : String(error) };
  }
}

/** A run result's fields for `runPreviews`'s answer: `previews` when any, else its error. */
export function previewFields(found: Awaited<ReturnType<typeof runPreviews>>): {
  previews?: PickPreview[];
  previewsError?: string;
} {
  if ("previewsError" in found) return found;
  return found.previews.length > 0 ? { previews: found.previews } : {};
}
