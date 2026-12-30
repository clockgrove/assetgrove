import { resolve } from "node:path";
import { InputError } from "../errors.ts";
import { sha256Hex } from "../library/canonical.ts";
import { readRecordInput, sourceRecordInputs } from "../library/picked.ts";
import { parseOrigin } from "../origin.ts";
import type { OriginRecord } from "../origin.ts";

export interface RecordInput {
  path: string;
  sha256: string;
}

/** An explicit rendition record supplies the binding but cannot erase a picked supplier's terms. */
export function sourceRecords(files: string[], explicit?: string) {
  const inputs = [...files];
  const provenance = new Map<string, RecordInput[]>();
  let origin: OriginRecord | undefined;
  let selected: ReturnType<typeof readRecordInput> | undefined;
  for (const file of files) {
    const records = sourceRecordInputs(file, true);
    selected = records[0]!;
    if (explicit !== undefined && resolve(explicit) !== selected.path) {
      selected = readRecordInput({ path: resolve(explicit), kind: "beside" });
      if (!records.some(({ path }) => path === selected?.path)) records.push(selected);
    }
    if (explicit !== undefined && !selected?.record)
      throw new InputError(`cannot read source provenance ${explicit}`);
    const sources: RecordInput[] = [];
    for (const { path, bytes, record } of records) {
      if (!bytes || !record) continue;
      inputs.push(path);
      sources.push({ path, sha256: sha256Hex(bytes) });
      if (record.origin === undefined) continue;
      const parsed = parseOrigin(record.origin, `origin in ${path}`);
      if (parsed.kind !== "third-party") continue;
      if (origin !== undefined && JSON.stringify(origin) !== JSON.stringify(parsed))
        throw new InputError(
          `refused: the sources come from different third parties (${origin.source} and ${parsed.source}); a transform record keeps one origin, so transform them apart`,
        );
      origin = parsed;
    }
    if (sources.length) provenance.set(file, sources);
  }
  return { inputs, provenance, origin, selected };
}
