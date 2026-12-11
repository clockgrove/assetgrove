/**
 * The release candidate's tarball (issue #244): the package packs at its version with its compiled
 * dist/ and its skill and nothing else, and the entry core loads imports from the packed files
 * with type stripping off, as Node runs a package under node_modules.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const pkgRoot = fileURLToPath(new URL("..", import.meta.url));
/** The version the package and core are at; the tarball must carry both as they are on main. */
const version = (dir: string) =>
  (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string }).version;
const OWN_VERSION = version(pkgRoot);
const CORE_PEER = `^${version(join(pkgRoot, "..", ".."))}`;
const FIVE_MINUTES = 5 * 60 * 1000;
/**
 * The tarball the release workflow packed and attested, which its verify job downloads into out/;
 * when out/ holds one, it is tested instead of a fresh pack.
 */
const prebuilt = releasedTarball(join(pkgRoot, "out"));

/** npm's CLI script under the running Node when it is there (npm is a .cmd file on Windows). */
function npm(args: string[], cwd: string) {
  const prefix = dirname(process.execPath);
  const script = [
    join(prefix, "node_modules", "npm", "bin", "npm-cli.js"),
    join(prefix, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ].find((path) => existsSync(path));
  const [file, argv] = script ? [process.execPath, [script, ...args]] : ["npm", args];
  return exec(file, argv, { cwd, shell: !script && process.platform === "win32" });
}

const SHIPPED_FILES = ["package.json", "README.md", "LICENSE"];
const SHIPPED_DIRS = ["dist/", "skills/"];

test("the tarball packs at its own version with dist/ and the skill, and its entry imports without type stripping", {
  timeout: FIVE_MINUTES,
}, async () => {
  const temp = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-search-pack-")));
  try {
    const packed =
      prebuilt === undefined ? await packFresh(temp) : await listPrebuilt(prebuilt, temp);
    assert.equal(packed.version, OWN_VERSION);
    const paths = packed.files;
    assert.deepEqual(
      paths.filter((p) => !SHIPPED_FILES.includes(p) && !SHIPPED_DIRS.some((d) => p.startsWith(d))),
      [],
    );
    for (const wanted of [
      "package.json",
      "README.md",
      "LICENSE",
      "dist/index.js",
      "dist/index.d.ts",
      "dist/extension.js",
      "dist/model-manifest.json",
      "skills/assetgrove-search/SKILL.md",
    ])
      assert.ok(paths.includes(wanted), `package lacks ${wanted}`);
    assert.deepEqual(
      paths.filter((p) => p.endsWith(".ts") && !p.endsWith(".d.ts")),
      [],
      "no TypeScript sources",
    );

    // The packed files, with the package's own dependencies linked beside them.
    await exec("tar", ["-xzf", packed.filename], { cwd: temp });
    const unpacked = join(temp, "package");
    symlinkSync(join(pkgRoot, "node_modules"), join(unpacked, "node_modules"), "junction");
    const manifest = JSON.parse(await readFile(join(unpacked, "package.json"), "utf8")) as {
      version: string;
      main: string;
      assetgrove: { api: number; entry: string; downloads: unknown[] };
      peerDependencies: Record<string, string>;
    };
    assert.equal(manifest.version, OWN_VERSION);
    assert.deepEqual(
      { api: manifest.assetgrove.api, entry: manifest.assetgrove.entry },
      { api: 3, entry: "./dist/extension.js" },
    );
    assert.equal(
      manifest.assetgrove.downloads.length,
      7,
      "the tarball declares the model's downloads",
    );
    assert.equal(manifest.peerDependencies["@clockgrove/assetgrove"], CORE_PEER);
    const probe = `const e = await import(${JSON.stringify(pathToFileURL(join(unpacked, manifest.assetgrove.entry)).href)});
const m = await import(${JSON.stringify(pathToFileURL(join(unpacked, manifest.main)).href)});
console.log(typeof e.default, typeof m.SearchIndex);`;
    const run = await exec(process.execPath, [
      "--no-experimental-strip-types",
      "--input-type=module",
      "-e",
      probe,
    ]);
    assert.equal(run.stdout.trim(), "function function");
  } finally {
    if (prebuilt === undefined) await rm(join(pkgRoot, "dist"), { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  }
});

interface Packed {
  /** The tarball's name in the temporary folder. */
  filename: string;
  version: string;
  /** Its files, relative to the package. */
  files: string[];
}

/** Packed the way a publish packs: no dist/ beforehand, so it can only come from prepack. */
async function packFresh(temp: string): Promise<Packed> {
  await rm(join(pkgRoot, "dist"), { recursive: true, force: true });
  const { stdout } = await npm(["pack", "--json", "--pack-destination", temp], pkgRoot);
  const [packed] = JSON.parse(stdout.slice(stdout.indexOf("["))) as Array<{
    filename: string;
    version: string;
    files: { path: string }[];
  }>;
  assert.ok(packed);
  return {
    filename: packed.filename,
    version: packed.version,
    files: packed.files.map((f) => f.path),
  };
}

/** The given tarball, copied into the temporary folder (tar is given a name, never a drive path). */
async function listPrebuilt(tarball: string, temp: string): Promise<Packed> {
  const filename = basename(tarball);
  copyFileSync(tarball, join(temp, filename));
  const { stdout } = await exec("tar", ["-tzf", filename], { cwd: temp });
  const files = stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("package/") && !line.endsWith("/"))
    .map((line) => line.slice("package/".length));
  const version = /-(\d+\.\d+\.\d+[^/]*)\.tgz$/.exec(filename)?.[1] ?? "";
  return { filename, version, files };
}

/** The one tarball in `dir`, or undefined when there is none; more than one is an error. */
function releasedTarball(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const tarballs = readdirSync(dir).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length > 1)
    throw new Error(`${dir} holds more than one tarball: ${tarballs.join(", ")}`);
  return tarballs[0] === undefined ? undefined : join(dir, tarballs[0]);
}

/**
 * Issue #969, acceptance 3 and 4, through real pnpm and core's real CLI: the packed pack added to a
 * scratch git project with an empty pnpm-lock.yaml gets past the install to the settings step, and
 * a rerun finds it installed. Only the registry document is the packed manifest (a preload answers
 * core's read of it), since no published version declares allowBuilds yet; pnpm takes the packed
 * tarball and core through overrides and everything else from the registry.
 */
test("extensions add installs the packed pack under pnpm with its declared builds allowed", {
  timeout: 2 * FIVE_MINUTES,
}, async () => {
  const temp = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-search-add-")));
  try {
    const packed =
      prebuilt === undefined ? await packFresh(temp) : await listPrebuilt(prebuilt, temp);
    const tarball = join(temp, packed.filename);
    await exec("tar", ["-xzf", packed.filename], { cwd: temp });
    const manifest = await readFile(join(temp, "package", "package.json"), "utf8");
    const project = join(temp, "game");
    const config = join(temp, "config");
    await mkdir(project);
    await mkdir(join(config, "state"), { recursive: true });
    await exec("git", ["init", "-q"], { cwd: project });
    const pm = (JSON.parse(manifest) as { packageManager: string }).packageManager;
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ name: "a-game", private: true, packageManager: pm }),
    );
    await writeFile(join(project, "pnpm-lock.yaml"), "");
    const core = join(pkgRoot, "..", "..");
    await writeFile(
      join(project, "pnpm-workspace.yaml"),
      `overrides:\n  "@clockgrove/assetgrove-search": ${JSON.stringify(`file:${tarball}`)}\n  "@clockgrove/assetgrove": ${JSON.stringify(`link:${core}`)}\n`,
    );
    const { formatLine } = await import("../../../src/formats.ts");
    await writeFile(
      join(config, "settings.json"),
      JSON.stringify({ format: formatLine("settings"), stateDir: join(config, "state") }),
    );
    const preload = join(config, "registry.mjs");
    await writeFile(
      preload,
      `const doc = ${JSON.stringify({ versions: { [OWN_VERSION]: JSON.parse(manifest) } })};
const real = globalThis.fetch;
globalThis.fetch = (url, init) => String(url).endsWith("/@clockgrove%2fassetgrove-search")
  ? Promise.resolve(new Response(JSON.stringify(doc), { status: 200 })) : real(url, init);\n`,
    );
    const add = async () => {
      const argv = ["--import", pathToFileURL(preload).href, join(core, "src", "cli.ts")];
      const env = {
        ...process.env,
        ASSETGROVE_CONFIG: join(config, "settings.json"),
        // onnxruntime-node's allowed build still runs; skip only its optional CUDA download.
        ONNXRUNTIME_NODE_INSTALL: "skip",
      };
      const run = await exec(process.execPath, [...argv, "extensions", "add", "search", "--json"], {
        cwd: project,
        env,
      }).catch((error: { code: number; stdout: string }) => error);
      const out = JSON.parse(run.stdout) as {
        exitCode: number;
        installed: boolean;
        allowedBuilds: string[];
        installCommand: string[];
        steps: Array<{ step: string; outcome: string }>;
      };
      return { ...out, steps: out.steps.map((s) => `${s.step}:${s.outcome}`) };
    };
    const allowed = ["onnxruntime-node", "protobufjs", "sharp"];
    const first = await add();
    assert.deepEqual(
      [first.exitCode, first.installed, first.allowedBuilds, first.steps],
      [8, true, allowed, ["install:done", "settings:waiting", "setup:skipped"]],
      JSON.stringify(first),
    );
    assert.deepEqual(
      first.installCommand,
      ["pnpm", "add", "-D", ...allowed.flatMap((n) => ["--allow-build", n])].concat([
        "--allow-build",
        "!cbor-extract",
        `@clockgrove/assetgrove-search@${OWN_VERSION}`,
      ]),
    );
    const again = await add();
    assert.deepEqual(
      [again.exitCode, again.installed, again.steps[0]],
      [8, true, "install:skipped"],
    );
  } finally {
    if (prebuilt === undefined) await rm(join(pkgRoot, "dist"), { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  }
});
