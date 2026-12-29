/**
 * Layer sets: a picked music master and the stem edits of it, derived from the cards alone.
 * A stem edit names its parent by the parent's version hash, so the chain is the library itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lfsPullCommand, readMedia } from "../library/lfs.ts";
import { parseCard } from "../library/card.ts";
import { libraryPath } from "../library/paths.ts";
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
  /** A member prepared in this hand-off's batch: its WAV's absolute path, not yet written. */
  media?: string;
  /** A member prepared in this hand-off's batch: its frame count. */
  frames?: number;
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
 * The layer sets of `cards`, by root id; a root with no stem edit has none. A root is a card that is
 * no stem edit, or a stem edit whose parent hash no other card carries now (its parent was
 * replaced, so its own link ends there). The sets then grow a level at a time: a stem edit joins the
 * set of a card already placed that carries its parent hash, the lowest id first when several do
 * (identical WAVs), so a card holding the same hash later on the chain never takes the route from a
 * root away. Cards whose links only reach each other join no set.
 */
export function layerSets(cards: readonly LayerCard[]): Map<string, LayerSet> {
  const sorted = [...cards].sort(byId);
  const holders = (card: LayerCard, hash: string) =>
    sorted.filter((c) => c.sha256 === hash && c.id !== card.id);
  const rootOf = new Map<string, LayerCard>();
  for (const card of sorted)
    if (card.edit === undefined || holders(card, card.edit.parent).length === 0)
      rootOf.set(card.id, card);
  for (let grew = true; grew; ) {
    grew = false;
    const placed = new Map(rootOf);
    for (const card of sorted) {
      if (card.edit === undefined || placed.has(card.id)) continue;
      const parent = holders(card, card.edit.parent).find((c) => placed.has(c.id));
      if (parent === undefined) continue;
      rootOf.set(card.id, placed.get(parent.id) as LayerCard);
      grew = true;
    }
  }
  const sets = new Map<string, LayerSet>();
  for (const card of sorted) {
    const root = rootOf.get(card.id);
    if (root === undefined || root === card) continue;
    const set = sets.get(root.id) ?? { root, members: [] };
    set.members.push(card);
    sets.set(root.id, set);
  }
  return sets;
}

/**
 * The absolute path of a member's WAV: a prepared member's own, or its card's resource, which must
 * resolve inside the library root (docs/library.md); one outside it throws InputError.
 */
export function layerMediaPath(card: LayerCard, root: string): string | undefined {
  if (card.media !== undefined) return card.media;
  if (card.resource === undefined) return undefined;
  return libraryPath(root, card.dir, card.resource, join(card.dir, `${card.id}.md`));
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
  root: string,
): Promise<{ frames: number } | { unmeasured: string }> {
  if (card.frames !== undefined) return { frames: card.frames };
  const path = layerMediaPath(card, root);
  if (path === undefined) return { unmeasured: "its card names no media" };
  const read = await readMedia(path).catch((error: unknown) => error as Error);
  if (read instanceof Error) return { unmeasured: `its WAV cannot be read (${read.message})` };
  if (read.kind === "lfs-pointer")
    return {
      unmeasured: `its WAV is a Git LFS pointer (fetch it with \`${lfsPullCommand(path, "file")}\`)`,
    };
  try {
    return { frames: frameCount(decodeAudio(read.bytes, card.id)) };
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    return { unmeasured: `its WAV does not decode (${error.message})` };
  }
}
