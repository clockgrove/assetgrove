import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readMedia } from "../library/lfs.ts";
import { parseCard } from "../library/card.ts";
import { scanCards } from "../library/write.ts";
import { InputError } from "../errors.ts";
import { decodeAudio, frameCount } from "./engine.ts";

export const STEM_OPS: readonly string[] = ["remove-stem", "add-stem", "swap-stem"];

/** A picked music card as a layer set reads it. */
export interface LayerCard {
  id: string;
  /** The folder holding the card, absolute. */
  dir: string;
  resource?: string;
  /** The card's `lock.sha256`. */
  sha256?: string;
  edit?: { op: string; parent: string };
}

export interface LayerSet {
  root: LayerCard;
  /** The stem edits, by id. */
  members: LayerCard[];
}

/** The `edit` of a card's front matter or a candidate's audio fields, when it is a stem op. */
export function stemEditOf(value: unknown): { op: string; parent: string } | undefined {
  const edit = (value as { edit?: { op?: unknown; parent?: unknown } } | null | undefined)?.edit;
  return typeof edit?.op === "string" &&
    STEM_OPS.includes(edit.op) &&
    typeof edit.parent === "string"
    ? { op: edit.op, parent: edit.parent }
    : undefined;
}

/** The library's music cards, read for their `edit`. */
export function libraryLayerCards(root: string): LayerCard[] {
  const cards: LayerCard[] = [];
  for (const found of scanCards(root)) {
    if (found.kind !== "music") continue;
    let edit: LayerCard["edit"];
    try {
      edit = stemEditOf(
        parseCard(readFileSync(join(found.dir, `${found.id}.md`), "utf8"), found.id).data,
      );
    } catch {
      continue;
    }
    cards.push({
      id: found.id,
      dir: found.dir,
      ...(found.resource !== undefined && { resource: found.resource }),
      ...(found.sha256 !== undefined && { sha256: found.sha256 }),
      ...(edit !== undefined && { edit }),
    });
  }
  return cards;
}

/** The root of the set a stem edit belongs to: the member that is not itself a stem edit. */
export function rootOf(card: LayerCard, cards: readonly LayerCard[]): LayerCard | undefined {
  const seen = new Set<string>();
  let at: LayerCard | undefined = card;
  while (at?.edit !== undefined && !seen.has(at.id)) {
    seen.add(at.id);
    const parent: string = at.edit.parent;
    at = cards.find((c) => c.sha256 === parent && c.id !== at!.id);
  }
  return at !== undefined && at.edit === undefined ? at : undefined;
}

/** The layer sets of `cards`, by root id; a root with no stem edit has none. */
export function layerSets(cards: readonly LayerCard[]): Map<string, LayerSet> {
  const sets = new Map<string, LayerSet>();
  for (const card of cards) {
    if (card.edit === undefined) continue;
    const root = rootOf(card, cards);
    if (root === undefined) continue;
    const set = sets.get(root.id) ?? { root, members: [] };
    set.members.push(card);
    sets.set(root.id, set);
  }
  for (const set of sets.values())
    set.members.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sets;
}

/** A member's frame count; undefined when its WAV is a Git LFS pointer, missing or unreadable. */
export async function layerFrames(card: LayerCard): Promise<number | undefined> {
  if (card.resource === undefined) return undefined;
  try {
    const read = await readMedia(join(card.dir, card.resource));
    if (read.kind === "lfs-pointer") return undefined;
    return frameCount(decodeAudio(read.bytes, card.id));
  } catch (error) {
    if (error instanceof InputError || error instanceof Error) return undefined;
    throw error;
  }
}
