import { dropPresetFiles } from "../handoff.ts";
import type { PreparedTargetWrite } from "../handoff.ts";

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

  /** A fresh copy of the target's pages so far, empty when there are none. */
  overlay(target: string): Map<string, Uint8Array> {
    return new Map(this.packed.get(target));
  }

  /** Adds the `atlas-pack` files of an entry prepared into `target`. */
  add(target: string, p: PreparedTargetWrite): void {
    const overlay = this.packed.get(target) ?? new Map<string, Uint8Array>();
    for (const [preset] of atlasFiles(p))
      for (const f of p.presetFiles[preset] ?? [])
        overlay.set(f.path, typeof f.content === "string" ? Buffer.from(f.content) : f.content);
    this.packed.set(target, overlay);
  }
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
