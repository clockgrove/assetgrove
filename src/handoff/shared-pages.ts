import { dropPresetFiles } from "../handoff.ts";
import type { PreparedTargetWrite } from "../handoff.ts";
import type { PresetFile } from "./presets/index.ts";
import { preparedLayerCard } from "../audio/handoff.ts";
import type { LayerCard } from "../audio/layer-set.ts";
import { markableMediaType } from "./mark-check.ts";

/** The `atlas-pack` preset's files of a prepared hand-off, by the preset's index. */
export function atlasFiles(p: PreparedTargetWrite): Array<[number, string[]]> {
  return p.presets.flatMap(
    ({ preset }, i): Array<[number, string[]]> =>
      preset.name === "atlas-pack" ? [[i, (p.presetFiles[i] ?? []).map((f) => f.path)]] : [],
  );
}

/**
 * The `atlas-pack` files each target gets from the entries prepared so far (#755): the `overlay`
 * the next entry of that target is prepared reading.
 */
export class SharedPages {
  private readonly packed = new Map<string, Map<string, Uint8Array>>();
  private readonly layers = new Map<string, LayerCard[]>();

  /** The music masters prepared into the target so far, as layer-set members (TargetWrite.layerPeers). */
  layerPeers(target: string): LayerCard[] {
    return [...(this.layers.get(target) ?? [])];
  }

  /** A fresh copy of the target's pages so far, empty when there are none. */
  overlay(target: string): Map<string, Uint8Array> {
    return new Map(this.packed.get(target));
  }

  /**
   * Adds the `atlas-pack` files and the music master of an entry prepared into `target`. A music
   * master is a later layer-set member's peer, so its WAV and every preset file are read as written.
   */
  add(target: string, p: PreparedTargetWrite): void {
    const overlay = this.packed.get(target) ?? new Map<string, Uint8Array>();
    const layer = layerCardOf(p);
    const shared = layer === undefined ? atlasFiles(p).map(([i]) => i) : p.presetFiles.keys();
    for (const preset of shared)
      for (const f of p.presetFiles[preset] ?? [])
        overlay.set(f.path, typeof f.content === "string" ? Buffer.from(f.content) : f.content);
    if (layer !== undefined) overlay.set(p.mediaRel.replaceAll("\\", "/"), p.mediaBytes);
    this.packed.set(target, overlay);
    if (layer !== undefined) this.layers.set(target, [...this.layerPeers(target), layer]);
  }
}

/** A prepared hand-off's music master as a layer-set member, or undefined when it is none. */
function layerCardOf(p: PreparedTargetWrite): LayerCard | undefined {
  return preparedLayerCard({
    assetId: p.write.spec.assetId,
    kind: p.write.spec.kind,
    mediaType: p.write.output.mediaType,
    mediaPath: p.mediaPath,
    bytes: p.mediaBytes,
    fields: p.write.output.fields,
  });
}

/** The root of the layer set a prepared hand-off's music master is a member of (`output.layerSet`). */
function layerRootOf(p: PreparedTargetWrite): string | undefined {
  const output = p.presetContext?.context["output"] as Record<string, unknown> | undefined;
  const set = output?.["layerSet"] as { root?: unknown } | undefined;
  return typeof set?.root === "string" && set.root !== "" ? set.root : undefined;
}

/**
 * Members of one layer set handed off into one target together share the files their presets
 * write for the set (an engine's one resource per set, #1168): each later member was prepared
 * reading the earlier ones' (`SharedPages.add`), so such a file is written once, by the last member
 * that writes it. Its writer is not moved ahead (`writeOrder`): the entries stay in order, so every
 * member's media is written before the resource that references it. Only members of the same set
 * share, only a file both mark `shared: "layer-set"`, and never a media file (each member's own
 * rendition): every other file two entries write (a member's own manifest, say) is left to the
 * batch's collision check.
 */
export function shareLayerFiles(
  prepared: ReadonlyArray<PreparedTargetWrite | undefined>,
  targets: readonly string[],
): void {
  for (let i = prepared.length - 2; i >= 0; i--) {
    const p = prepared[i];
    const root = p === undefined ? undefined : layerRootOf(p);
    if (p === undefined || root === undefined) continue;
    for (const [preset, files] of p.presetFiles.entries()) {
      const own = layerSetFiles(files);
      if (own.length === 0) continue;
      const later = prepared.findIndex(
        (q, j) =>
          j > i &&
          q !== undefined &&
          targets[j] === targets[i] &&
          layerRootOf(q) === root &&
          layerSetFiles(q.presetFiles.flat()).some((path) => own.includes(path)),
      );
      if (later === -1) continue;
      const theirs = new Set(layerSetFiles(prepared[later]!.presetFiles.flat()));
      dropPresetFiles(p, preset, new Set(own.filter((path) => theirs.has(path))));
    }
  }
}

/** The paths of the files a preset marks as its layer set's shared resource, never a media file. */
function layerSetFiles(files: readonly PresetFile[]): string[] {
  return files
    .filter((f) => f.shared === "layer-set" && markableMediaType(f.path) === undefined)
    .map((f) => f.path);
}

/**
 * Entries of one target that write the same `atlas-pack` pages share them (#755): each entry is
 * prepared reading the earlier entries' pages (`SharedPages.overlay`), so the last one packs every
 * entry's sprite and writes the pages once; each earlier one drops its own and is checked after it.
 * An undefined entry hands nothing off into a target. Returns, by entry, the entry that writes its
 * pages (itself when none).
 */
export function shareAtlasPages(
  prepared: ReadonlyArray<PreparedTargetWrite | undefined>,
  targets: readonly string[],
): number[] {
  const writer = prepared.map((_, i) => i);
  for (let i = prepared.length - 1; i >= 0; i--) {
    const p = prepared[i];
    if (p === undefined) continue;
    for (const [preset, paths] of atlasFiles(p)) {
      const later = prepared.findIndex(
        (q, j) =>
          j > i &&
          q !== undefined &&
          targets[j] === targets[i] &&
          atlasFiles(q).some(([, theirs]) => theirs.some((f) => paths.includes(f))),
      );
      if (later !== -1 && dropPresetFiles(p, preset)) writer[i] = writer[later]!;
    }
  }
  return writer;
}

/** The order entries are written in: each after the entry that writes its atlas pages. */
export function writeOrder(writer: readonly number[]): number[] {
  return writer.flatMap((w, i) =>
    w === i ? [i, ...writer.flatMap((v, j) => (v === i && j !== i ? [j] : []))] : [],
  );
}

/**
 * When entry `i` fails after the entry that writes its atlas pages is committed (the writer
 * itself, failing after its own commit, included), those pages hold the sprites of every sharing
 * entry not yet written (#755): the `writer`, the `unwritten` entries and the `files` the writer
 * wrote with them. Undefined when the writer is not committed or no sharing entry is left
 * unwritten. Indexes are from 0.
 */
export function unwrittenInPages(
  i: number,
  writer: readonly number[],
  committed: ReadonlySet<number>,
  prepared: ReadonlyArray<PreparedTargetWrite | undefined>,
): { writer: number; unwritten: number[]; files: string[] } | undefined {
  const w = writer[i]!;
  const p = prepared[w];
  if (!committed.has(w) || p === undefined) return undefined;
  const unwritten = writer.flatMap((v, j) => (v === w && j !== w && !committed.has(j) ? [j] : []));
  if (unwritten.length === 0) return undefined;
  return { writer: w, unwritten, files: atlasFiles(p).flatMap(([, paths]) => paths) };
}
