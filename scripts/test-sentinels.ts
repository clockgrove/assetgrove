// Sentinel mutants: `pnpm test:sentinels [name...]`. Each test/sentinels/<name>.patch breaks one
// must-have behaviour in src/. Its opening lines, before the diff, name the test files that must then
// fail (`Must fail: test/x.test.ts`). The command runs every named file in an unpatched temporary copy of
// the tree and requires it to pass. Then, for each sentinel, it copies the tree into a temporary folder, applies the patch
// there (`git apply --unidiff-zero`), runs each named file and requires it to fail. A patch that no
// longer applies fails the command. It also runs test/pinned.json, `{"test/x.test.ts": ["full test
// name", ...]}`: the tests no sentinel exercises that must stay. A pinned test that is absent or
// skipped fails the command. Names given on the command line limit it to those sentinels. Exit 0 when
// every check holds, 1 otherwise.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "node:test";

export interface Sentinel {
  name: string;
  patch: string;
  files: string[];
}

const ROOT = process.cwd();
const SENTINELS = join(ROOT, "test", "sentinels");

/** Reads one sentinel: the `Must fail:` lines before its first diff header name its test files. */
export function parseSentinel(name: string, patch: string): Sentinel {
  const head = patch.split(/^(?:diff --git |--- )/mu)[0] ?? "";
  const files = [...head.matchAll(/^Must fail:\s*(\S+)\s*$/gmu)].map((match) => match[1]!);
  return { name, patch, files };
}

/** Runs test files with `node --test` in `cwd`; resolves to the exit status and the output. */
function runTests(cwd: string, files: string[]): Promise<{ status: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", ...files], { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (status) => resolve({ status: status ?? 1, output }));
  });
}

/** A temporary copy of the checkout (tracked and unignored files), its node_modules linked in. */
function copyTree(): string {
  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr.trim()}`);
  const target = mkdtempSync(join(tmpdir(), "assetgrove-sentinel-"));
  for (const file of new Set(listed.stdout.split("\0").filter(Boolean))) {
    if (existsSync(join(ROOT, file))) cpSync(join(ROOT, file), join(target, file));
  }
  const modules = [
    "node_modules",
    ...readdirSync(join(ROOT, "packages")).map((p) => join("packages", p, "node_modules")),
  ];
  for (const dir of modules) {
    if (existsSync(join(ROOT, dir)) && existsSync(dirname(join(target, dir))))
      symlinkSync(join(ROOT, dir), join(target, dir), "junction");
  }
  return target;
}

async function checkSentinel(sentinel: Sentinel): Promise<string | undefined> {
  if (sentinel.files.length === 0) return "names no test file that must fail";
  const tree = copyTree();
  try {
    const apply = (args: string[]) =>
      spawnSync("git", ["apply", "--unidiff-zero", ...args, "-"], {
        cwd: tree,
        input: sentinel.patch,
        encoding: "utf8",
      });
    const touched = apply(["--numstat"]);
    const paths = touched.stdout.split("\n").filter(Boolean);
    const outside = paths
      .map((row) => row.split("\t")[2] ?? "")
      .filter((p) => !p.startsWith("src/"));
    if (touched.status === 0 && (paths.length === 0 || outside.length > 0))
      return `patch must change src/ only, not ${outside.join(", ") || "nothing"}`;
    const applied = apply([]);
    if (applied.status !== 0) return `patch no longer applies: ${applied.stderr.trim()}`;
    // Each named file must fail on its own, so no one file's failure stands in for another's.
    const passing: string[] = [];
    for (const file of sentinel.files) {
      if ((await runTests(tree, [file])).status === 0) passing.push(file);
    }
    if (passing.length > 0) return `${passing.join(", ")} still pass with the patch applied`;
    return undefined;
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

/** Runs the pinned files and returns a problem for each pinned test that is absent or skipped. */
export async function checkPinned(pinned: Record<string, string[]>): Promise<string[]> {
  const seen = new Map<string, "pass" | "fail" | "skip">();
  const files = Object.keys(pinned);
  const missing = files.filter((file) => !existsSync(join(ROOT, file)));
  const stream = run({
    files: files.filter((file) => !missing.includes(file)).map((f) => join(ROOT, f)),
    // Only the pinned tests run: each by its own name, the last part of its full name.
    testNamePatterns: Object.values(pinned)
      .flat()
      .map(
        (name) =>
          new RegExp(
            `^${name
              .split(" > ")
              .at(-1)!
              .replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&")}$`,
            "u",
          ),
      ),
  });
  const parents = new Map<string, string[]>(); // per file, the suite names enclosing the next test
  for await (const event of stream) {
    if (event.type === "test:start" && event.data.file) {
      const chain = parents.get(event.data.file) ?? [];
      chain[event.data.nesting] = event.data.name;
      parents.set(event.data.file, chain);
    }
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const { data } = event;
    if (!data.file) continue;
    const chain = parents.get(data.file) ?? [];
    const name = [...chain.slice(0, data.nesting), data.name].join(" > ");
    const key = `${data.file.slice(ROOT.length + 1).replaceAll("\\", "/")}\0${name}`;
    const state = data.skip || data.todo ? "skip" : event.type === "test:pass" ? "pass" : "fail";
    seen.set(key, state);
  }
  const problems = missing.map((file) => `pinned file ${file} is absent`);
  for (const [file, names] of Object.entries(pinned)) {
    if (missing.includes(file)) continue;
    for (const name of names) {
      const state = seen.get(`${file}\0${name}`);
      if (state === undefined) problems.push(`pinned test is absent: ${file} > ${name}`);
      else if (state === "skip") problems.push(`pinned test is skipped: ${file} > ${name}`);
      else if (state === "fail") problems.push(`pinned test fails: ${file} > ${name}`);
    }
  }
  return problems;
}

async function main(): Promise<number> {
  const only = new Set(process.argv.slice(2));
  const sentinels = readdirSync(SENTINELS)
    .filter((file) => file.endsWith(".patch"))
    .sort()
    .map((file) =>
      parseSentinel(file.slice(0, -".patch".length), readFileSync(join(SENTINELS, file), "utf8")),
    )
    .filter((sentinel) => only.size === 0 || only.has(sentinel.name));
  const unknown = [...only].filter((name) => !sentinels.some((s) => s.name === name));
  const problems = unknown.map((name) => `no sentinel named ${name}`);

  const named = [...new Set(sentinels.flatMap((s) => s.files))].sort();
  const absent = named.filter((file) => !existsSync(join(ROOT, file)));
  problems.push(...absent.map((file) => `named test file ${file} is absent`));
  // The clean run uses an unpatched copy made as each sentinel's is, so a named file that fails only
  // because the copy lacks something (ignored build output, `.git`) fails here, not as `caught`.
  const cleanTree = copyTree();
  const clean = await runTests(
    cleanTree,
    named.filter((file) => !absent.includes(file)),
  ).finally(() => rmSync(cleanTree, { recursive: true, force: true }));
  if (clean.status !== 0) {
    console.error(clean.output);
    problems.push("the named test files fail on the clean tree");
  } else {
    console.log(`test:sentinels: ${named.length} named test files pass in an unpatched copy`);
  }

  // A few sentinels at a time: each runs its own test processes.
  const queue = [...sentinels];
  const workers = Array.from({ length: 4 }, async () => {
    for (let sentinel = queue.shift(); sentinel; sentinel = queue.shift()) {
      const problem = await checkSentinel(sentinel);
      if (problem) problems.push(`sentinel ${sentinel.name}: ${problem}`);
      else
        console.log(`test:sentinels: ${sentinel.name} is caught by ${sentinel.files.join(", ")}`);
    }
  });
  await Promise.all(workers);

  if (only.size === 0) {
    const pinned = JSON.parse(readFileSync(join(ROOT, "test", "pinned.json"), "utf8")) as Record<
      string,
      string[]
    >;
    const pinnedProblems = await checkPinned(pinned);
    problems.push(...pinnedProblems);
    if (pinnedProblems.length === 0)
      console.log(`test:sentinels: ${Object.values(pinned).flat().length} pinned tests pass`);
  }

  for (const problem of problems) console.error(`test:sentinels: ${problem}`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
