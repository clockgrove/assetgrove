import { dictionary } from "cmu-pronouncing-dictionary";
import { ToWords } from "to-words";
import { InputError } from "../errors.ts";

const english = new ToWords({ localeCode: "en-US" });
export type WordEdit =
  | { kind: "missing"; expected: string }
  | { kind: "added"; heard: string }
  | { kind: "changed"; expected: string; heard: string };

function pronunciations(key: string) {
  if (!Object.hasOwn(dictionary, key)) return [key];
  const sounds = [dictionary[key]!];
  for (let i = 2; Object.hasOwn(dictionary, `${key}(${i})`); i++)
    sounds.push(dictionary[`${key}(${i})`]!);
  return sounds;
}

function tokens(text: string, aliases: Record<string, string>) {
  if (text.length > 4096) throw new InputError("Line exceeds 4096 characters");
  const words =
    text
      .normalize("NFKC")
      .replaceAll("’", "'")
      .replaceAll("−", "-")
      .match(/(?:(?<![\p{L}\d])-)?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)|\p{L}+(?:'\p{L}+)*/gu) ?? [];
  const expanded = words.flatMap((word) => {
    if (!/^-?[.\d]/.test(word)) return [word];
    const digits = word.replaceAll(",", "");
    if (digits.length > 12) throw new InputError("Number exceeds 12 characters");
    const [whole, fraction] = digits.replace(/^-/, "").split(".");
    const spoken = digits.startsWith("-") ? ["Minus"] : [];
    if (whole) spoken.push(...english.convert(whole).split(/[ -]+/));
    if (fraction) spoken.push("Point", ...Array.from(fraction, (digit) => english.convert(digit)));
    return spoken;
  });
  if (expanded.length > 256) throw new InputError("Line exceeds 256 spoken words");
  return expanded.map((word) => {
    const lower = word.toLowerCase();
    const key = Object.hasOwn(aliases, lower) ? aliases[lower]!.toLowerCase() : lower;
    return { word, sounds: pronunciations(key) };
  });
}

function differs(a: { sounds: string[] }, b: { sounds: string[] }) {
  return !a.sounds.some((sound) => b.sounds.includes(sound));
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
          distance[i - 1]![j - 1]! + Number(differs(expected[i - 1]!, heard[j - 1]!)),
        );
      }
    const edits: WordEdit[] = [];
    let i = expected.length,
      j = heard.length;
    while (i || j) {
      const cost = distance[i]![j]!;
      const a = expected[i - 1],
        b = heard[j - 1];
      if (a && b && cost === distance[i - 1]![j - 1]! + Number(differs(a, b))) {
        if (differs(a, b)) edits.push({ kind: "changed", expected: a.word, heard: b.word });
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
