// Per-test-file coverage (issue #567):
//
//   pnpm test:coverage --out <dir> [--jobs <n>] [<test file>...]
//
// runs each test file (every *.test.ts under test/ and packages/*/test, or the files named) in its own
// `node --test` with Node's built-in coverage and its own NODE_V8_COVERAGE directory, so CLI children
// the test spawns count too. It writes <dir>/files/<file>.lcov per test file, <dir>/merged.lcov and
// <dir>/summary.json (each file's exit status and skipped count), and a failing file's TAP output
// beside its lcov. Only files under src/ and
// packages/*/src are kept. A pack's test files run from the pack's folder with its source condition,
// as its own `pnpm test` does, so the pack needs its own install.
import { spawn } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { fromV8, mergeLcov, parseLcov, writeLcov, type Lcov } from "./lcov.ts";

export const TEST_GLOBS = ["test/**/*.test.ts", "packages/*/test/**/*.test.ts"];
const PRODUCTION = /^(src|packages\/[^/]+\/src)\//;

export interface FileResult {
  status: number | null;
  skipped: number;
}

export interface Coverage {
  /** Test file (relative to the root, with `/`) to its lcov and result. */
  files: Map<string, FileResult & { lcov: Lcov }>;
  merged: Lcov;
  skipped: number;
}

const slash = (path: string) => path.split(sep).join("/");

export function testFiles(root: string): string[] {
  return TEST_GLOBS.flatMap((pattern) =>
    globSync(pattern, { cwd: root, exclude: (p) => /(^|[\\/])node_modules$/.test(p) }),
  )
    .map(slash)
    .filter((file) => !file.includes("/node_modules/"))
    .sort();
}

const lcovName = (file: string) => `files/${file.replaceAll("/", "__")}.lcov`;

/**
 * Maps an lcov SF path, written relative to the run's folder, to a production path relative to the
 * root, or undefined for anything else. `aliases` are other checkouts whose files count as the root's.
 */
function productionPath(cwd: string, roots: string[]) {
  return (sf: string) => {
    const abs = resolve(cwd, sf);
    for (const root of roots) {
      const rel = slash(relative(root, abs));
      if (!rel.startsWith("..") && !isAbsolute(rel)) return PRODUCTION.test(rel) ? rel : undefined;
    }
    return undefined;
  };
}

function runFile(
  root: string,
  out: string,
  file: string,
  roots: string[],
): Promise<FileResult & { lcov: Lcov }> {
  const pack = /^packages\/[^/]+\//.exec(file)?.[0];
  const cwd = pack === undefined ? root : join(root, pack);
  if (pack !== undefined && !existsSync(join(cwd, "node_modules"))) {
    throw new Error(`${file}: install ${pack} first (pnpm install in its folder)`);
  }
  const v8 = join(out, "v8", file.replaceAll("/", "__"));
  const lcovPath = join(out, lcovName(file));
  const tapPath = join(out, `${lcovName(file)}.tap`);
  rmSync(v8, { recursive: true, force: true });
  mkdirSync(v8, { recursive: true });
  const args = [
    ...(pack === undefined ? [] : ["--conditions=assetgrove-source"]),
    "--test",
    "--experimental-test-coverage",
    "--test-reporter=lcov",
    `--test-reporter-destination=${lcovPath}`,
    "--test-reporter=tap",
    `--test-reporter-destination=${tapPath}`,
    pack === undefined ? file : file.slice(pack.length),
  ];
  // A run started from inside a test would otherwise report to that test's runner, not to the files.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // Code read from Node's compile cache can lose its block coverage.
  delete env.NODE_COMPILE_CACHE;
  env.NODE_DISABLE_COMPILE_CACHE = "1";
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: "ignore",
      env: { ...env, NODE_V8_COVERAGE: v8 },
    });
    child.on("error", fail);
    child.on("close", (status) => {
      const map = productionPath(cwd, roots);
      const branches = fromV8(v8, map);
      rmSync(v8, { recursive: true, force: true });
      const tap = existsSync(tapPath) ? readFileSync(tapPath, "utf8") : "";
      if (status === 0) rmSync(tapPath, { force: true });
      const skipped = Number([...tap.matchAll(/^# skipped (\d+)$/gm)].at(-1)?.[1] ?? 0);
      const text = existsSync(lcovPath) ? readFileSync(lcovPath, "utf8") : "";
      const lines = parseLcov(text, map);
      for (const entries of lines.values()) {
        for (const key of entries.keys()) if (!key.startsWith("DA:")) entries.delete(key);
      }
      const lcov = mergeLcov([lines, branches]);
      writeFileSync(lcovPath, writeLcov(lcov));
      done({ status, skipped, lcov });
    });
  });
}

export async function runCoverage(
  root: string,
  out: string,
  options: {
    files?: string[];
    jobs?: number;
    aliases?: string[];
    log?: (line: string) => void;
  } = {},
): Promise<Coverage> {
  const files = options.files ?? testFiles(root);
  const roots = [root, realpathSync(root), ...(options.aliases ?? [])];
  mkdirSync(join(out, "files"), { recursive: true });
  const results = new Map<string, FileResult & { lcov: Lcov }>();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++]!;
      const result = await runFile(root, out, file, roots);
      results.set(file, result);
      options.log?.(`${result.status === 0 ? "ok" : `exit ${result.status}`}  ${file}`);
    }
  };
  const jobs = options.jobs ?? Math.max(1, Math.floor(availableParallelism() / 2));
  await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));
  // A file that failed among the others runs once more alone: under load, a test with a deadline can
  // fail, and a failing file's coverage is incomplete.
  for (const [file, result] of [...results].filter(([, r]) => r.status !== 0)) {
    options.log?.(`again, alone (exit ${result.status}): ${file}`);
    results.set(file, await runFile(root, out, file, roots));
  }
  const sorted = new Map([...results].sort(([a], [b]) => a.localeCompare(b)));
  const merged = mergeLcov([...sorted.values()].map((r) => r.lcov));
  const skipped = [...sorted.values()].reduce((sum, r) => sum + r.skipped, 0);
  writeFileSync(join(out, "merged.lcov"), writeLcov(merged));
  const summary = Object.fromEntries(
    [...sorted].map(([file, r]) => [
      file,
      { lcov: lcovName(file), status: r.status, skipped: r.skipped },
    ]),
  );
  writeFileSync(
    join(out, "summary.json"),
    `${JSON.stringify({ skipped, files: summary }, null, 2)}\n`,
  );
  return { files: sorted, merged, skipped };
}

/** Reads what runCoverage wrote to `out`. */
export function readCoverage(out: string): Coverage {
  const summary = JSON.parse(readFileSync(join(out, "summary.json"), "utf8")) as {
    skipped: number;
    files: Record<string, FileResult & { lcov: string }>;
  };
  const files = new Map(
    Object.entries(summary.files).map(([file, r]) => [
      file,
      {
        status: r.status,
        skipped: r.skipped,
        lcov: parseLcov(readFileSync(join(out, r.lcov), "utf8")),
      },
    ]),
  );
  return {
    files,
    merged: parseLcov(readFileSync(join(out, "merged.lcov"), "utf8")),
    skipped: summary.skipped,
  };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" }, jobs: { type: "string" } },
  });
  if (values.out === undefined) {
    console.error("usage: pnpm test:coverage --out <dir> [--jobs <n>] [<test file>...]");
    process.exit(2);
  }
  const root = process.cwd();
  const coverage = await runCoverage(root, resolve(values.out), {
    files: positionals.length > 0 ? positionals.map(slash) : undefined,
    jobs: values.jobs === undefined ? undefined : Number(values.jobs),
    log: (line) => console.log(line),
  });
  const failed = [...coverage.files].filter(([, r]) => r.status !== 0).map(([file]) => file);
  console.log(
    `${coverage.files.size} test files, ${coverage.skipped} skipped tests; lcov in ${values.out}`,
  );
  if (failed.length > 0) {
    console.error(`failing test files:\n  ${failed.join("\n  ")}`);
    process.exit(1);
  }
}
