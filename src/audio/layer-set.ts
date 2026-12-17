/**
 * Layer sets: a picked music master and the stem edits of it, derived from the cards alone.
 * A stem edit names its parent by the parent's version hash, so the chain is the library itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lfsPullCommand, readMedia } from "../library/lfs.ts";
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

const byId = (a: LayerCard, b: LayerCard): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The root of the set a card belongs to: the first card on its stem-edit chain that is not a stem
 * edit. A parent hash no card carries, or a loop, leaves it undefined.
 */
export function rootOf(card: LayerCard, cards: readonly LayerCard[]): LayerCard | undefined {
  const seen = new Set<string>();
  let at: LayerCard = card;
  while (at.edit !== undefined) {
    if (seen.has(at.id)) return undefined;
    seen.add(at.id);
    const parent = at.edit.parent;
    const next: LayerCard | undefined = cards
      .filter((c) => c.sha256 === parent && c.id !== at.id)
      .sort(byId)[0];
    if (next === undefined) return undefined;
    at = next;
  }
  return at;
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
  for (const set of sets.values()) set.members.sort(byId);
  return sets;
}

/** The set whose root or one of whose members is `id`. */
export function layerSetOf(id: string, cards: readonly LayerCard[]): LayerSet | undefined {
  for (const set of layerSets(cards).values())
    if (set.root.id === id || set.members.some((m) => m.id === id)) return set;
  return undefined;
}

/** A member's frame count, or why it could not be measured. */
export async function layerFrames(
  card: LayerCard,
): Promise<{ frames: number } | { unmeasured: string }> {
  if (card.resource === undefined) return { unmeasured: "its card names no media" };
  const path = join(card.dir, card.resource);
  const read = await readMedia(path).catch((error: unknown) => error as Error);
  if (read instanceof Error) return { unmeasured: `its WAV cannot be read (${read.message})` };
  if (read.kind === "lfs-pointer")
    return {
      unmeasured: `its WAV is a Git LFS pointer (fetch it with \`${lfsPullCommand(path)}\`)`,
    };
  try {
    return { frames: frameCount(decodeAudio(read.bytes, card.id)) };
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return { unmeasured: `its WAV does not decode (${error.message})` };
  }
}
