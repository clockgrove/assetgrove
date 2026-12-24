import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { git } from "./git.ts";

const ROOT = join(import.meta.dirname, "../..");
const DIR = "docs/decisions/";

export function docLines(text: string) {
  let fence: { char: string; length: number } | null = null;
  return text.split(/\r?\n/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let inFence = fence !== null;
    if (marker) {
      const [run, rest] = [marker[1]!, marker[2]!];
      if (!fence && !(run[0] === "`" && rest.includes("`"))) {
        fence = { char: run[0]!, length: run.length };
        inFence = true;
      } else if (fence && run[0] === fence.char && run.length >= fence.length && !rest.trim()) {
        fence = null;
      }
    }
    const heading = inFence ? null : /^(#{1,6})\s+(.*)$/.exec(line);
    return { line, heading };
  });
}

export function decisionPages() {
  return readdirSync(join(ROOT, DIR))
    .filter((name) => name.endsWith(".md"))
    .map((name) => {
      const file = DIR + name;
      const text = readFileSync(join(ROOT, file), "utf8");
      const headings = docLines(text).flatMap(({ heading }) =>
        heading
          ? [{ level: heading[1]!.length, title: heading[2]!.replace(/\s*#*\s*$/, "").trim() }]
          : [],
      );
      return { file, text, headings };
    });
}

function slugs(titles: string[]): Set<string> {
  const seen = new Map<string, number>();
  return new Set(
    titles.map((title) => {
      const base = title
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replace(/ /g, "-");
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return n ? `${base}-${n}` : base;
    }),
  );
}

// Markdown destinations are relative to the citing file. Plain citations in code,
// messages and policy data use repository paths, including in published GitHub URLs.
const GITHUB = "https://github.com/clockgrove/assetgrove/blob/main/";
const LINK = /\]\(<?([^\s)>`]+)|(?:docs\/)?decisions(?:\.md|\/[\w.-]+\.md)(?:#[\p{L}\p{N}_#-]*)?/gu;

function* designSources(pages: Iterable<string>): Generator<[string, string]> {
  const files = new Set(
    git(ROOT, ["ls-files", "-z"])
      .split("\0")
      .filter((f) => /\.(md|[cm]?[jt]s|jsonc?|gd|ya?ml|toml|sh)$/.test(f)),
  );
  for (const file of new Set([...files, ...pages])) {
    yield [file, readFileSync(join(ROOT, file), "utf8")];
  }
}

export function brokenDesignLinks(sources?: ReadonlyMap<string, string>) {
  const pages = decisionPages();
  const index = new Map(
    pages.map(({ file, headings }) => [file, slugs(headings.map((h) => h.title))]),
  );
  const broken: string[] = [];
  for (const [file, text] of sources ?? designSources(index.keys())) {
    if (!index.has(file) && !text.includes("decisions")) continue;
    text.split(/\r?\n/).forEach((line, i) => {
      for (const match of line.matchAll(LINK)) {
        const link = match[1] ?? match[0];
        const hash = link.indexOf("#");
        const path = hash < 0 ? link : link.slice(0, hash);
        const anchor = hash < 0 ? undefined : link.slice(hash + 1);
        let target = path;
        if (path.startsWith(GITHUB)) target = path.slice(GITHUB.length);
        else if (match[1]) {
          if (/^\w+:/.test(path)) continue;
          target = path ? posix.join(posix.dirname(file), path) : file;
        }
        if ((target === DIR || target === "docs/decisions") && anchor === undefined) continue;
        if (!/(^|\/)decisions(\.md$|\/|$)/.test(target)) continue;
        const valid = index.get(target);
        if (!valid || (anchor !== undefined && !valid.has(anchor)))
          broken.push(`${file}:${i + 1} ${link}`);
      }
    });
  }
  return broken;
}
