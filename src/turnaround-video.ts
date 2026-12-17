/**
 * A turnaround from a walk-around video (#1081): the developer films a slow circle around the
 * subject instead of posing it for each photo, which suits an animal that will not hold four
 * poses. The video is sampled by the developer's FFmpeg (the core tool `video:ffmpeg`, a fixed argv
 * under approval, as a generated clip is decoded: src/animation/video-decode.ts), as displayed:
 * FFmpeg applies the rotation the container records. The video is cut into `FRAME_CANDIDATES`
 * equal stretches and each stretch's sharpest frame is a candidate. Where the camera starts and
 * how the subject turns are not assumed: one `reference-view` decision per candidate
 * (src/turnaround-photos.ts) says which view it shows, and a candidate that cuts the subject off
 * or shows only a part of it shows none. Each wanted view, either profile for the side, takes its
 * sharpest candidate. A chosen frame then goes the way a photo goes: cropped or masked as
 * `--video`'s suffix says, sent as displayed without metadata, and recorded by a label, its
 * sha256 and media type, the video's sha256 and its time.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { videoTool } from "./animation/video-decode.ts";
import type { ApprovalGate } from "./approvals.ts";
import { concurrentCalls } from "./calls.ts";
import { InputError } from "./errors.ts";
import { runTool } from "./extension/tools.ts";
import type { ToolStep } from "./extension/tools.ts";
import { crop, regionBox, sourceImageOf, splitImageArg } from "./image/region.ts";
import type { ImageArg } from "./image/region.ts";
import { decodeImage } from "./image/raster.ts";
import type { Raster } from "./image/raster.ts";
import { noteRead, suffixSource } from "./local-use.ts";
import type { LocalImage } from "./local-use.ts";
import type { ReferenceView } from "./model3d/views.ts";
import { isLfsPointer, referenceImageProblem, sha256 } from "./request.ts";
import { SHOT_OF } from "./turnaround-photos.ts";
import type { ViewJudgement } from "./turnaround-photos.ts";
import { photoReference } from "./turnaround.ts";
import type { TurnaroundView } from "./turnaround.ts";
import type { LoadedReference } from "./types.ts";

export const VIDEO_FLAG = "--video";

/** Frames sampled per second of video. */
export const SAMPLE_RATE = 6;
/** The longest side of a sampled frame, in pixels; a smaller video keeps its size. */
export const FRAME_LONG_SIDE = 1536;
/** The candidate frames of one video, each judged by one decision: the sharpest of each stretch. */
export const FRAME_CANDIDATES = 16;

/**
 * The fixed argv, relative to scratch: the video as `in`, its first video stream only, displayed
 * (FFmpeg applies the container's rotation before the filters), `SAMPLE_RATE` frames a second at
 * most `FRAME_LONG_SIDE` px on the long side, left in scratch as JPEGs at FFmpeg's best quality.
 */
export const VIDEO_SAMPLE_ARGS: readonly string[] = [
  ...["-nostdin", "-i", "file:in", "-map", "0:v:0", "-map_metadata", "-1", "-vf"],
  `fps=${SAMPLE_RATE},scale=w='min(${FRAME_LONG_SIDE},iw)':h='min(${FRAME_LONG_SIDE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
  ...["-fflags", "+bitexact", "-flags:v", "+bitexact", "-q:v", "2"],
  ...["-f", "image2", "-start_number", "0", "f%05d.jpg"],
];
const FRAME = /^f\d{5}\.jpg$/;

/** A `--video` as given: read, not yet decoded. Its label, never its path, goes on into records. */
export interface LoadedVideo {
  label: string;
  /** The option's value, as `splitImageArg` splits it: a region or mask applies to every frame. */
  value: string;
  arg: ImageArg;
  bytes: Uint8Array;
  sha256: string;
  mediaType: string;
  local?: LocalImage;
}

/** An ISO base media file's type by its major brand: QuickTime, else MP4. */
function videoMediaType(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head.subarray(4, 8).toString("latin1") !== "ftyp") return "application/octet-stream";
  return head.subarray(8, 12).toString("latin1") === "qt  " ? "video/quicktime" : "video/mp4";
}

/** Reads each `--video` where it is, as `video 1`, `video 2`… */
export async function loadVideos(values: readonly string[]): Promise<LoadedVideo[]> {
  const videos: LoadedVideo[] = [];
  for (const [i, value] of values.entries()) {
    const arg = splitImageArg(value, VIDEO_FLAG);
    const full = resolve(arg.path);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(full));
    } catch (error) {
      throw new InputError(`cannot read ${VIDEO_FLAG} ${full}: ${(error as Error).message}`, {
        cause: error,
      });
    }
    if (isLfsPointer(bytes))
      throw new InputError(`${VIDEO_FLAG} ${full} ${referenceImageProblem(bytes, full)}`);
    const local = noteRead(
      full,
      arg.path,
      bytes,
      arg.use === "local" ? suffixSource(VIDEO_FLAG) : undefined,
    );
    videos.push({
      label: `video ${i + 1}`,
      value,
      arg,
      bytes,
      sha256: sha256(bytes),
      mediaType: videoMediaType(bytes),
      ...(local && { local }),
    });
  }
  return videos;
}

/** A video's sampled frames: JPEG bytes, frame `n` at `n / SAMPLE_RATE` seconds. */
export interface SampledVideo {
  video: LoadedVideo;
  frames: Uint8Array[];
  decodedBy: { name: "ffmpeg"; version: string };
  tool: ToolStep;
}

/** Samples a video through the approved FFmpeg run; a video FFmpeg cannot read is bad input. */
export async function sampleVideo(
  video: LoadedVideo,
  run: { gate: ApprovalGate; projectDir: string },
): Promise<SampledVideo> {
  const ran = await runTool(
    videoTool(run.gate.settings),
    { args: [...VIDEO_SAMPLE_ARGS], files: { in: video.bytes } },
    { gate: run.gate, projectDir: run.projectDir },
  );
  const tail = ran.stderr.trim().split("\n").slice(-3).join(" | ");
  if (ran.exitCode !== 0)
    throw new InputError(
      `FFmpeg could not decode ${VIDEO_FLAG} ${video.arg.path} (exit ${ran.exitCode}): ${tail}`,
    );
  // Zero-padded names: their order is the frames' order.
  const frames = ran.files
    .filter((file) => FRAME.test(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : 1))
    .map((file) => file.content);
  if (frames.length === 0)
    throw new InputError(`FFmpeg decoded no frames from ${VIDEO_FLAG} ${video.arg.path}: ${tail}`);
  return {
    video,
    frames,
    decodedBy: {
      name: "ffmpeg",
      version: /^ffmpeg version (\S+)/m.exec(ran.stderr)?.[1] ?? "unknown",
    },
    tool: ran.step,
  };
}

/** A frame's time in seconds, to the hundredth. */
const timeOf = (n: number) => Math.round((n / SAMPLE_RATE) * 100) / 100;

/**
 * How sharp an image is: the variance of the 4-neighbour Laplacian of its luma. Motion blur and
 * a missed focus both lower it; it compares frames of one video, never across videos.
 */
export function sharpness(image: Raster): number {
  const { width, height, data } = image;
  const luma = new Float32Array(width * height);
  for (let p = 0; p < luma.length; p++)
    luma[p] =
      0.299 * (data[p * 4] as number) +
      0.587 * (data[p * 4 + 1] as number) +
      0.114 * (data[p * 4 + 2] as number);
  let sum = 0;
  let squares = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      const l =
        (luma[p - 1] as number) +
        (luma[p + 1] as number) +
        (luma[p - width] as number) +
        (luma[p + width] as number) -
        4 * (luma[p] as number);
      sum += l;
      squares += l * l;
      n++;
    }
  return n === 0 ? 0 : squares / n - (sum / n) ** 2;
}

/**
 * The candidates of a video of `count` frames: cut into `FRAME_CANDIDATES` stretches of equal
 * length (every frame, when there are fewer), the frame of each with the highest `score`, the
 * earliest on a tie.
 */
export function candidateFrames(count: number, score: (n: number) => number): number[] {
  const stretches = Math.min(FRAME_CANDIDATES, count);
  const candidates: number[] = [];
  for (let k = 0; k < stretches; k++) {
    let best = Math.floor((k * count) / stretches);
    for (let n = best + 1; n < Math.floor(((k + 1) * count) / stretches); n++)
      if (score(n) > score(best)) best = n;
    candidates.push(best);
  }
  return candidates;
}

/**
 * The reference views a turnaround's wanted views take from a video, in the order frames are
 * sent: either profile is the side, so a subject whose sides differ keeps both.
 */
function wantedViews(views: readonly TurnaroundView[]): ReferenceView[] {
  return (["front", "three-quarter", "left", "right", "back"] as const).filter((view) =>
    views.includes(SHOT_OF[view] as TurnaroundView),
  );
}

/** How one video's frames were chosen: the record a run keeps, naming the video by its hash. */
export interface FrameChoice {
  video: string;
  sha256: string;
  mediaType: string;
  durationS: number;
  sampled: number;
  decodedBy: { name: "ffmpeg"; version: string };
  tool: ToolStep;
  /** Each candidate's time, and the view the decision judged it to show (a run, not a dry run). */
  candidates: { timeS: number; view?: ReferenceView }[];
  /** The frames chosen, one per view a candidate showed, by label, view and time. */
  chosen: { label: string; view: ReferenceView; timeS: number }[];
}

/** A chosen frame as a photo, with the judgement it was chosen on. */
export interface ChosenFrame {
  photo: LoadedReference;
  judgement: ViewJudgement;
}

/**
 * Frame `n` of `sampled` as a photo, labelled `video <i> at <t> s`: cropped, masked and sent as
 * `--video`'s value says, through the photo path.
 */
async function framePhoto(sampled: SampledVideo, n: number): Promise<LoadedReference> {
  const { video } = sampled;
  const timeS = timeOf(n);
  const label = `${video.label} at ${timeS.toFixed(2)} s`;
  const image = await sourceImageOf(
    sampled.frames[n] as Uint8Array,
    video.arg,
    VIDEO_FLAG,
    video.value,
    { reference: true },
  );
  return {
    ...photoReference({ ...image, ...(video.local && { local: video.local }) }, label, label),
    frame: {
      video: { label: video.label, sha256: video.sha256, mediaType: video.mediaType },
      timeS,
    },
  };
}

/** A frame's pixels as scored: the region `--video` names, when it names one. */
function scored(sampled: SampledVideo, n: number): Raster {
  const image = decodeImage(sampled.frames[n] as Uint8Array);
  const selector = sampled.video.arg.selector;
  const box = selector === undefined ? undefined : regionBox(selector, image.width, image.height);
  if (selector !== undefined && box === undefined)
    throw new InputError(
      `${VIDEO_FLAG} ${sampled.video.value}: the region lies outside the ${image.width}x${image.height} frame`,
    );
  return box ? crop(image, box) : image;
}

/**
 * Chooses the frames of each sampled video. Without `judge` (a dry run) only the candidates are
 * found, and no frame is chosen. With it, each candidate is judged, and each view a turnaround
 * wants (`front`, `three-quarter`, `left`, `right`, `back`; a flat subject's no profile) takes the
 * sharpest candidate judged to show it. A candidate judged `detail` (cut off by the frame, a
 * part, hidden or curled up) or `sheet` is never chosen.
 */
export async function chooseFrames(
  videos: readonly SampledVideo[],
  views: readonly TurnaroundView[],
  judge?: (photo: LoadedReference) => Promise<ViewJudgement>,
): Promise<{ frames: ChosenFrame[]; choices: FrameChoice[] }> {
  const frames: ChosenFrame[] = [];
  const choices: FrameChoice[] = [];
  const wanted = wantedViews(views);
  for (const sampled of videos) {
    const count = sampled.frames.length;
    const scores = new Map<number, number>();
    const score = (n: number) => {
      if (!scores.has(n)) scores.set(n, sharpness(scored(sampled, n)));
      return scores.get(n) as number;
    };
    const candidates = candidateFrames(count, score);
    const judged = judge
      ? await concurrentCalls(
          candidates.map((n) => async () => {
            const photo = await framePhoto(sampled, n);
            return { n, photo, judgement: await judge(photo) };
          }),
        )
      : [];
    const chosen: (ChosenFrame & { n: number })[] = [];
    for (const view of wanted) {
      const showing = judged.filter((c) => c.judgement.view === view);
      const best = showing.sort((a, b) => score(b.n) - score(a.n) || a.n - b.n)[0];
      if (best) chosen.push(best);
    }
    frames.push(...chosen.map(({ photo, judgement }) => ({ photo, judgement })));
    choices.push({
      video: sampled.video.label,
      sha256: sampled.video.sha256,
      mediaType: sampled.video.mediaType,
      durationS: timeOf(count),
      sampled: count,
      decodedBy: sampled.decodedBy,
      tool: sampled.tool,
      candidates: candidates.map((n, i) => ({
        timeS: timeOf(n),
        ...(judged[i] && { view: judged[i].judgement.view }),
      })),
      chosen: chosen.map((c) => ({
        label: c.photo.path,
        view: c.judgement.view,
        timeS: timeOf(c.n),
      })),
    });
  }
  return { frames, choices };
}
