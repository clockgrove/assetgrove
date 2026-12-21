import "./fixtures/env.ts";
import { approve } from "./fixtures/env.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sha256 } from "../src/request.ts";
import { machineProxyEnv } from "./fixtures/env.ts";
import { bareGitTarget } from "./fixtures/git.ts";
import { syntheticQuadruped } from "./fixtures/quadruped.ts";
import { shelterSpec, syntheticWorld, writeStyleBible } from "./fixtures/synthetic.ts";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
// npm reaches the registry through the machine's proxy, which the fixture removed for Assetgrove.
const npmEnv = { ...process.env, ...machineProxyEnv };
const FIVE_MINUTES = 5 * 60 * 1000;
// A tarball built elsewhere (a release candidate) is installed instead of packing this checkout.
const prebuilt = process.env["ASSETGROVE_TEST_TARBALL"];

/**
 * npm, run portably: its CLI script under the running Node when it is there (on Windows `npm` is a
 * .cmd file, which execFile cannot start without a shell), else `npm` on the PATH.
 */
function npm(args: string[], options: { cwd: string }) {
  const prefix = dirname(process.execPath);
  const script = [
    join(prefix, "node_modules", "npm", "bin", "npm-cli.js"),
    join(prefix, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ].find((path) => existsSync(path));
  const [file, argv] = script ? [process.execPath, [script, ...args]] : ["npm", args];
  return exec(file, argv, { ...options, env: npmEnv });
}

/**
 * The package must hold what a user needs (the CLI, the extension API and the pack test kit with
 * their declarations, and the shared rig templates and gaits a profile names)
 * and none of the TypeScript sources or tests.
 */
function assertContents(paths: string[]): void {
  for (const wanted of [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/cli.js",
    "dist/extension/api.js",
    "dist/extension/api.d.ts",
    "dist/testing/index.js",
    "dist/testing/index.d.ts",
    "skills/assetgrove/SKILL.md",
    "skills/assetgrove/references/first-run.md",
    "policy/blocklist.json",
    "rig/README.md",
    "rig/templates/quadruped-plantigrade.json",
    "rig/templates/quadruped-digitigrade.json",
    "rig/gaits/quadruped-plantigrade-walk.json",
    "rig/gaits/quadruped-digitigrade-walk.json",
  ]) {
    assert.ok(paths.includes(wanted), `package lacks ${wanted}`);
  }
  assert.deepEqual(
    paths.filter(
      (p) =>
        (p.endsWith(".ts") && !p.endsWith(".d.ts")) ||
        p.startsWith("src/") ||
        p.startsWith("test/"),
    ),
    [],
  );
}

/** The tarball holds the manifest, the README, the licence and the four shipped directories, nothing else. */
const SHIPPED_FILES = ["package.json", "README.md", "LICENSE"];
const SHIPPED_DIRS = ["dist/", "skills/", "policy/", "rig/"];

/** Each path is one of the shipped files or under a shipped directory, and each directory is there. */
function assertOnlyShipped(paths: string[]): void {
  assert.deepEqual(
    paths.filter((p) => !SHIPPED_FILES.includes(p) && !SHIPPED_DIRS.some((d) => p.startsWith(d))),
    [],
  );
  for (const dir of SHIPPED_DIRS) {
    assert.ok(
      paths.some((p) => p.startsWith(dir)),
      `package lacks ${dir}`,
    );
  }
}

/** The tarball to install: the prebuilt one, else this checkout packed the way a publish packs it. */
async function packCore(temp: () => Promise<string>): Promise<string> {
  if (prebuilt) return resolve(prebuilt);
  // No prebuilt dist/, so the tarball's dist/ can only come from the package's own prepack script.
  await rm(join(root, "dist"), { recursive: true, force: true });
  const packDir = await temp();
  const { stdout } = await npm(["pack", "--json", "--pack-destination", packDir], { cwd: root });
  const [packed] = JSON.parse(stdout) as Array<{ filename: string; files: { path: string }[] }>;
  assert.ok(packed);
  assertContents(packed.files.map((f) => f.path));
  return join(packDir, packed.filename);
}

// With a prebuilt tarball the next test checks that tarball's own listing, and the checkout is
// neither packed nor built.
test("npm pack lists only package.json, README.md, LICENSE, dist/, skills/, policy/ and rig/", {
  timeout: FIVE_MINUTES,
  skip: prebuilt ? "ASSETGROVE_TEST_TARBALL is set" : false,
}, async () => {
  try {
    await rm(join(root, "dist"), { recursive: true, force: true });
    const { stdout } = await npm(["pack", "--dry-run", "--json"], { cwd: root });
    const [packed] = JSON.parse(stdout) as Array<{ files: { path: string }[] }>;
    assert.ok(packed);
    const paths = packed.files.map((f) => f.path);
    assertOnlyShipped(paths);
    assertContents(paths);
  } finally {
    await rm(join(root, "dist"), { recursive: true, force: true });
  }
});

test("the packed tarball installs and its bin runs without TypeScript stripping", {
  timeout: FIVE_MINUTES,
}, async () => {
  const temps: string[] = [];
  const temp = async () => {
    const dir = await mkdtemp(join(tmpdir(), "assetgrove-pkg-"));
    temps.push(dir);
    return dir;
  };
  try {
    const tarball = await packCore(temp);

    const install = await temp();
    await writeFile(join(install, "package.json"), JSON.stringify({ private: true }));
    await npm(
      ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--no-package-lock", tarball],
      { cwd: install },
    );
    await stat(join(install, "node_modules/.bin/assetgrove"));
    // The ElevenLabs SDK, about 30,000 files, the MP4 encoder and the AWS SDK peers (cloud SDK)
    // are optional peers: a default install leaves them out. Each install line names the peer version, which must be the version
    // the tests run.
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    for (const sdk of [
      "@aws-sdk/client-s3",
      "@aws-sdk/lib-storage",
      "@aws-sdk/s3-request-presigner",
      "@elevenlabs/elevenlabs-js",
      "h264-mp4-encoder",
    ]) {
      assert.equal(existsSync(join(install, "node_modules", sdk)), false);
      assert.equal(manifest.peerDependencies[sdk], manifest.devDependencies[sdk]);
    }
    assert.equal(existsSync(join(install, "node_modules/@aws-sdk")), false);
    const installed = join(install, "node_modules/@clockgrove/assetgrove");
    if (prebuilt) {
      // The installed package directory holds exactly the tarball's files.
      const entries = await readdir(installed, { recursive: true, withFileTypes: true });
      const paths = entries
        .filter((e) => e.isFile())
        .map((e) =>
          join(e.parentPath, e.name)
            .slice(installed.length + 1)
            .split(sep)
            .join("/"),
        );
      assertOnlyShipped(paths);
      assertContents(paths);
    }

    const env = { ...process.env };
    delete env["VERCEL_AI_GATEWAY_API_KEY"];
    const bin = join(installed, "dist", "cli.js");
    const run = (args: string[]) =>
      exec(process.execPath, ["--no-experimental-strip-types", bin, ...args], {
        cwd: install,
        env,
      });

    const help = await run(["--help"]);
    assert.match(help.stdout, /stage/);
    assert.match(help.stdout, /pick/);

    // The installed bin answers the structured help agents read.
    const helpJson = JSON.parse((await run(["--help", "--json"])).stdout) as {
      ok: boolean;
      usage: string;
    };
    assert.equal(helpJson.ok, true);
    assert.match(helpJson.usage, /stage/);

    // The extension API resolves through the package's exports, compiled.
    const api = await exec(
      process.execPath,
      [
        "--no-experimental-strip-types",
        "--input-type=module",
        "-e",
        'const m = await import("@clockgrove/assetgrove/extension"); const t = await import("@clockgrove/assetgrove/testing"); console.log(m.EXTENSION_API, typeof m.z.object, typeof t.runConformance, typeof t.tempProject);',
      ],
      { cwd: install, env },
    );
    assert.equal(api.stdout.trim(), "3 function function function");

    const world = await syntheticWorld();
    temps.push(world.dir);
    const spec = join(install, "spec.json");
    const bible = join(world.bibleDir, "BIBLE.md");
    const profile = join(install, "profile.json");
    const script = join(install, "script.mjs");
    await writeFile(spec, JSON.stringify(shelterSpec));
    await writeStyleBible(bible, world.bible);
    await writeFile(profile, JSON.stringify(world.profile));
    await writeFile(
      script,
      `export default { image() { throw new Error("no"); }, vision() { throw new Error("no"); } };`,
    );
    approve(script);
    const dry = await run([
      "stage",
      "--spec",
      spec,
      "--bible",
      bible,
      "--profile",
      profile,
      "--provider-script",
      script,
      "--dry-run",
      "--json",
    ]);
    const doc = JSON.parse(dry.stdout);
    assert.equal(doc.ok, true);
    assert.ok(doc.plan.calls > 0);

    // A profile names a shipped rig template and walk: the installed bin resolves both
    // inside its own package and rigs a model with them, with no template file in the project.
    const rigged = join(install, "rigged");
    await mkdir(rigged);
    const file = (name: string) => join(rigged, name);
    await writeFile(file("model.glb"), syntheticQuadruped({ digitigrade: true }));
    const digitalSourceType = "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCreation";
    await writeFile(file("provenance.json"), JSON.stringify({ calls: [], digitalSourceType }));
    await writeFile(
      file("spec.json"),
      JSON.stringify({
        kind: "character-3d",
        assetId: "kit",
        subject: "kit",
        gait: "quadruped",
        clips: ["walk"],
      }),
    );
    await writeFile(
      file("profile.json"),
      JSON.stringify({
        format: "assetgrove-target-profile/2",
        model3d: {
          format: "glb",
          budgets: { triangles: 40000, textureMaxPx: 2048, materials: 4, bones: 80, lods: 1 },
          units: "m",
          turntable: { sizePx: 64 },
          rig: { template: "assetgrove:quadruped-digitigrade", kind: "quadruped" },
          gaits: { walk: "assetgrove:quadruped-digitigrade-walk" },
        },
      }),
    );
    const rig = JSON.parse(
      (
        await run([
          "rig",
          ...["--model", file("model.glb"), "--provenance", file("provenance.json")],
          ...["--spec", file("spec.json"), "--profile", file("profile.json")],
          ...["--runs", file("runs"), "--json"],
        ])
      ).stdout,
    ) as {
      candidates: { fields: { rig: { template: string; sha256: string } } }[];
      previewsSkipped?: { candidate: string; reason: string }[];
    };
    assert.deepEqual(rig.candidates[0]?.fields.rig, {
      template: "assetgrove:quadruped-digitigrade",
      sha256: sha256(await readFile(join(installed, "rig/templates/quadruped-digitigrade.json"))),
    });
    // The optional MP4 encoder is not in the default install: the clip loops are skipped, said.
    const peer = `h264-mp4-encoder@${manifest.peerDependencies["h264-mp4-encoder"]}`;
    assert.ok(
      rig.previewsSkipped?.[0]?.reason.includes(`npm install -D ${peer}`),
      JSON.stringify(rig),
    );

    // Core works without search: installed alone, find exits 2 extension_unavailable, naming
    // the package that would fill the slot. The fixture's settings list no extension.
    await assert.rejects(
      exec(process.execPath, ["--no-experimental-strip-types", bin, "find", "lantern", "--json"], {
        cwd: install,
        env,
      }),
      (error: { code?: number; stdout?: string }) => {
        assert.equal(error.code, 2);
        const found = JSON.parse(error.stdout ?? "") as {
          ok: boolean;
          error: { code: string; message: string };
        };
        assert.equal(found.ok, false);
        assert.equal(found.error.code, "extension_unavailable");
        assert.match(found.error.message, /@clockgrove\/assetgrove-search/);
        return true;
      },
    );
    assert.equal(existsSync(join(install, "node_modules/@clockgrove/assetgrove-search")), false);

    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const version = await run(["--version"]);
    assert.equal(version.stdout.trim(), pkg.version);
  } finally {
    if (!prebuilt) await rm(join(root, "dist"), { recursive: true, force: true });
    for (const dir of temps) await rm(dir, { recursive: true, force: true });
  }
});

test("pnpm installs the packed tarball with no build to approve and its bin runs", {
  timeout: FIVE_MINUTES,
}, async () => {
  const temps: string[] = [];
  const temp = async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "assetgrove-pnpm-")));
    temps.push(dir);
    return dir;
  };
  // pnpm is a .cmd file on Windows, which execFile starts only through a shell.
  const pnpm = (args: string[], cwd: string) =>
    exec("pnpm", args, { cwd, env: npmEnv, shell: process.platform === "win32" });
  try {
    const tarball = await packCore(temp);
    const project = bareGitTarget(await temp());
    // Pin the repository's pnpm so corepack does not pick its own default for this project; an
    // older pnpm exits 0 on an ignored build, so the proof holds only under pnpm 12 or later.
    const { packageManager } = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      packageManager: string;
    };
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ private: true, packageManager }),
    );
    await writeFile(join(project, "pnpm-lock.yaml"), "");
    const pnpmVersion = (await pnpm(["--version"], project)).stdout.trim();
    assert.ok(Number(pnpmVersion.split(".")[0]) >= 12, `pnpm ${pnpmVersion} is older than 12`);

    const added = await pnpm(["add", "-D", tarball], project);
    assert.doesNotMatch(
      added.stdout + added.stderr,
      /Ignored build scripts|ERR_PNPM_IGNORED_BUILDS/,
    );
    const help = await pnpm(["exec", "assetgrove", "--help", "--json"], project);
    assert.equal((JSON.parse(help.stdout) as { ok: boolean }).ok, true);

    // Core is the only dependency, so everything under .pnpm is its production tree. A package
    // with a binding.gyp and no install script gets node-gyp run by pnpm.
    const store = join(project, "node_modules/.pnpm");
    const builds: string[] = [];
    for (const id of await readdir(store)) {
      const modules = join(store, id, "node_modules");
      if (!existsSync(modules)) continue;
      for (const entry of await readdir(modules)) {
        const names = entry.startsWith("@")
          ? (await readdir(join(modules, entry))).map((n) => `${entry}/${n}`)
          : [entry];
        for (const name of names) {
          const dir = join(modules, name);
          if (!existsSync(join(dir, "package.json"))) continue;
          const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
            version?: string;
            scripts?: Record<string, string>;
          };
          const scripts = ["preinstall", "install", "postinstall"].filter(
            (k) => manifest.scripts?.[k],
          );
          if (!scripts.length && existsSync(join(dir, "binding.gyp"))) scripts.push("node-gyp");
          for (const script of scripts) builds.push(`${name}@${manifest.version}: ${script}`);
        }
      }
    }
    assert.deepEqual([...new Set(builds)].sort(), []);
  } finally {
    if (!prebuilt) await rm(join(root, "dist"), { recursive: true, force: true });
    for (const dir of temps) await rm(dir, { recursive: true, force: true });
  }
});
