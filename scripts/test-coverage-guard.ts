// The coverage guard (issue #567): a change that deletes tests must not drop protection.
//
//   pnpm test:coverage-guard --base <sha> [--cache <dir>] [--jobs <n>]
//
// For a change that leaves src/ and packages/*/src alone, it runs the per-file coverage
// (scripts/test-coverage.ts) on the base and on the working tree, and fails when the diff touches
// production code, when any line (DA), branch (BRDA) or function (FN) covered on the base is uncovered
// here (printing each with the base test files that covered it; such an entry is confirmed by running
// those files again on head), when a test file fails here, or when
// the number of skipped tests rises. The base's coverage is cached by base commit and platform, under
// node_modules/.cache/coverage-guard unless --cache names a folder. The base is measured twice, and an
// entry counts as covered there only when both runs cover it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { mergeLcov, type Lcov } from "./lcov.ts";
import { readCoverage, runCoverage, type Coverage } from "./test-coverage.ts";

const CONFIRMATIONS = 4;
const PRODUCTION = /^(src|packages\/[^/]+\/src)\//;

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", env, maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.trim()}`);
  return run.stdout;
}

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

/** A checkout of `sha` beside the repository, sharing its objects and Git LFS store. */
function checkOut(root: string, sha: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "coverage-guard-")));
  git(root, ["clone", "--quiet", "--shared", "--no-checkout", root, dir]);
  const lfs = resolve(root, git(root, ["rev-parse", "--git-common-dir"]).trim(), "lfs");
  const lfsConfig = existsSync(lfs) ? ["-c", `lfs.storage=${lfs}`] : [];
  git(dir, [
    ...lfsConfig,
    "-c",
    "lfs.skipdownloaderrors=true",
    "checkout",
    "--quiet",
    "--detach",
    sha,
  ]);
  // Its own installs, from its own lockfiles: a link to the checkout's would let a test that runs pnpm
  // in the base rewrite the checkout's node_modules.
  const packs = existsSync(join(root, "packages")) ? readdirSync(join(root, "packages")) : [];
  for (const install of ["", ...packs.map((p) => `packages/${p}`)]) {
    if (
      !existsSync(join(root, install, "node_modules")) ||
      !existsSync(join(dir, install, "package.json"))
    )
      continue;
    const pnpm = spawnSync(
      "pnpm",
      ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"],
      {
        cwd: join(dir, install),
        encoding: "utf8",
        shell: process.platform === "win32",
      },
    );
    if (pnpm.status !== 0)
      throw new Error(`pnpm install in the base's ${install || "root"}: ${pnpm.stderr}`);
  }
  return dir;
}

/**
 * The base's coverage, measured twice: V8 sometimes leaves a block out of its report (its lines then
 * take the enclosing count), so an entry counts as covered on the base only when both runs cover it.
 */
async function baseCoverage(
  root: string,
  sha: string,
  cache: string,
  jobs?: number,
): Promise<Coverage> {
  const dir = join(cache, `${sha}-${process.platform}-${process.arch}`);
  if (existsSync(join(dir, "summary.json"))) {
    console.log(`base coverage: cached in ${dir}`);
  } else {
    console.log(`base coverage: measuring ${sha} twice`);
    const checkout = checkOut(root, sha);
    const partial = `${dir}.partial`;
    rmSync(partial, { recursive: true, force: true });
    try {
      const aliases = [root, realpathSync(root)];
      await runCoverage(checkout, join(partial, "again"), { jobs, aliases });
      await runCoverage(checkout, partial, { jobs, aliases });
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
    renameSync(partial, dir);
  }
  const [first, second] = [readCoverage(dir), readCoverage(join(dir, "again"))];
  for (const [file, entries] of first.merged) {
    for (const [entry, hits] of entries) {
      if (hits > 0 && !((second.merged.get(file)?.get(entry) ?? 0) > 0)) entries.set(entry, 0);
    }
  }
  return first;
}

export interface Lost {
  file: string;
  entry: string;
  coveredBy: string[];
}

/** Every entry with hits on the base and none on head, with the base test files that hit it. */
export function lostEntries(base: Coverage, head: Lcov): Lost[] {
  const lost: Lost[] = [];
  for (const [file, entries] of base.merged) {
    for (const [entry, hits] of entries) {
      if (hits === 0 || (head.get(file)?.get(entry) ?? 0) > 0) continue;
      const coveredBy = [...base.files]
        .filter(([, r]) => (r.lcov.get(file)?.get(entry) ?? 0) > 0)
        .map(([test]) => test);
      lost.push({ file, entry, coveredBy });
    }
  }
  return lost;
}

export async function guard(
  root: string,
  base: string,
  options: { cache?: string; jobs?: number } = {},
) {
  const sha = git(root, ["rev-parse", "--verify", `${base}^{commit}`]).trim();
  const changed = [
    ...lines(git(root, ["diff", "--name-only", sha])),
    ...lines(git(root, ["ls-files", "--others", "--exclude-standard"])),
  ];
  const production = changed.filter((file) => PRODUCTION.test(file));
  if (production.length > 0) {
    console.error(
      `The guard measures changes that leave production code alone; this one touches:\n  ${production.join("\n  ")}`,
    );
    return 1;
  }
  const cache = options.cache ?? join(root, "node_modules", ".cache", "coverage-guard");
  const baseCov = await baseCoverage(root, sha, cache, options.jobs);
  const clean =
    git(root, ["rev-parse", "HEAD"]).trim() === sha && git(root, ["status", "--porcelain"]) === "";
  let headCov = baseCov;
  let lost: Lost[] = [];
  if (!clean) {
    console.log("head coverage: measuring the working tree");
    const out = mkdtempSync(join(tmpdir(), "coverage-guard-head-"));
    try {
      headCov = await runCoverage(root, out, { jobs: options.jobs });
      // Some paths run only on some runs (a lock contended, a timer first): an entry counts as lost
      // only when the head's versions of the base test files that covered it miss it on each of up
      // to CONFIRMATIONS more runs.
      let merged = headCov.merged;
      lost = lostEntries(baseCov, merged);
      for (let pass = 0; pass < CONFIRMATIONS && lost.length > 0; pass++) {
        const files = [...new Set(lost.flatMap((l) => l.coveredBy))].filter((f) =>
          headCov.files.has(f),
        );
        if (files.length === 0) break;
        console.log(
          `confirming ${lost.length} uncovered entries: running ${files.length} test files again`,
        );
        const again = await runCoverage(root, join(out, `again-${pass}`), {
          files,
          jobs: options.jobs,
        });
        merged = mergeLcov([merged, again.merged]);
        lost = lostEntries(baseCov, merged);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
  let status = 0;
  const failing = [...headCov.files].filter(([, r]) => r.status !== 0).map(([file]) => file);
  if (failing.length > 0) {
    console.error(
      `Test files failing on head, so its coverage is incomplete:\n  ${failing.join("\n  ")}`,
    );
    status = 1;
  }
  console.log(`${lost.length} entries covered on the base are uncovered on head`);
  for (const { file, entry, coveredBy } of lost) {
    console.log(`  ${file} ${entry}  (base: ${coveredBy.join(", ")})`);
  }
  if (lost.length > 0) status = 1;
  if (headCov.skipped > baseCov.skipped) {
    console.error(
      `Skipped tests rose from ${baseCov.skipped} on the base to ${headCov.skipped} on head`,
    );
    status = 1;
  }
  return status;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { base: { type: "string" }, cache: { type: "string" }, jobs: { type: "string" } },
  });
  if (values.base === undefined) {
    console.error("usage: pnpm test:coverage-guard --base <sha> [--cache <dir>] [--jobs <n>]");
    process.exit(2);
  }
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  process.exit(
    await guard(root, values.base, {
      cache: values.cache === undefined ? undefined : resolve(values.cache),
      jobs: values.jobs === undefined ? undefined : Number(values.jobs),
    }),
  );
}
