/**
 * The release candidate's tarball (as the search pack's, issue #244): the package packs at its
 * version with its compiled dist/, its build script `dist/build.gd` and its skill and nothing else,
 * and the entry core loads imports from the packed files with type stripping off, as Node runs a
 * package under node_modules, finding the build script beside it.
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
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

test("the tarball packs at its own version with dist/, the build script and the skill, and its entry imports without type stripping", {
  timeout: FIVE_MINUTES,
}, async () => {
  const temp = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-godot-pack-")));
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
      "dist/godot-release.json",
      "dist/build.gd",
      "skills/assetgrove-godot/SKILL.md",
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
      assetgrove: { api: number; entry: string };
      peerDependencies: Record<string, string>;
    };
    assert.equal(manifest.version, OWN_VERSION);
    assert.deepEqual(
      { api: manifest.assetgrove.api, entry: manifest.assetgrove.entry },
      { api: 3, entry: "./dist/extension.js" },
    );
    assert.equal(manifest.peerDependencies["@clockgrove/assetgrove"], CORE_PEER);
    const probe = `const e = await import(${JSON.stringify(pathToFileURL(join(unpacked, manifest.assetgrove.entry)).href)});
const m = await import(${JSON.stringify(pathToFileURL(join(unpacked, manifest.main)).href)});
const { existsSync } = await import("node:fs");
console.log(typeof e.default, typeof m.godotExtension, existsSync(m.BUILD_SCRIPT), Object.keys(m.projectFiles()).length);`;
    const run = await exec(process.execPath, [
      "--no-experimental-strip-types",
      "--input-type=module",
      "-e",
      probe,
    ]);
    assert.equal(run.stdout.trim(), "function function true 3");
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
