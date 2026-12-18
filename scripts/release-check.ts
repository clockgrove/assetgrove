// The release check (issue #1207): what a package must hold before `pnpm pack` may produce its
// tarball. Each package's `prepack` runs it after the build, so the release dry run fails on a
// missing manifest field, a long description, a relative README link, a stray file in the tarball
// or a publint error.
//
//   node scripts/release-check.ts [<dir>]   check the package in <dir> (default: the cwd)
//   node scripts/release-check.ts --all     check core and every pack
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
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
  const node = record(manifest.engines)?.node;
  if (!text(node)) missing("engines.node");
  else if (node !== options.coreNode)
    problems.push({
      code: "engines-mismatch",
      detail: `engines.node is ${String(node)}, core's is ${options.coreNode}`,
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

/** Every link target in a README that does not start with `https://`, `http://` or `mailto:`. */
export function readmeProblems(markdown: string): Problem[] {
  const prose = markdown
    .replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:\n {0,3}\1[^\n]*(?=\n|$)|$)/gm, "")
    .replace(/(`+)[^`]*?\1/g, "");
  const targets = [
    ...[...prose.matchAll(/\]\(\s*<?([^)\s>]*)/g)].map((m) => m[1]!),
    ...[...prose.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)].map((m) => m[1]!),
    ...[...prose.matchAll(/\b(?:src|href)\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1]!),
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
  const problems = manifestProblems(manifest, { pack: resolve(dir) !== resolve(ROOT), coreNode });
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
