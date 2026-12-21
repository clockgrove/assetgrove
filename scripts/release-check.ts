// The release check: what a package must hold before `pnpm pack` may produce its
// tarball. Each package's `prepack` runs it after the build, so the release dry run fails on a
// missing manifest field, a long description, a relative README link, a stray file in the tarball
// or a publint error.
//
//   node scripts/release-check.ts [<dir>]   check the package in <dir> (default: the cwd)
//   node scripts/release-check.ts --all     check core and every pack
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publint } from "publint";
import { formatMessage } from "publint/utils";
import { listPacks } from "./packs.ts";

export interface Problem {
  code: string;
  detail: string;
}

export interface ManifestOptions {
  /** Whether the package is a pack, which sits in a directory of the repository. */
  pack: boolean;
  /** `engines.node` of core, which every package repeats. */
  coreNode: string;
  /** What a pack depending on `@clockgrove/groveindex` takes from it; see `groveindexOf`. */
  groveindex?: { node: string; downloads: { path: string; bytes: number }[] };
}

/**
 * The floor and the model files of the GroveIndex a pack in `dir` has installed: the pack's
 * `engines.node` is GroveIndex's, and its `assetgrove.downloads` are GroveIndex's manifest files,
 * each as `<manifest id>/<file path>` with its size.
 */
export function groveindexOf(dir: string): NonNullable<ManifestOptions["groveindex"]> {
  const manifestPath = createRequire(join(dir, "package.json")).resolve(
    "@clockgrove/groveindex/package.json",
  );
  const own = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  const model = JSON.parse(
    readFileSync(join(dirname(manifestPath), "dist", "model-manifest.json"), "utf8"),
  ) as {
    id: string;
    files: { path: string; bytes: number }[];
  };
  return {
    node: String(record(own.engines)?.node),
    downloads: model.files.map(({ path, bytes }) => ({ path: `${model.id}/${path}`, bytes })),
  };
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MAX_DESCRIPTION = 120;
const KEYWORDS = { min: 5, max: 10 };

type Manifest = Record<string, unknown>;

const record = (value: unknown): Manifest | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Manifest)
    : undefined;
const text = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

/** What `package.json` lacks or gets wrong for its npm page. */
export function manifestProblems(manifest: Manifest, options: ManifestOptions): Problem[] {
  const problems: Problem[] = [];
  const missing = (field: string) => problems.push({ code: "missing-field", detail: field });
  for (const field of ["name", "version", "description", "homepage", "license"])
    if (!text(manifest[field])) missing(field);
  // npm takes the author as "Name <email> (url)" or as an object with a name.
  if (!text(manifest.author) && !text(record(manifest.author)?.name)) missing("author");
  const repository = record(manifest.repository);
  if (!text(repository?.url)) missing("repository.url");
  if (options.pack && !text(repository?.directory)) missing("repository.directory");
  if (!text(record(manifest.bugs)?.url)) missing("bugs.url");
  // A pack built on GroveIndex takes its floor (`releaseProblems` passes it); any other repeats core's.
  const onGroveindex = "@clockgrove/groveindex" in (record(manifest.dependencies) ?? {});
  const expectedNode = options.groveindex?.node ?? (onGroveindex ? undefined : options.coreNode);
  const node = record(manifest.engines)?.node;
  if (!text(node)) missing("engines.node");
  else if (expectedNode !== undefined && node !== expectedNode)
    problems.push({
      code: "engines-mismatch",
      detail: `engines.node is ${String(node)}, ${options.groveindex ? "GroveIndex's" : "core's"} is ${expectedNode}`,
    });
  if (
    options.groveindex &&
    JSON.stringify(record(manifest.assetgrove)?.downloads) !==
      JSON.stringify(options.groveindex.downloads)
  )
    problems.push({
      code: "downloads-mismatch",
      detail:
        "assetgrove.downloads is not GroveIndex's model manifest, each file as <id>/<path> with its bytes",
    });
  const description = manifest.description;
  if (typeof description === "string" && description.length > MAX_DESCRIPTION)
    problems.push({
      code: "description-too-long",
      detail: `${description.length} characters, at most ${MAX_DESCRIPTION}`,
    });
  const keywords = manifest.keywords;
  if (!Array.isArray(keywords)) missing("keywords");
  else if (keywords.length < KEYWORDS.min || keywords.length > KEYWORDS.max)
    problems.push({
      code: "keywords-count",
      detail: `${keywords.length} keywords, ${KEYWORDS.min} to ${KEYWORDS.max} wanted`,
    });
  return problems;
}

const ABSOLUTE = /^(?:https?:\/\/|mailto:)/i;

/**
 * The README as npm renders its text: block quote and list markers taken off each line, fenced
 * code blocks (also inside a quote or a list), code spans and HTML comments left out.
 */
function renderedText(markdown: string): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.replace(/^(?:\s{0,3}>)+/, "").replace(/^\s*(?:[-*+]|\d+[.)])(?=\s)/, "");
    const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== undefined) {
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && !open[2]!.trim())
        fence = undefined;
      continue;
    }
    // A backtick fence's info string holds no backtick: "```a```" on one line is a code span.
    if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
      fence = open[1]!;
      continue;
    }
    lines.push(line);
  }
  return withoutSpansAndComments(lines.join("\n"));
}

/**
 * Text with its code spans and HTML comments left out, read once from left to right as Markdown
 * does: whichever opens first wins, so a `<!--` inside a code span starts no comment and a
 * backtick inside a comment starts no span. A backslash-escaped character is literal text, and a
 * code span ends in its paragraph: an opener with no closer before a blank line is literal text.
 */
function withoutSpansAndComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? "")) {
      out += text.slice(i, i + 2);
      i += 2;
    } else if (text[i] === "`") {
      let run = i;
      while (text[run] === "`") run++;
      const ticks = run - i;
      let close = -1;
      const blank = /\n[ \t]*\n/g;
      blank.lastIndex = run;
      const paragraphEnd = blank.exec(text)?.index ?? text.length;
      for (let j = run; j < paragraphEnd; ) {
        if (text[j] !== "`") {
          j++;
          continue;
        }
        let end = j;
        while (text[end] === "`") end++;
        if (end - j === ticks) {
          close = end;
          break;
        }
        j = end;
      }
      if (close < 0) {
        out += text.slice(i, run);
        i = run;
      } else {
        out += " ";
        i = close;
      }
    } else if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) {
        out += "<";
        i++;
      } else {
        out += " ";
        i = end + 3;
      }
    } else {
      out += text[i];
      i++;
    }
  }
  return out;
}

/** Every URL of an HTML `src`, `href` or `srcset` attribute, quoted or not. */
function attributeTargets(text: string): string[] {
  const targets: string[] = [];
  const attribute = /\b(src|href|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const m of text.matchAll(attribute)) {
    const value = (m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (m[1]!.toLowerCase() === "srcset")
      targets.push(...value.split(",").map((candidate) => candidate.trim().split(/\s+/)[0]!));
    else targets.push(value);
  }
  return targets;
}

/** Every link target in a README that does not start with `https://`, `http://` or `mailto:`. */
export function readmeProblems(markdown: string): Problem[] {
  const text = renderedText(markdown);
  const targets = [
    // Inline links and images: `[a](dest "title")`, `[a](<dest with spaces>)`.
    ...[...text.matchAll(/\]\(\s*(?:<([^>\n]*)>|([^\s)]*))/g)].map((m) => m[1] ?? m[2]!),
    // Reference definitions: `[label]: dest`, `[label]: <dest>`.
    ...[...text.matchAll(/^\s*\[[^\]\n]+\]:\s*(?:<([^>\n]*)>|(\S+))/gm)].map((m) => m[1] ?? m[2]!),
    ...attributeTargets(text),
  ];
  return targets
    .filter((target) => !ABSOLUTE.test(target))
    .map((target) => ({ code: "relative-link", detail: target }));
}

const DECLARATION = /\.d\.[cm]?ts$/;
const SOURCE = /\.[cm]?ts$/;
const TEST_DIRS = new Set(["test", "tests", "__tests__", "fixtures"]);

/** The tarball paths a user does not need: tests, fixtures, source maps and undeclared sources. */
export function tarballProblems(paths: string[]): Problem[] {
  const problems: Problem[] = [];
  for (const path of paths) {
    const segments = path.split("/");
    const name = segments.at(-1)!;
    const reason = path.endsWith(".map")
      ? "source map"
      : segments.slice(0, -1).some((s) => TEST_DIRS.has(s))
        ? "test or fixture directory"
        : /\.(?:test|spec)\./.test(name)
          ? "test file"
          : SOURCE.test(name) && !DECLARATION.test(name)
            ? "source the build does not ship"
            : undefined;
    if (reason) problems.push({ code: "tarball-file", detail: `${path} (${reason})` });
  }
  return problems;
}

function packedPaths(dir: string): string[] {
  const out = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: dir,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (out.status !== 0) throw new Error(`npm pack --dry-run failed in ${dir}: ${out.stderr}`);
  const [listing] = JSON.parse(out.stdout) as { files: { path: string }[] }[];
  return listing!.files.map((file) => file.path);
}

const readOptional = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** Every problem of the package in `dir`: manifest, README, tarball listing and publint errors. */
export async function releaseProblems(dir: string): Promise<Problem[]> {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
  const core = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Manifest;
  const coreNode = String(record(core.engines)?.node);
  const onGroveindex = "@clockgrove/groveindex" in (record(manifest.dependencies) ?? {});
  const problems = manifestProblems(manifest, {
    pack: resolve(dir) !== resolve(ROOT),
    coreNode,
    ...(onGroveindex && { groveindex: groveindexOf(dir) }),
  });
  const readme = readOptional(join(dir, "README.md"));
  if (readme === undefined) problems.push({ code: "missing-readme", detail: "README.md" });
  else problems.push(...readmeProblems(readme));
  const paths = packedPaths(dir);
  problems.push(...tarballProblems(paths));
  // The listing npm just made is what publint checks the entry points against, so it runs no
  // package manager of its own.
  const files = paths.map((path) => ({
    name: `package/${path}`,
    data: readFileSync(join(dir, path)),
  }));
  const { messages } = await publint({ pkgDir: "package", level: "error", pack: { files } });
  for (const message of messages)
    if (message.type === "error")
      problems.push({ code: "publint", detail: formatMessage(message, manifest) ?? message.code });
  return problems;
}

if (import.meta.main) {
  const arg = process.argv[2];
  const dirs =
    arg === "--all"
      ? [ROOT, ...listPacks(ROOT).map((pack) => join(ROOT, pack.dir))]
      : [resolve(arg ?? ".")];
  let failed = false;
  for (const dir of dirs) {
    for (const problem of await releaseProblems(dir)) {
      failed = true;
      process.stderr.write(`${dir}: ${problem.code}: ${problem.detail}\n`);
    }
  }
  process.exit(failed ? 1 : 0);
}
