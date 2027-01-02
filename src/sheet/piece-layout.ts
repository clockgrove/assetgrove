import type { AssetSpec } from "../types.ts";

// A greedy placement can split a subject even when all groups fit. Try the
// largest first and visit each distinct set of remaining capacities only once.
function pack(groups: AssetSpec[][], count: number, capacity: number) {
  const sheets = Array.from({ length: count }, (): AssetSpec[] => []);
  // For example, a seven-cell sheet can hold at most three pairs.
  for (const [i, group] of groups.entries()) {
    if (groups.length - i > count * Math.floor(capacity / group.length)) return;
  }
  const failed = new Set<string>();
  function place(index: number): boolean {
    if (index < 0) return true;
    const group = groups[index]!;
    const key = sheets
      .map((s) => s.length)
      .sort()
      .join(",");
    if (failed.has(key)) return false;
    const tried = new Set<number>();
    for (const sheet of sheets) {
      if (sheet.length + group.length > capacity || tried.has(sheet.length)) continue;
      tried.add(sheet.length);
      sheet.push(...group);
      if (place(index - 1)) return true;
      sheet.length -= group.length;
    }
    failed.add(key);
    return false;
  }
  return place(groups.length - 1) ? sheets : undefined;
}

export function pieceLayout(pieces: AssetSpec[], capacity: number) {
  const count = Math.ceil(pieces.length / capacity);
  const groups = [...Map.groupBy(pieces, (p) => p.subject).values()];
  let used = 0;
  if (
    groups.every((group) => {
      used = (used % capacity) + group.length;
      return used <= capacity;
    })
  )
    return Array.from({ length: count }, (_, i) => pieces.slice(i * capacity, (i + 1) * capacity));

  // If any k groups fit intact, so do the k smallest (by substitution).
  const ordered = groups.toReversed().sort((a, b) => a.length - b.length);
  const split: AssetSpec[][] = [];
  let sheets;
  while (!(sheets = pack(ordered, count, capacity))) split.push(ordered.pop()!);
  let i = 0;
  for (const group of split) {
    for (const piece of group) {
      while (sheets[i]!.length === capacity) i++;
      sheets[i]!.push(piece);
    }
  }
  const order = new Map(pieces.map((p, i) => [p, i]));
  for (const sheet of sheets) sheet.sort((a, b) => order.get(a)! - order.get(b)!);
  return sheets;
}
