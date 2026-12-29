import type { Provenance } from "./types.ts";
/** Search JSON in document order, including arrays, without a call-stack depth limit. */
function findInManifest<T>(root: unknown, matches: (value: unknown) => value is T): T | undefined {
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (matches(value)) return value;
    if (value !== null && typeof value === "object") {
      const children = Object.values(value);
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
    }
  }
  return undefined;
}

/** Whether the manifest template embeds the whole provenance record as "{{provenance}}". */
export function embedsProvenance(template: unknown): boolean {
  return (
    findInManifest(
      template,
      (value): value is string =>
        typeof value === "string" && /^\{\{\s*provenance\s*\}\}$/.test(value),
    ) !== undefined
  );
}

/** The first record in a sidecar or manifest. Readers check the fields they consume. */
export function findProvenance(value: unknown) {
  return findInManifest(
    value,
    (entry): entry is Provenance & Record<string, unknown> =>
      entry !== null &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      "route" in entry &&
      typeof entry.route === "string" &&
      "models" in entry &&
      Array.isArray(entry.models) &&
      "bibleVersion" in entry &&
      typeof entry.bibleVersion === "string" &&
      "license" in entry &&
      typeof entry.license === "string" &&
      "finishedAt" in entry &&
      typeof entry.finishedAt === "string",
  );
}
