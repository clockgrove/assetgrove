import { git as sharedGit } from "./fixtures/git.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../scripts/gate.ts";
import {
  defaultRunner,
  listPacks,
  matrix,
  releasePlan,
  tarballName,
  tested,
  touched,
  touchedPaths,
  type Runner,
} from "../scripts/packs.ts";

const temporary: string[] = [];
after(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});

function put(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

const skill = (name: string) =>
  `---\nname: ${name}\ndescription: Load for ${name}.\n---\n# ${name}\n`;

/** A repository tree with core, two packs and one package that is not a pack. */
function tree(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "assetgrove-packs-")));
  temporary.push(root);
  put(root, "package.json", JSON.stringify({ name: "@clockgrove/assetgrove", version: "0.2.0" }));
  put(root, "src/cli.ts", "export {};\n");
  put(root, "bench/tiles/fixture.ts", 'import "./helper.ts";\nexport const x = 1;\n');
  put(root, "bench/tiles/helper.ts", "export const y = 2;\n");
  put(root, "docs/tiles.md", "# Tiles\n");
  put(root, "other/unrelated.ts", "export {};\n");
  for (const short of ["alpha-pack", "tiles-pack"]) {
    put(
      root,
      `packages/${short}/package.json`,
      JSON.stringify({
        name: `@clockgrove/${short}`,
        version: "0.3.0",
        files: ["dist", "skills"],
        assetgrove: { api: 3, entry: "./dist/extension.js" },
      }),
    );
    put(root, `packages/${short}/src/extension.ts`, "export default {};\n");
    put(root, `packages/${short}/skills/${short}-skill/SKILL.md`, skill(`${short}-skill`));
  }
  put(
    root,
    "packages/tiles-pack/test/bench.test.ts",
    [
      'import { x } from "../../../bench/tiles/fixture.ts";',
      'import "../src/extension.ts";',
      'const doc = new URL("../../../docs/tiles.md", import.meta.url);',
      'const core = await import("../../../src/cli.ts");',
      "export { x, doc, core };",
      "",
    ].join("\n"),
  );
  put(
    root,
    "packages/not-a-pack/package.json",
    JSON.stringify({ name: "plain", version: "1.0.0" }),
  );
  put(root, "packages/no-manifest/README.md", "nothing\n");
  return root;
}

test("every directory under packages/ with an assetgrove field is a pack, and the matrix holds each", () => {
  const root = tree();
  const packs = listPacks(root);
  assert.deepEqual(
    packs.map((p) => [p.dir, p.short, p.name, p.version]),
    [
      ["packages/alpha-pack", "alpha-pack", "@clockgrove/alpha-pack", "0.3.0"],
      ["packages/tiles-pack", "tiles-pack", "@clockgrove/tiles-pack", "0.3.0"],
    ],
  );
  assert.deepEqual(packs[1]!.skills, [
    { name: "tiles-pack-skill", dir: "packages/tiles-pack/skills/tiles-pack-skill" },
  ]);
  // CI's matrix is this list: a second pack appears with no workflow edit.
  assert.deepEqual(matrix(root), [
    { dir: "packages/alpha-pack", short: "alpha-pack", name: "@clockgrove/alpha-pack" },
    { dir: "packages/tiles-pack", short: "tiles-pack", name: "@clockgrove/tiles-pack" },
  ]);
});

test("this repository's list holds the search package", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const search = listPacks(root).find((p) => p.short === "assetgrove-search");
  assert.ok(search);
  assert.deepEqual(
    search.skills.map((s) => s.name),
    ["assetgrove-search"],
  );
  // The bench its tests import and the bars file they read are the leg's too.
  const paths = touchedPaths(root, search);
  for (const wanted of [
    "packages/assetgrove-search",
    "src",
    "bench/search/bench.ts",
    "docs/decisions.md",
  ])
    assert.ok(paths.includes(wanted), wanted);
});

test("a pack's leg covers what it reaches outside itself, transitively, and nothing else", () => {
  const root = tree();
  const [alpha, tiles] = listPacks(root);
  const paths = touchedPaths(root, tiles!);
  for (const wanted of [
    "packages/tiles-pack",
    "src",
    "package.json",
    "pnpm-lock.yaml",
    "bench/tiles/fixture.ts",
    "bench/tiles/helper.ts",
    "docs/tiles.md",
  ])
    assert.ok(paths.includes(wanted), wanted);
  assert.ok(!paths.some((p) => p.startsWith("other/") || p.startsWith("src/")), paths.join(", "));
  assert.ok(!touchedPaths(root, alpha!).includes("bench/tiles/fixture.ts"));
});

test("the default runner hands Git's revision syntax over unchanged on every system", () => {
  // cmd.exe reads `^` as its escape character, so `<sha>^{commit}` must not pass through it.
  const out = defaultRunner(
    [process.execPath, "-e", "process.stdout.write(process.argv[1])", "abc^{commit}"],
    process.cwd(),
  );
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, "abc^{commit}");
});

test("a leg runs when its pack, core or what it reads changed, and not for another pack's change", () => {
  const root = tree();
  const git = (...args: string[]) =>
    sharedGit(root, ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).trim();
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const [alpha, tiles] = listPacks(root);
  assert.equal(touched(root, tiles!, base), false);
  assert.deepEqual(
    matrix(root, base).map((m) => m.touched),
    [false, false],
  );

  put(root, "packages/alpha-pack/src/extension.ts", "export default { changed: true };\n");
  git("commit", "-q", "-am", "alpha");
  assert.equal(touched(root, alpha!, base), true);
  assert.equal(touched(root, tiles!, base), false);
  assert.deepEqual(
    matrix(root, base).map((m) => [m.short, m.touched]),
    [
      ["alpha-pack", true],
      ["tiles-pack", false],
    ],
  );

  const mid = git("rev-parse", "HEAD");
  put(root, "bench/tiles/helper.ts", "export const y = 3;\n");
  git("commit", "-q", "-am", "bench");
  assert.equal(touched(root, tiles!, mid), true);
  assert.equal(touched(root, alpha!, mid), false);

  const late = git("rev-parse", "HEAD");
  put(root, "src/cli.ts", "export const core = 1;\n");
  git("commit", "-q", "-am", "core");
  assert.equal(touched(root, alpha!, late), true);
  assert.equal(touched(root, tiles!, late), true);

  // No usable base: the legs run.
  assert.equal(touched(root, tiles!, "0".repeat(40)), true);
  assert.equal(touched(root, tiles!, "f".repeat(40)), true);
  assert.equal(touched(root, tiles!, ""), true);
});

test("a pack's tests run when its directory or the root dependency files changed, not for core alone", () => {
  const root = tree();
  const git = (...args: string[]) =>
    sharedGit(root, ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).trim();
  git("init", "-q");
  put(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
  put(root, "pnpm-workspace.yaml", "packages: []\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const [alpha, tiles] = listPacks(root);
  const step = (path: string, content: string) => {
    const base = git("rev-parse", "HEAD");
    put(root, path, content);
    git("commit", "-q", "-am", path);
    return matrix(root, base).map((m) => [m.short, m.touched, m.tested]);
  };

  // Core and what a pack reads outside itself: every reaching pack is checked, none is tested.
  assert.deepEqual(step("src/cli.ts", "export const core = 1;\n"), [
    ["alpha-pack", true, false],
    ["tiles-pack", true, false],
  ]);
  assert.deepEqual(step("bench/tiles/helper.ts", "export const y = 3;\n"), [
    ["alpha-pack", false, false],
    ["tiles-pack", true, false],
  ]);
  // The pack's own directory: that pack alone is tested.
  assert.deepEqual(step("packages/tiles-pack/src/extension.ts", "export default { t: 1 };\n"), [
    ["alpha-pack", false, false],
    ["tiles-pack", true, true],
  ]);
  // The root dependency files: every pack is tested.
  for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json"])
    assert.deepEqual(step(file, `${readFileSync(join(root, file), "utf8")}\n`), [
      ["alpha-pack", true, true],
      ["tiles-pack", true, true],
    ]);

  // No usable base: the tests run.
  assert.equal(tested(root, alpha!, "0".repeat(40)), true);
  assert.equal(tested(root, tiles!, ""), true);
});

test("release builds core and every pack whose version is not on the registry", () => {
  const root = tree();
  const asked: string[] = [];
  const registry = new Set([
    "@clockgrove/assetgrove",
    "@clockgrove/alpha-pack",
    "@clockgrove/alpha-pack@0.3.0",
  ]);
  const run: Runner = (argv) => {
    assert.deepEqual(argv.slice(0, 2), ["npm", "view"]);
    asked.push(argv[2]!);
    return { status: registry.has(argv[2]!) ? 0 : 1, stdout: "", stderr: "" };
  };
  const plan = releasePlan(root, run);
  assert.deepEqual(plan, [
    {
      dir: ".",
      short: "assetgrove",
      name: "@clockgrove/assetgrove",
      version: "0.2.0",
      core: true,
      tarball: "clockgrove-assetgrove-0.2.0.tgz",
      artifact: "assetgrove-0.2.0",
      onRegistry: true,
    },
    {
      dir: "packages/tiles-pack",
      short: "tiles-pack",
      name: "@clockgrove/tiles-pack",
      version: "0.3.0",
      core: false,
      tarball: "clockgrove-tiles-pack-0.3.0.tgz",
      artifact: "tiles-pack-0.3.0",
      onRegistry: false,
    },
  ]);
  assert.ok(asked.includes("@clockgrove/alpha-pack@0.3.0"));
  assert.equal(tarballName("plain", "1.0.0"), "plain-1.0.0.tgz");

  // Core's version already published: a pack whose version changed is released without core, so
  // core's refusal can't stop the pack's verify and publish.
  registry.add("@clockgrove/assetgrove@0.2.0");
  assert.deepEqual(
    releasePlan(root, run).map((t) => t.short),
    ["tiles-pack"],
  );
  // Nothing new at all: core stays, and its own steps refuse the published version.
  registry.add("@clockgrove/tiles-pack@0.3.0");
  assert.deepEqual(
    releasePlan(root, run).map((t) => t.short),
    ["assetgrove"],
  );
});

// Release's verify job runs `node --test test/package.test.ts` in each target's directory, and the
// gate's publish entry names each tarball the owner publishes (docs/release.md, issue #422).
test("every pack in this repository has its own test/package.test.ts and its tarball in the publish entry", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { entries } = JSON.parse(readFileSync(join(root, "scripts/gate-entries.json"), "utf8")) as {
    entries: { id: string; evidence?: string }[];
  };
  const publish = entries.find((e) => e.id === "publish");
  assert.ok(publish?.evidence, "the gate has a publish entry with its evidence");
  const packs = listPacks(root);
  assert.ok(packs.some((p) => p.short === "assetgrove-godot"));
  for (const pack of packs) {
    assert.ok(
      existsSync(join(root, pack.dir, "test", "package.test.ts")),
      `${pack.dir} has no test/package.test.ts for release's verify job`,
    );
    assert.ok(
      publish.evidence.includes(`${pack.name}@${VERSION}`),
      `the publish entry does not name ${pack.name}@${VERSION}`,
    );
  }
});
