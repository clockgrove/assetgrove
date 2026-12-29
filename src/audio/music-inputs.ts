/**
 * A picked music master read as an input to a Lyria call: an edit's parent or a new
 * track's reference. The file must be a master the library knows, by the card beside it: a
 * `<id>.md` of kind `music` whose `resource` is the file and whose `lock.sha256` is its hash.
 */
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { InputError } from "../errors.ts";
import type { AudioInputFile } from "../gateway/provider.ts";
import { isCardText, parseCard } from "../library/card.ts";
import type { ImageSend } from "../local-use.ts";
import { sha256 } from "../request.ts";
import { AUDIO_OPERATION } from "../routes.ts";
import type { PlanJob } from "../runs/plan.ts";
import { routesFor } from "../style-references.ts";
import type { AssetSpec } from "../types.ts";
import { decodeAudio, frameCount } from "./engine.ts";
import { decodeMp3, mp3Signature } from "./mp3.ts";

/** The track a music request sends: the one it edits, or the one that guides it. */
export function musicSends(spec: { value: AssetSpec; dir: string }, jobs: readonly PlanJob[]) {
  if (spec.value.kind !== "music") return [];
  const { edit, reference } = spec.value as AssetSpec & {
    edit?: { parent?: string };
    reference?: string;
  };
  const path = edit?.parent ?? reference;
  return path === undefined
    ? []
    : [{ path, baseDir: spec.dir, ...routesFor(jobs, [AUDIO_OPERATION]) }];
}

export interface PickedMaster {
  file: AudioInputFile;
  card: Record<string, unknown>;
  frames: number;
  sampleRate: number;
  durationS: number;
}

export async function loadPickedMaster(
  path: string,
  role: AudioInputFile["role"],
  specDir: string,
): Promise<PickedMaster> {
  const full = resolve(specDir, path);
  const notPicked = (why: string) =>
    new InputError(`${path} is not a picked music master: ${why}; pick it into the library first`);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(full));
  } catch {
    throw new InputError(`the ${role} ${path} cannot be read`);
  }
  const digest = sha256(bytes);
  const card = await cardFor(full, digest);
  if (card === undefined) throw notPicked("no music card beside it records this file's hash");
  const mp3 = mp3Signature(bytes);
  const item = mp3 ? await decodeMp3(bytes, path) : decodeAudio(bytes, path);
  const frames = frameCount(item);
  return {
    file: {
      role,
      path: full,
      mediaType: mp3 ? "audio/mpeg" : "audio/wav",
      bytes,
      sha256: digest,
    },
    card,
    frames,
    sampleRate: item.sampleRate,
    durationS: frames / item.sampleRate,
  };
}

async function cardFor(full: string, digest: string): Promise<Record<string, unknown> | undefined> {
  const dir = dirname(full);
  for (const name of (await readdir(dir)).filter((n) => n.endsWith(".md")).sort()) {
    const text = await readFile(resolve(dir, name), "utf8");
    if (!isCardText(text)) continue;
    let data: Record<string, unknown>;
    try {
      data = parseCard(text, name).data;
    } catch {
      continue;
    }
    const lock = data["lock"] as { sha256?: unknown } | undefined;
    if (data["resource"] === basename(full) && data["kind"] === "music" && lock?.sha256 === digest)
      return data;
  }
  return undefined;
}

/** Whether the card's `generated.by` names the routed model, as an edit of its own track needs. */
export function madeByModel(card: Record<string, unknown>, model: string): boolean {
  const by = (card["generated"] as { by?: unknown } | undefined)?.by;
  return typeof by === "string" && by.includes(model);
}
