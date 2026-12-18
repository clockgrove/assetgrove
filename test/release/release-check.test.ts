/** The release check (#1207): each failure it names, and the five real packages. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { listPacks } from "../../scripts/packs.ts";
import {
  manifestProblems,
  readmeProblems,
  releaseProblems,
  tarballProblems,
} from "../../scripts/release-check.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const NODE = ">=22.12";
const good = {
  name: "@clockgrove/x",
  version: "0.1.0",
  description: "A package.",
  keywords: ["a", "b", "c", "d", "e"],
  homepage: "https://example.com",
  repository: { url: "git+https://example.com/x.git", directory: "packages/x" },
  bugs: { url: "https://example.com/issues" },
  license: "MIT",
  author: "Someone",
  engines: { node: NODE },
};
const codes = (problems: { code: string }[]) => problems.map((p) => p.code);

test("a missing field is a problem, and a complete manifest is not", () => {
  assert.deepEqual(manifestProblems(good, { pack: true, coreNode: NODE }), []);
  const { author: _author, ...without } = good;
  assert.deepEqual(codes(manifestProblems(without, { pack: true, coreNode: NODE })), [
    "missing-field",
  ]);
});

test("a description of 120 characters passes and 121 fails", () => {
  const check = (length: number) =>
    codes(
      manifestProblems(
        { ...good, description: "x".repeat(length) },
        { pack: false, coreNode: NODE },
      ),
    );
  assert.deepEqual(check(120), []);
  assert.deepEqual(check(121), ["description-too-long"]);
});

test("keywords and engines must match the rule", () => {
  const check = (patch: object) =>
    codes(manifestProblems({ ...good, ...patch }, { pack: true, coreNode: NODE }));
  assert.deepEqual(check({ keywords: ["a"] }), ["keywords-count"]);
  assert.deepEqual(check({ engines: { node: ">=20" } }), ["engines-mismatch"]);
});

test("a relative link in a README is a problem, outside code", () => {
  const md =
    '[a](https://x.y) [b](./b.md) [c](#c)\n![i](img.png)\n[r]: docs/r.md\n<a href="x.html">x</a>';
  assert.deepEqual(codes(readmeProblems(md)), Array(5).fill("relative-link"));
  assert.deepEqual(readmeProblems("[a](mailto:a@b.c)\n```\n[b](./b)\n```\n`[c](./c)`"), []);
});

test("unquoted and single-quoted HTML attributes, srcset and angle destinations are read", () => {
  const md = [
    "<a href=../../docs/x.md>Read more</a>",
    "<img src='logo.png' srcset=\"https://x.y/a.png 1x, b.png 2x\">",
    "[spaced](<docs/my file.md>)",
    "<a href=https://x.y/ok>ok</a>",
  ].join("\n");
  assert.deepEqual(
    readmeProblems(md).map((p) => p.detail),
    ["docs/my file.md", "../../docs/x.md", "logo.png", "b.png"],
  );
});

test("links in block quotes and list items count, code fenced inside them does not", () => {
  const md = [
    "> [r]: docs/r.md",
    "> > [s]: <docs/s.md>",
    "- [t]: docs/t.md",
    "> ```",
    "> [u](./u.md)",
    "> ```",
    "1. ~~~",
    "   <a href=v.md>v</a>",
    "   ~~~",
    "<!-- [w](./w.md) -->",
    "```a``` [x](https://x.y)",
  ].join("\n");
  assert.deepEqual(
    readmeProblems(md).map((p) => p.detail),
    ["docs/r.md", "docs/s.md", "docs/t.md"],
  );
});

test("comment delimiters inside code spans hide no link, and backticks inside a comment open no span", () => {
  const md = [
    "Use `<!--` and [read this](docs.md) before `-->`.",
    "<!-- a ` tick --> [y](./y.md)",
    "``a ` b`` [z](z.md) `<!--`",
  ].join("\n");
  assert.deepEqual(
    readmeProblems(md).map((p) => p.detail),
    ["docs.md", "./y.md", "z.md"],
  );
});

test("an escaped backtick opens no span, and no span reaches past a blank line", () => {
  const md = [
    "Press Ctrl+\\` to open the terminal. [Setup](./setup.md)",
    "",
    "<!-- TODO: refresh `setup` examples -->",
    "A `tick alone. [Next](next.md)",
    "",
    "Then \\\\`[span](hidden.md)`.",
  ].join("\n");
  assert.deepEqual(
    readmeProblems(md).map((p) => p.detail),
    ["./setup.md", "next.md"],
  );
});

test("a test, fixture, map or source file in a tarball listing is a problem", () => {
  const bad = ["dist/a.js.map", "test/a.js", "dist/fixtures/a.json", "dist/a.test.js", "src/a.ts"];
  assert.deepEqual(codes(tarballProblems(bad)), Array(5).fill("tarball-file"));
  assert.deepEqual(tarballProblems(["dist/a.d.ts", "dist/testing/index.js", "README.md"]), []);
});

test("publint errors fail the release check", async () => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "release-check-")));
  await mkdir(join(dir, "dist"));
  await writeFile(join(dir, "dist", "index.js"), "export {};\n");
  await writeFile(join(dir, "README.md"), "# x\n");
  const manifest = { ...good, type: "module", files: ["dist"], main: "./dist/missing.js" };
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  assert.ok(codes(await releaseProblems(dir)).includes("publint"));
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ ...manifest, main: "./dist/index.js" }),
  );
  assert.ok(!codes(await releaseProblems(dir)).includes("publint"));
});

test("the five real packages have complete manifests and absolute README links", async () => {
  const core = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  const dirs = [".", ...listPacks(ROOT).map((pack) => pack.dir)];
  assert.equal(dirs.length, 5);
  for (const dir of dirs) {
    const manifest = JSON.parse(await readFile(join(ROOT, dir, "package.json"), "utf8"));
    const readme = await readFile(join(ROOT, dir, "README.md"), "utf8");
    const problems = [
      ...manifestProblems(manifest, { pack: dir !== ".", coreNode: core.engines.node }),
      ...readmeProblems(readme),
    ];
    assert.deepEqual(problems, [], dir);
  }
});
