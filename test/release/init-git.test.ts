import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BLOCK_RULES } from "../../src/gitlfs.ts";
import { BIBLE_PATH, GITIGNORE_RULES, PROFILE_PATH } from "../../src/init.ts";
import { cli } from "../../src/testing/cli.ts";
import { git } from "../fixtures/git.ts";

test("init --git-only fills missing rules in the edited profile's library and leaves project edits intact", async (t) => {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "init-git-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  git(dir, ["init", "-q"]);
  const args = ["init", "--directory", dir, "--json"];
  assert.equal((await cli(args)).code, 0);
  const profile = join(dir, PROFILE_PATH);
  const bible = join(dir, BIBLE_PATH);
  const current = JSON.parse(await readFile(profile, "utf8"));
  const edited = JSON.stringify({ ...current, library: { root: "art" } });
  await writeFile(profile, edited);
  await writeFile(bible, "edited bible");
  await mkdir(join(dir, "art"), { recursive: true });
  const ignore = join(dir, ".gitignore");
  const attributes = join(dir, "art", ".gitattributes");
  const partial = `*.ogg -filter\r\n${BLOCK_RULES[0]}\r\n# custom\r\n`;
  await writeFile(attributes, "\uFEFF" + partial);
  const prefix = `custom/\r\n ${GITIGNORE_RULES[1]}\r\n`;
  await writeFile(ignore, prefix + GITIGNORE_RULES[0]);
  args.push("--git-only");
  const preview = await cli([...args, "--preview"]);
  assert.equal(preview.code, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).apply.mcp.arguments.gitOnly, true);
  assert.equal(await readFile(attributes, "utf8"), "\uFEFF" + partial);
  const repaired = await cli(args);
  assert.equal(repaired.code, 0, repaired.stderr);
  assert.equal(
    await readFile(attributes, "utf8"),
    `\uFEFF${BLOCK_RULES.slice(1).join("\r\n")}\r\n${partial}`,
  );
  assert.equal(await readFile(ignore, "utf8"), `${prefix}${GITIGNORE_RULES.join("\r\n")}\r\n`);
  assert.equal(await readFile(profile, "utf8"), edited);
  assert.equal(await readFile(bible, "utf8"), "edited bible");
  assert.deepEqual(
    JSON.parse((await cli(args)).stdout).files.map((f: { status: string }) => f.status),
    ["unchanged", "unchanged"],
  );
});
