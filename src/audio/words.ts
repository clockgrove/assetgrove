import { dictionary } from "cmu-pronouncing-dictionary";
import { ToWords } from "to-words";
import { InputError } from "../errors.ts";

const english = new ToWords({ localeCode: "en-US" });
export type WordEdit =
  | { kind: "missing"; expected: string }
  | { kind: "added"; heard: string }
  | { kind: "changed"; expected: string; heard: string };

function tokens(text: string, aliases: Record<string, string>) {
  if (text.length > 4096) throw new InputError("Line exceeds 4096 characters");
  const words =
    text
      .normalize("NFKC")
      .replaceAll("’", "'")
      .match(/\d+(?:,\d{3})*(?:\.\d+)?|\p{L}+(?:'\p{L}+)*/gu) ?? [];
  const expanded = words.flatMap((word) => {
    if (!/^\d/.test(word)) return [word];
    const digits = word.replaceAll(",", "");
    if (digits.length > 12) throw new InputError("Number exceeds 12 characters");
    return english.convert(digits).split(/[ -]+/);
  });
  if (expanded.length > 256) throw new InputError("Line exceeds 256 spoken words");
  return expanded.map((word) => {
    const lower = word.toLowerCase();
    const key = Object.hasOwn(aliases, lower) ? aliases[lower]!.toLowerCase() : lower;
    return { word, sound: Object.hasOwn(dictionary, key) ? dictionary[key] : key };
  });
}

export function lineComparator(script: string, aliases: Record<string, string> = {}) {
  const expected = tokens(script, aliases);
  if (!expected.length) throw new InputError("Supply a spoken script");
  return (transcript: string) => {
    const heard = tokens(transcript, aliases);
    if (!heard.length || /\[(?:inaudible|unclear|unintelligible)\]/i.test(transcript))
      return { status: "unclear" as const, edits: [] };
    // Unit-cost edit distance. Walk back through ties diagonally to report substitutions.
    const distance = Array.from({ length: expected.length + 1 }, (_, i) =>
      Array.from({ length: heard.length + 1 }, (_, j) => i + j),
    );
    for (let i = 1; i <= expected.length; i++)
      for (let j = 1; j <= heard.length; j++) {
        distance[i]![j] = Math.min(
          distance[i - 1]![j]! + 1,
          distance[i]![j - 1]! + 1,
          distance[i - 1]![j - 1]! + Number(expected[i - 1]!.sound !== heard[j - 1]!.sound),
        );
      }
    const edits: WordEdit[] = [];
    let i = expected.length,
      j = heard.length;
    while (i || j) {
      const cost = distance[i]![j]!;
      const a = expected[i - 1],
        b = heard[j - 1];
      if (a && b && cost === distance[i - 1]![j - 1]! + Number(a.sound !== b.sound)) {
        if (a.sound !== b.sound) edits.push({ kind: "changed", expected: a.word, heard: b.word });
        i--;
        j--;
      } else if (a && cost === distance[i - 1]![j]! + 1) {
        edits.push({ kind: "missing", expected: a.word });
        i--;
      } else {
        edits.push({ kind: "added", heard: b!.word });
        j--;
      }
    }
    return {
      status: edits.length ? ("mismatch" as const) : ("pass" as const),
      edits: edits.reverse(),
    };
  };
}
