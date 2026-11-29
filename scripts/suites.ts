// The two core test suites (issue #596). test/suites.json lists every *.test.ts file under test/ once
// and assigns it to the change suite (`pnpm test`, every change) or the release suite (`pnpm test:release`,
// per release and weekly; `pnpm test:all` runs both). A change file lives directly in test/ and names
// the one reason it runs on every change; a release file lives in test/release/ and names none.
// test/spawn-allowlist.json lists each change file that still spawns `assetgrove mcp`, with why.
// `node scripts/suites.ts` prints what is wrong and exits 1, or prints the change suite's size;
// test/suites.test.ts runs the same check in the change suite.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SUITES_FILE = "test/suites.json";
/** The change files that still spawn `assetgrove mcp`, each with its reason (issue #574). */
export const SPAWN_ALLOWLIST_FILE = "test/spawn-allowlist.json";
export const RELEASE_DIR = "test/release";

/** The change suite's ceiling on top-level tests. */
export const CHANGE_CAP = 450;

/** Each rule a change must keep: `must-have:<item>`. */
export const MUST_HAVES = [
  "cap-comparisons", // run, daily and work-item cap comparisons
  "reserve-before-call",
  "paid-provider-no-limit",
  "finished-run-not-paid-twice",
  "locks", // run and library locks
  "tracked-key-refusal",
  "redaction",
  "refused-env",
  "provider-script-approval",
  "tracked-extension-entry",
  "prompt-policy-cuts",
  "format-too-new",
  "exit-codes",
  "json-shape",
  "mcp-equals-cli",
  "mcp-read-only-refusals",
] as const;

/** One end-to-end flow per command family: `spine:<family>`. */
export const SPINES = [
  "still-pick", // still stage → pick
  "sheet-animation",
  "character-3d",
  "audio",
  "library-check-rebuild",
  "request-change",
  "init",
  "search",
  "mcp-session",
] as const;

/** Every reason a change entry may carry. */
export const REASONS: ReadonlySet<string> = new Set([
  "contract",
  ...MUST_HAVES.map((item) => `must-have:${item}`),
  ...SPINES.map((family) => `spine:${family}`),
]);

export interface SuiteEntry {
  file: string;
  suite: "change" | "release";
  reason?: string;
}

/** The suite a file's location puts it in. */
export function suiteOf(file: string): "change" | "release" {
  return file.startsWith(`${RELEASE_DIR}/`) ? "release" : "change";
}

/**
 * Top-level tests in a test file's source: each `test(`, `it(`, `describe(` or `suite(` call that
 * starts a line (with `.skip`, `.only` or `.todo`), which is how every core test file declares them.
 */
export function topLevelTests(source: string): number {
  return source.match(/^(?:test|it|describe|suite)(?:\.(?:skip|only|todo))?\(/gmu)?.length ?? 0;
}

/**
 * What is wrong with `listed` (test/suites.json's parsed content) for these test files, whose source
 * `read` returns: a file unlisted, listed twice or listed but missing; a suite that is unknown or
 * disagrees with the file's folder; a file deeper than test/ or test/release/, which no suite runs;
 * a change entry without one allowed reason, or a release entry with one; a must-have item or spine
 * family no change file covers; and a change suite over CHANGE_CAP.
 */
export function suiteProblems(
  listed: unknown,
  files: readonly string[],
  read: (file: string) => string,
): string[] {
  if (!Array.isArray(listed)) return [`${SUITES_FILE} must be an array of entries`];
  const problems: string[] = [];
  const present = new Set(files);
  const seen = new Set<string>();
  const covered = new Set<string>();
  let changeTests = 0;
  for (const [index, raw] of listed.entries()) {
    const entry = raw as Partial<SuiteEntry>;
    const file = entry?.file;
    if (typeof file !== "string") {
      problems.push(`entry ${index} names no file`);
      continue;
    }
    if (seen.has(file)) problems.push(`${file} is listed twice`);
    seen.add(file);
    if (!present.has(file)) problems.push(`${file} is listed but is not a test file under test/`);
    if (entry.suite !== "change" && entry.suite !== "release") {
      problems.push(`${file}: suite must be "change" or "release"`);
      continue;
    }
    if (entry.suite !== suiteOf(file)) {
      problems.push(
        entry.suite === "release"
          ? `${file} is a release file outside ${RELEASE_DIR}/`
          : `${file} is a change file inside ${RELEASE_DIR}/`,
      );
    }
    if (entry.suite === "release") {
      if (entry.reason !== undefined) problems.push(`${file}: a release file carries no reason`);
      continue;
    }
    if (typeof entry.reason !== "string" || !REASONS.has(entry.reason)) {
      problems.push(`${file}: a change file needs one reason from the allowed set`);
    } else covered.add(entry.reason);
    if (present.has(file)) changeTests += topLevelTests(read(file));
  }
  for (const file of files) {
    if (!seen.has(file)) problems.push(`${file} is not listed`);
    // scripts/test.ts runs test/*.test.ts and test/release/*.test.ts, so a deeper file never runs.
    if (!/^test\/(?:release\/)?[^/]+\.test\.ts$/u.test(file)) {
      problems.push(`${file} is not directly in test/ or ${RELEASE_DIR}/, so no suite runs it`);
    }
  }
  for (const item of MUST_HAVES) {
    if (!covered.has(`must-have:${item}`)) problems.push(`no change file covers must-have:${item}`);
  }
  for (const family of SPINES) {
    if (!covered.has(`spine:${family}`)) problems.push(`no change file covers spine:${family}`);
  }
  if (changeTests > CHANGE_CAP) {
    problems.push(`the change suite has ${changeTests} top-level tests, over ${CHANGE_CAP}`);
  }
  return problems;
}

/**
 * A test source that starts `assetgrove mcp` as a process: `"mcp"` as the CLI's first argument
 * (`["src/cli.ts", "mcp"`, `[cliPath, "mcp"`, `cli(["mcp"]`) or the kit's `mcpServer(`.
 */
export function spawnsMcp(source: string): boolean {
  return /(?:\[|cli\.ts"\s*,|cliPath\s*,)\s*"mcp"\s*[,\]]|\.mcpServer\(/u.test(source);
}

/**
 * What is wrong with `listed` (test/spawn-allowlist.json's parsed content) for these change files:
 * a file that spawns `assetgrove mcp` unlisted, a listed file that does not (or is no change file),
 * and an entry without a reason. The MCP tests connect to the server in process
 * (src/testing/mcp.ts); a file that tests the server process itself says why here.
 */
export function spawnProblems(
  listed: unknown,
  changeFiles: readonly string[],
  read: (file: string) => string,
): string[] {
  if (!Array.isArray(listed)) return [`${SPAWN_ALLOWLIST_FILE} must be an array of entries`];
  const problems: string[] = [];
  const allowed = new Set<string>();
  for (const [index, raw] of listed.entries()) {
    const entry = raw as { file?: unknown; reason?: unknown };
    if (typeof entry?.file !== "string") {
      problems.push(`${SPAWN_ALLOWLIST_FILE}: entry ${index} names no file`);
      continue;
    }
    allowed.add(entry.file);
    if (typeof entry.reason !== "string" || entry.reason.trim() === "")
      problems.push(`${entry.file}: a spawn allowlist entry needs a reason`);
    if (!changeFiles.includes(entry.file) || !spawnsMcp(read(entry.file)))
      problems.push(`${entry.file} is in ${SPAWN_ALLOWLIST_FILE} but spawns no MCP server`);
  }
  for (const file of changeFiles)
    if (!allowed.has(file) && spawnsMcp(read(file)))
      problems.push(
        `${file} spawns \`assetgrove mcp\`: connect in process (src/testing/mcp.ts) or list it in ${SPAWN_ALLOWLIST_FILE} with a reason`,
      );
  return problems;
}

/** Every *.test.ts file under `root`/test, as a repository path with `/`. */
export function testFiles(root: string): string[] {
  return readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" })
    .map((path) => `test/${path.split("\\").join("/")}`)
    .filter((path) => path.endsWith(".test.ts"))
    .sort();
}

/** The check against the repository at `root`. */
export function checkSuites(root: string): { problems: string[]; changeTests: number } {
  const listed: unknown = JSON.parse(readFileSync(join(root, SUITES_FILE), "utf8"));
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  const files = testFiles(root);
  const changeTests = files
    .filter((file) => suiteOf(file) === "change")
    .reduce((sum, file) => sum + topLevelTests(read(file)), 0);
  const spawning: unknown = JSON.parse(readFileSync(join(root, SPAWN_ALLOWLIST_FILE), "utf8"));
  const changeFiles = files.filter((file) => suiteOf(file) === "change");
  return {
    problems: [
      ...suiteProblems(listed, files, read),
      ...spawnProblems(spawning, changeFiles, read),
    ],
    changeTests,
  };
}

// Not `import.meta.main`: Node added it in 24.2.0, and package.json allows any Node 24.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { problems, changeTests } = checkSuites(process.cwd());
  for (const problem of problems) console.error(`suites: ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(
    `suites: ok; the change suite has ${changeTests} top-level tests (cap ${CHANGE_CAP})`,
  );
}
