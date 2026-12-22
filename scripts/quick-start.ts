// The timed quick start: runs docs/quick-start.md's shell blocks, in order and as
// written, in a fresh Godot game repository, against core installed from its release tarball, and times them against the bar of a first committed asset in 10 minutes.
//
//   node scripts/quick-start.ts --release <dir> [--out <timing.json>] [--godot <path>]
//
// <dir> holds the tarballs the release packs; the run takes core's (clockgrove-assetgrove-<v>.tgz).
// Before the first command the runner does what the doc lists under "You need" and what an
// operator does outside the repository, untimed: a game repository holding a Godot project, core's
// tarball in `assetgrove-release/` beside it, and the developer settings (docs/settings.md) at
// $ASSETGROVE_CONFIG with `headless.operator`, the scripted provider and the provider script's
// approval. A doc line ending in `# timed-run: <id>` runs MARKS[id] instead; MARKS is the only
// place the run and the doc differ. The doc installs from npm; the run's `install` installs the
// release run's tarball, so it times a release before it is published.
//
// The timing (JSON at --out, quick-start-timing.json by default) holds each command's wall time
// and the time spent inside the scripted provider's calls. The run fails, exit 1, when a command
// exits non-zero or prints a Godot error line, or when the first command to the commit takes more
// than 10 minutes. A real provider's generation time is not in this run: the report names it beside
// the bar, not in it.
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { scriptIdentity } from "../src/approvals.ts";
import { refusedVariables } from "../src/env.ts";
import { formatLine } from "../src/formats.ts";
import { keyFreeEnv } from "../src/redact.ts";

/** The bar: the first command to the commit, in milliseconds. */
export const BAR_MS = 10 * 60 * 1000;

/** The marker a doc line ends with when the run takes its scripted equivalent instead. */
export const MARKER = /\s+#\s*timed-run:\s*([a-z][a-z0-9-]*)\s*$/;

/**
 * The marker list: each marked doc line's scripted equivalent. `$ASSETGROVE_QUICK_START_PROVIDER`
 * is the approved provider script; the run sets it.
 */
export const MARKS: Readonly<Record<string, string>> = {
  // The doc's npm install, of the tarball this release run packed instead of the registry's.
  install: "npm install -D --save-exact ../assetgrove-release/clockgrove-assetgrove-*.tgz",
  // The doc's own-model steps start a new project, so the run gives them one beside the game, with the
  // door.glb and the doc's door.json that a person would bring.
  "own-profile": "npx assetgrove init --directory ../door --profile-preset model-3d",
  "own-model":
    "npx assetgrove stage-source --source ../door/door.glb --spec ../door/door.json --profile ../door/.assetgrove/profile.json --runs ../door/.assetgrove/runs --digital-source-type digitalCreation",
  // No terminal or Claude Code here: the run checks that the server command `keys` registers starts.
  register: 'node "$PWD/node_modules/@clockgrove/assetgrove/dist/cli.js" mcp --help',
  plan: 'npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md --profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --provider-script "$ASSETGROVE_QUICK_START_PROVIDER"',
  apply:
    'npx assetgrove apply .assetgrove/runs/fern-plan.json --provider-script "$ASSETGROVE_QUICK_START_PROVIDER"',
  // A person reads the run from apply's output; the run asks `runs list` for apply's run.
  pick: `npx assetgrove pick --run "$(npx assetgrove runs list --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).runs.find((run) => run.command === "apply").runDir')" --candidate c1 --target .`,
};

export interface DocCommand {
  /** The line as the doc has it, continuations joined. */
  doc: string;
  /** The marker's id, when the line carries one. */
  mark?: string;
}

/**
 * A fence the run would not read that still holds shell: another shell language's tag, or a `~~~`
 * fence. The doc writes its commands in ```sh blocks only, so none can be skipped unseen.
 */
const OTHER_SHELL_FENCE =
  /^[ \t]*(?:```[ \t]*(?:bash|shell|zsh|console|terminal|shell-?session|sh-session)\b|~~~[ \t]*(?:sh|bash|shell|zsh|console|terminal|shell-?session|sh-session)\b).*$/gim;

/**
 * The doc's `sh` blocks' lines, in order: continuations joined, blank lines left out. Throws on a
 * block in another shell language, which the run would otherwise skip while the doc still lists it.
 */
export function docCommands(markdown: string): DocCommand[] {
  const commands: DocCommand[] = [];
  const text = markdown.replace(/\r\n/g, "\n");
  const other = [...text.matchAll(OTHER_SHELL_FENCE)].map((fence) => fence[0].trim());
  if (other.length > 0)
    throw new Error(
      `The quick start opens ${other.join(", ")}: the timed run reads only \`\`\`sh blocks, so write its commands in those`,
    );
  for (const block of text.matchAll(/^[ \t]*```sh\n([\s\S]*?)^[ \t]*```/gm))
    for (const raw of block[1]!.replace(/[ \t]*\\\n\s*/g, " ").split("\n")) {
      const doc = raw.trim();
      if (doc === "" || doc.startsWith("#")) continue;
      const mark = MARKER.exec(doc)?.[1];
      commands.push(mark === undefined ? { doc } : { doc, mark });
    }
  return commands;
}

export interface RunCommand extends DocCommand {
  /** What the run executes: the doc's line, or its mark's scripted equivalent. */
  run: string;
}

/**
 * The commands the run executes: each doc line as written, a marked one swapped for its entry in
 * `marks`. Throws on a marker with no entry and an entry no line carries, so the list and the doc
 * cannot drift apart.
 */
export function runCommands(
  markdown: string,
  marks: Readonly<Record<string, string>> = MARKS,
): RunCommand[] {
  const commands = docCommands(markdown);
  const used = new Set<string>();
  const run = commands.map((command) => {
    if (command.mark === undefined) return { ...command, run: command.doc };
    const swap = marks[command.mark];
    if (swap === undefined)
      throw new Error(
        `the doc marks "${command.doc}" ${command.mark}, which the marker list lacks`,
      );
    if (used.has(command.mark))
      throw new Error(`the doc marks two lines ${command.mark}; each mark names one line`);
    used.add(command.mark);
    return { ...command, run: swap };
  });
  const unused = Object.keys(marks).filter((id) => !used.has(id));
  if (unused.length > 0)
    throw new Error(`the marker list has ${unused.join(", ")}, which no line of the doc carries`);
  return run;
}

/** The index of the one command that commits: where the timed span ends. */
export function commitIndex(commands: readonly DocCommand[]): number {
  const at = commands.flatMap((command, i) => (/\bgit commit\b/.test(command.doc) ? [i] : []));
  if (at.length !== 1) throw new Error(`the doc has ${at.length} git commit lines, not one`);
  return at[0]!;
}

/** Godot's error lines in a command's output (`ERROR:`, `SCRIPT ERROR:`, `USER ERROR:`, ...). */
export function godotErrors(output: string): string[] {
  return output.split(/\r?\n/).filter((line) => /^\s*(?:[A-Z]+ )?ERROR:/.test(line));
}

export interface CommandTiming {
  doc: string;
  /** The scripted equivalent run in its place, for a marked line. */
  run?: string;
  ms: number;
  /** Time inside the scripted provider's calls during this command. */
  providerMs: number;
  exitCode: number | null;
  /** Godot error lines in its output. */
  errors?: string[];
}

export interface Timing {
  format: "assetgrove-quick-start-timing/1";
  passed: boolean;
  /** Why it failed, when it did. */
  failure?: string;
  bar: { ms: number; what: string };
  /** First command's start to the commit's end; undefined when the run stopped before it. */
  toCommitMs?: number;
  /** Time inside the scripted provider's calls in that span, and its share of it. */
  providerWaitMs: number;
  providerShare?: number;
  realProvider: string;
  versions: Record<string, string>;
  startedAt: string;
  commands: CommandTiming[];
}

const REAL_PROVIDER =
  "Not in the bar: this run uses the scripted provider, which answers at once. A real provider's generation time adds to it, and is reported beside the bar, not in it.";

const repo = fileURLToPath(new URL("..", import.meta.url));

function packageVersion(dir: string): { name: string; version: string } {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
}

/** The spec the doc tells a person to save as door.json. */
export function doorSpec(markdown: string): string {
  const spec = /save `(\{[^`]*\})` as `door\.json`/.exec(markdown)?.[1];
  if (spec === undefined) throw new Error("the doc no longer gives door.json's spec");
  return spec;
}

/** A closed door as a `.glb`: a box 1 m wide, 2 m high and 5 cm deep, standing on the ground. */
export function doorModel(): Uint8Array {
  const [x, y, z] = [0.5, 2, 0.025];
  // One face per direction, its corners counter-clockwise from outside.
  const faces: Array<[number[], number[][]]> = [
    [
      [0, 0, 1],
      [
        [-x, 0, z],
        [x, 0, z],
        [x, y, z],
        [-x, y, z],
      ],
    ],
    [
      [0, 0, -1],
      [
        [x, 0, -z],
        [-x, 0, -z],
        [-x, y, -z],
        [x, y, -z],
      ],
    ],
    [
      [1, 0, 0],
      [
        [x, 0, z],
        [x, 0, -z],
        [x, y, -z],
        [x, y, z],
      ],
    ],
    [
      [-1, 0, 0],
      [
        [-x, 0, -z],
        [-x, 0, z],
        [-x, y, z],
        [-x, y, -z],
      ],
    ],
    [
      [0, 1, 0],
      [
        [-x, y, z],
        [x, y, z],
        [x, y, -z],
        [-x, y, -z],
      ],
    ],
    [
      [0, -1, 0],
      [
        [-x, 0, -z],
        [x, 0, -z],
        [x, 0, z],
        [-x, 0, z],
      ],
    ],
  ];
  const positions = Buffer.from(
    Float32Array.from(faces.flatMap(([, corners]) => corners.flat())).buffer,
  );
  const normals = Buffer.from(
    Float32Array.from(faces.flatMap(([normal]) => [normal, normal, normal, normal].flat())).buffer,
  );
  const indices = Buffer.from(
    Uint16Array.from(faces.flatMap((_, f) => [0, 1, 2, 0, 2, 3].map((i) => f * 4 + i))).buffer,
  );
  const views = [positions, normals, indices];
  const bin = Buffer.concat(views);
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "door", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.45, 0.28, 0.15, 1] } }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 24,
        type: "VEC3",
        min: [-x, 0, -z],
        max: [x, y, z],
      },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
    bufferViews: views.map((view, i) => ({
      buffer: 0,
      byteOffset: views.slice(0, i).reduce((sum, v) => sum + v.length, 0),
      byteLength: view.length,
    })),
    buffers: [{ byteLength: bin.length }],
  });
  const chunk = (type: string, data: Buffer, fill: number) => {
    const body = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const chunks = Buffer.concat([chunk("JSON", Buffer.from(json), 0x20), chunk("BIN\0", bin, 0)]);
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "latin1");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + chunks.length, 8);
  return Buffer.concat([header, chunks]);
}

/** The tarball name `pnpm pack` gives a package: `@scope/name` → `scope-name-<version>.tgz`. */
export const tarballName = (pkg: { name: string; version: string }): string =>
  `${pkg.name.replace("@", "").replace("/", "-")}-${pkg.version}.tgz`;

/** Runs one line with bash in `cwd`, echoing its output; resolves with its exit code and output. */
function runLine(
  line: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn("bash", ["-eo", "pipefail", "-c", line], { cwd, env });
    let output = "";
    const keep = (chunk: Buffer, to: NodeJS.WriteStream) => {
      output += chunk.toString("utf8");
      to.write(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => keep(chunk, process.stdout));
    child.stderr.on("data", (chunk: Buffer) => keep(chunk, process.stderr));
    child.on("error", (error) => {
      output += String(error);
      done({ code: null, output });
    });
    child.on("close", (code) => done({ code, output }));
  });
}

function providerMsSoFar(log: string): number {
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .reduce((sum, line) => sum + (JSON.parse(line) as { ms: number }).ms, 0);
}

function which(command: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(dir, command);
    if (dir !== "" && existsSync(path)) return realpathSync(path);
  }
  return undefined;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      release: { type: "string" },
      out: { type: "string", default: "quick-start-timing.json" },
      godot: { type: "string" },
    },
  });
  if (values.release === undefined) throw new Error("--release <dir> is required");
  const out = resolve(values.out);
  const godot = values.godot ?? which("godot");
  if (godot === undefined) throw new Error("no godot on PATH; pass --godot <path>");

  const doc = readFileSync(join(repo, "docs", "quick-start.md"), "utf8");
  const commands = runCommands(doc);
  const commit = commitIndex(commands);

  // What the doc lists under "You need", and the operator's settings outside the repository.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-quick-start-")));
  const game = join(root, "my-game");
  const release = join(root, "assetgrove-release");
  const operator = join(root, "operator");
  // A fresh machine's home: Git's global config, npm's and Godot's user folders start empty.
  const home = join(root, "home");
  for (const dir of [game, release, home, join(operator, "state")])
    mkdirSync(dir, { recursive: true });
  const core = packageVersion(repo);
  copyFileSync(resolve(values.release, tarballName(core)), join(release, tarballName(core)));

  const identity = {
    GIT_AUTHOR_NAME: "Quick Start",
    GIT_AUTHOR_EMAIL: "quick-start@example.test",
    GIT_COMMITTER_NAME: "Quick Start",
    GIT_COMMITTER_EMAIL: "quick-start@example.test",
  };
  const setup = async (line: string) => {
    const { code, output } = await runLine(line, game, { ...process.env, ...identity });
    if (code !== 0) throw new Error(`setup: ${line} exited ${code}\n${output}`);
  };
  writeFileSync(
    join(game, "project.godot"),
    'config_version=5\n\n[application]\n\nconfig/name="My Game"\n',
  );
  await setup("git init --quiet && git add -A && git commit --quiet -m 'A Godot game'");

  // The model and spec the doc's own-model steps start from.
  const door = join(root, "door");
  mkdirSync(door);
  await setup("git init --quiet ../door");
  writeFileSync(join(door, "door.glb"), doorModel());
  writeFileSync(join(door, "door.json"), doorSpec(doc));

  // The provider script, outside the repository, resolving core's test kit from the game's install.
  const provider = join(operator, "provider.mjs");
  copyFileSync(join(repo, "scripts", "quick-start-provider.mjs"), provider);
  symlinkSync(join(game, "node_modules"), join(operator, "node_modules"), "junction");
  const approved = scriptIdentity(provider);
  const calls = join(operator, "calls.jsonl");
  const settings = join(operator, "settings.json");
  writeFileSync(
    settings,
    `${JSON.stringify(
      {
        format: formatLine("settings"),
        stateDir: join(operator, "state"),
        headless: { operator: "ci:quick-start" },
        providers: { scripted: { adapter: "scripted", limit: { kind: "prepaid", usd: 100 } } },
        // The machine's own proxy, if it has one, as an operator would allow it.
        environment: { allow: refusedVariables([], process.env) },
        commands: {
          approved: [
            {
              hash: approved.hash,
              kind: approved.kind,
              argv: approved.argv,
              cwd: approved.cwd,
              note: "the timed quick start's provider script",
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  );
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      Object.entries(keyFreeEnv(process.env)).filter(([name]) => !name.startsWith("XDG_")),
    ),
    ...identity,
    HOME: home,
    ASSETGROVE_CONFIG: settings,
    ASSETGROVE_QUICK_START_PROVIDER: provider,
    ASSETGROVE_QUICK_START_CALLS: calls,
  };

  const timing: Timing = {
    format: "assetgrove-quick-start-timing/1",
    passed: false,
    bar: { ms: BAR_MS, what: "the first command of docs/quick-start.md to its git commit" },
    providerWaitMs: 0,
    realProvider: REAL_PROVIDER,
    versions: { [core.name]: core.version, godot: basename(godot) },
    startedAt: new Date().toISOString(),
    commands: [],
  };
  const first = performance.now();
  for (const [i, command] of commands.entries()) {
    process.stdout.write(`\n$ ${command.run}\n`);
    const providerBefore = providerMsSoFar(calls);
    const start = performance.now();
    const { code, output } = await runLine(command.run, game, env);
    const errors = godotErrors(output);
    timing.commands.push({
      doc: command.doc,
      ...(command.mark !== undefined && { run: command.run }),
      ms: Math.round(performance.now() - start),
      providerMs: Math.round(providerMsSoFar(calls) - providerBefore),
      exitCode: code,
      ...(errors.length > 0 && { errors }),
    });
    if (i === commit) {
      timing.toCommitMs = Math.round(performance.now() - first);
      timing.providerWaitMs = Math.round(providerMsSoFar(calls));
      timing.providerShare = timing.toCommitMs > 0 ? timing.providerWaitMs / timing.toCommitMs : 0;
    }
    if (code !== 0 || errors.length > 0) {
      timing.failure = `\`${command.doc}\` ${code !== 0 ? `exited ${code}` : `printed ${errors.length} Godot error line(s)`}`;
      break;
    }
  }
  if (timing.failure === undefined && (timing.toCommitMs ?? Infinity) > BAR_MS)
    timing.failure = `the first command to the commit took ${timing.toCommitMs} ms, over the bar of ${BAR_MS} ms`;
  timing.passed = timing.failure === undefined;
  writeFileSync(out, `${JSON.stringify(timing, null, 2)}\n`);

  const seconds = (ms: number | undefined) => (ms === undefined ? "-" : (ms / 1000).toFixed(1));
  process.stdout.write(
    `\nquick start: ${seconds(timing.toCommitMs)} s to the commit (bar ${BAR_MS / 1000} s), ` +
      `${seconds(timing.providerWaitMs)} s of it waiting on the provider` +
      `${timing.providerShare === undefined ? "" : ` (${(timing.providerShare * 100).toFixed(1)}%)`}; ` +
      `${timing.passed ? "passed" : `failed: ${timing.failure}`}\ntiming: ${out}\n`,
  );
  return timing.passed ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(
        `quick start: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    },
  );
