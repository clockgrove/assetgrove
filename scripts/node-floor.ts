// The Node floor: installs the release's five tarballs into a fresh project with npm,
// as a third-party developer would, and exercises them on the oldest Node the packages' engines allow.
//
//   node scripts/node-floor.ts --release <dir>
//
// <dir> holds the tarballs the release packs: core's (clockgrove-assetgrove-<v>.tgz) and the four
// packs'. The run installs them with npm, then runs `assetgrove --version`, `doctor --json` (its
// node prerequisite must be ok; other prerequisites may be missing and doctor's exit code is not
// judged) and a scripted dry run of init and plan, then imports each package's entry points from
// the installed copy. It fails, exit 1 with the command's output, on the first non-zero exit or
// wrong result. The scripted provider is scripts/quick-start-provider.mjs, approved as in
// scripts/quick-start.ts.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { scriptIdentity } from "../src/approvals.ts";
import { formatLine } from "../src/formats.ts";
import { keyFreeEnv } from "../src/redact.ts";
import { tarballName } from "./quick-start.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));
// The search pack declares engines.node ">=26", above this floor, so it is not run here.
const PACKS = ["godot", "icons", "tiles"].map((name) => `@clockgrove/assetgrove-${name}`);

class Failure extends Error {}

function main(): void {
  const { values } = parseArgs({ options: { release: { type: "string" } } });
  if (values.release === undefined) throw new Failure("--release <dir> is required");
  const release = resolve(values.release);
  const core = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  const tarballs = readdirSync(release)
    .filter((file) => file.endsWith(".tgz"))
    .sort();
  if (tarballs.length !== 5 || !tarballs.includes(tarballName(core)))
    throw new Failure(
      `${release} holds ${tarballs.join(", ") || "no tarballs"}, not core's ${tarballName(core)} and four packs`,
    );

  const root = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-node-floor-")));
  const project = join(root, "project");
  const operator = join(root, "operator");
  const home = join(root, "home");
  for (const dir of [project, home, join(operator, "state")]) mkdirSync(dir, { recursive: true });
  const identity = {
    GIT_AUTHOR_NAME: "Node Floor",
    GIT_AUTHOR_EMAIL: "node-floor@example.test",
    GIT_COMMITTER_NAME: "Node Floor",
    GIT_COMMITTER_EMAIL: "node-floor@example.test",
  };
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(
      Object.entries(keyFreeEnv(process.env)).filter(([name]) => !name.startsWith("XDG_")),
    ),
    ...identity,
    HOME: home,
    ASSETGROVE_CONFIG: join(operator, "settings.json"),
  };

  /** Runs a command in the project, printing it; returns its output, failing on a non-zero exit unless `anyExit`. */
  const run = (argv: string[], anyExit = false, extraEnv: NodeJS.ProcessEnv = {}): string => {
    process.stdout.write(`\n$ ${argv.join(" ")}\n`);
    const child = spawnSync(argv[0]!, argv.slice(1), {
      cwd: project,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
      timeout: 600_000,
    });
    const output = `${child.stdout}${child.stderr}`;
    if (child.error) throw new Failure(`${argv.join(" ")} did not run: ${child.error.message}`);
    if (child.status !== 0 && !anyExit)
      throw new Failure(`${argv.join(" ")} exited ${child.status}\n${output}`);
    process.stdout.write(output.length > 4000 ? `${output.slice(0, 4000)}...\n` : output);
    return child.stdout;
  };

  run(["git", "init", "--quiet"]);
  writeFileSync(join(project, "package.json"), '{ "name": "node-floor", "private": true }\n');
  // The machine's own proxy, if it has one, reaches only the registry; the commands under test see none.
  // No install scripts, as the repository installs (docs/decisions.md#language-and-tooling): the run
  // checks that the packages load without them, and onnxruntime-node's would download from NuGet.
  const proxy = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /_proxy$/i.test(name)),
  );
  run(
    [
      "npm",
      "install",
      "--save-exact",
      "--ignore-scripts",
      ...tarballs
        .filter((file) => !file.includes("assetgrove-search"))
        .map((file) => join(release, file)),
    ],
    false,
    proxy,
  );

  const provider = join(operator, "provider.mjs");
  copyFileSync(join(repo, "scripts", "quick-start-provider.mjs"), provider);
  symlinkSync(join(project, "node_modules"), join(operator, "node_modules"), "junction");
  const approved = scriptIdentity(provider);
  writeFileSync(
    join(operator, "settings.json"),
    `${JSON.stringify(
      {
        format: formatLine("settings"),
        stateDir: join(operator, "state"),
        headless: { operator: "ci:node-floor" },
        providers: { scripted: { adapter: "scripted", limit: { kind: "prepaid", usd: 100 } } },
        commands: {
          approved: [
            {
              hash: approved.hash,
              kind: approved.kind,
              argv: approved.argv,
              cwd: approved.cwd,
              note: "the Node floor run's provider script",
            },
          ],
        },
      },
      null,
      2,
    )}\n`,
  );
  const version = run(["npx", "assetgrove", "--version"]).trim();
  if (version !== core.version)
    throw new Failure(`assetgrove --version printed "${version}", not ${core.version}`);

  const doctor = run(["npx", "assetgrove", "doctor", "--json"], true);
  let report: { prerequisites?: { id: string; status: string }[] };
  try {
    report = JSON.parse(doctor);
  } catch {
    throw new Failure(`doctor --json printed no JSON:\n${doctor}`);
  }
  const node = report.prerequisites?.find((p) => p.id === "node");
  if (node?.status !== "ok")
    throw new Failure(`doctor's node prerequisite is ${JSON.stringify(node)}, not ok`);

  run([
    "npx",
    "assetgrove",
    "init",
    "--directory",
    ".",
    "--profile-preset",
    "sprite-32",
    "--style-preset",
    "cozy-storybook",
    "--world",
    "Node Floor",
  ]);
  mkdirSync(join(project, "specs"), { recursive: true });
  writeFileSync(
    join(project, "specs", "fern.json"),
    `${JSON.stringify({ kind: "still", assetId: "fern", animationFamily: "idle" })}\n`,
  );
  run([
    ..."npx assetgrove plan --spec specs/fern.json --bible .assetgrove/art-direction/BIBLE.md".split(
      " ",
    ),
    ..."--profile .assetgrove/profile.json --out .assetgrove/runs/fern-plan.json --dry-run".split(
      " ",
    ),
    "--provider-script",
    provider,
  ]);

  const installed = (name: string): string => join(project, "node_modules", ...name.split("/"));
  const imports = [`${core.name}/extension`, `${core.name}/testing`];
  for (const name of PACKS) {
    const pkg = JSON.parse(readFileSync(join(installed(name), "package.json"), "utf8")) as {
      assetgrove: { entry: string };
    };
    imports.push(name, pathToFileURL(join(installed(name), pkg.assetgrove.entry)).href);
  }
  for (const specifier of imports)
    run([
      process.execPath,
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(specifier)})`,
    ]);

  process.stdout.write(`\nnode floor: passed on Node ${process.versions.node}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  try {
    main();
  } catch (error) {
    process.stderr.write(`node floor: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
