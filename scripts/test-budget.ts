// The test budget (issue #567): a change may add net test lines up to half its net production lines
// plus 150.
//
//   pnpm test:budget
//
// Lines come from `git diff --numstat` between the base and HEAD, text files only: test lines under
// test/ and packages/*/test, production lines under src/ and packages/*/src. The base is
// PENDULUM_BASE_SHA, else the merge-base of HEAD with origin/main. The only exceptions are owner
// decisions recorded in test-budget.json, and an entry lifts the budget only of the change that adds it.
import { spawnSync } from "node:child_process";

const TEST = /^(test|packages\/[^/]+\/test)\//;
const PRODUCTION = /^(src|packages\/[^/]+\/src)\//;

interface Exception {
  allowance: number;
  decision: string;
  reason: string;
}

function git(cwd: string, args: string[]): string {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.trim()}`);
  return run.stdout;
}

function exceptions(text: string | undefined): Exception[] {
  if (text === undefined) return [];
  const list = (JSON.parse(text) as { exceptions?: unknown }).exceptions ?? [];
  if (!Array.isArray(list)) throw new Error("test-budget.json: exceptions must be a list");
  return list.map((entry: Partial<Exception>, i) => {
    if (
      typeof entry.allowance !== "number" ||
      typeof entry.reason !== "string" ||
      typeof entry.decision !== "string" ||
      !/^https:\/\/\S+$/.test(entry.decision)
    ) {
      throw new Error(
        `test-budget.json: exception ${i} needs allowance, reason and the owner's decision URL`,
      );
    }
    return entry as Exception;
  });
}

export function budget(root: string, env: NodeJS.ProcessEnv = process.env) {
  const base = env.PENDULUM_BASE_SHA || git(root, ["merge-base", "HEAD", "origin/main"]).trim();
  let tests = 0;
  let production = 0;
  for (const row of git(root, ["diff", "--numstat", "--no-renames", base, "HEAD"]).split("\n")) {
    const [added, deleted, path] = row.split("\t");
    if (path === undefined || added === "-") continue;
    const net = Number(added) - Number(deleted);
    if (TEST.test(path)) tests += net;
    else if (PRODUCTION.test(path)) production += net;
  }
  const at = (commit: string) => {
    const show = spawnSync("git", ["show", `${commit}:test-budget.json`], {
      cwd: root,
      encoding: "utf8",
    });
    return exceptions(show.status === 0 ? show.stdout : undefined);
  };
  const onBase = new Set(at(base).map((e) => JSON.stringify(e)));
  const added = at("HEAD").filter((e) => !onBase.has(JSON.stringify(e)));
  const allowance = added.reduce((sum, e) => sum + e.allowance, 0);
  const limit = 0.5 * Math.max(0, production) + 150 + allowance;
  return { base, tests, production, allowance, limit, ok: tests <= limit };
}

if (import.meta.main) {
  const r = budget(process.cwd());
  console.log(
    `net test lines ${r.tests}, net production lines ${r.production} since ${r.base.slice(0, 12)}; ` +
      `budget 0.5 x max(0, ${r.production}) + 150${r.allowance > 0 ? ` + ${r.allowance} (test-budget.json)` : ""} = ${r.limit}`,
  );
  if (!r.ok) {
    console.error(`over the test budget by ${r.tests - r.limit} lines`);
    process.exit(1);
  }
}
