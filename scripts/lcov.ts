// The lcov the coverage commands read and write (issue #567): per source file, the hit count of every
// line (DA), branch (BRDA) and function (FN/FNDA) Node's lcov reporter emits. Merging and comparing
// need only these records; the totals (LF, LH, BRF, ...) are recomputed on write.

/** Hit counts keyed by entry: `DA:<line>`, `BRDA:<line>,<block>,<branch>` or `FN:<line>,<name>`. */
export type Lcov = Map<string, Map<string, number>>;

export function parseLcov(
  text: string,
  mapFile: (path: string) => string | undefined = (p) => p,
): Lcov {
  const out: Lcov = new Map();
  let entries: Map<string, number> | undefined;
  // FNDA names a function only by name, which anonymous functions share; Node writes the FNDA
  // records in the order of the FN records, so they pair by position.
  let fns: string[] = [];
  let fnda = 0;
  const add = (key: string, hits: number) => entries?.set(key, (entries.get(key) ?? 0) + hits);
  for (const raw of text.split(/\r?\n/)) {
    const colon = raw.indexOf(":");
    const tag = colon < 0 ? raw : raw.slice(0, colon);
    const value = raw.slice(colon + 1);
    if (tag === "SF") {
      const file = mapFile(value);
      entries = file === undefined ? undefined : (out.get(file) ?? new Map<string, number>());
      if (file !== undefined && entries !== undefined) out.set(file, entries);
      fns = [];
      fnda = 0;
    } else if (tag === "DA") {
      const [line, hits] = value.split(",");
      add(`DA:${line}`, Number(hits));
    } else if (tag === "BRDA") {
      const [line, block, branch, hits] = value.split(",");
      add(`BRDA:${line},${block},${branch}`, hits === "-" ? 0 : Number(hits));
    } else if (tag === "FN") {
      fns.push(value);
    } else if (tag === "FNDA") {
      const comma = value.indexOf(",");
      add(`FN:${fns[fnda++] ?? `0,${value.slice(comma + 1)}`}`, Number(value.slice(0, comma)));
    }
  }
  return out;
}

export function mergeLcov(all: Lcov[]): Lcov {
  const out: Lcov = new Map();
  for (const lcov of all) {
    for (const [file, entries] of lcov) {
      const into = out.get(file) ?? new Map<string, number>();
      out.set(file, into);
      for (const [key, hits] of entries) into.set(key, (into.get(key) ?? 0) + hits);
    }
  }
  return out;
}

const byLine = (a: string, b: string) =>
  Number(a.slice(a.indexOf(":") + 1).split(",")[0]) -
  Number(b.slice(b.indexOf(":") + 1).split(",")[0]);

export function writeLcov(lcov: Lcov): string {
  const lines: string[] = [];
  for (const file of [...lcov.keys()].sort()) {
    const keys = [...lcov.get(file)!.keys()].sort(byLine);
    const hits = (key: string) => lcov.get(file)!.get(key)!;
    const of = (kind: string) => keys.filter((key) => key.startsWith(`${kind}:`));
    const [fns, branches, das] = [of("FN"), of("BRDA"), of("DA")];
    const covered = (list: string[]) => list.filter((key) => hits(key) > 0).length;
    lines.push(`SF:${file}`);
    for (const key of fns) lines.push(`FN:${key.slice(3)}`);
    for (const key of fns) lines.push(`FNDA:${hits(key)},${key.slice(key.indexOf(",") + 1)}`);
    lines.push(`FNF:${fns.length}`, `FNH:${covered(fns)}`);
    for (const key of branches) lines.push(`BRDA:${key.slice(5)},${hits(key)}`);
    lines.push(`BRF:${branches.length}`, `BRH:${covered(branches)}`);
    for (const key of das) lines.push(`DA:${key.slice(3)},${hits(key)}`);
    lines.push(`LF:${das.length}`, `LH:${covered(das)}`, "end_of_record");
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}
