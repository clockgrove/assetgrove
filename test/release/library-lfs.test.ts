import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { lfsObjectPath, readMedia } from "../../src/library/lfs.ts";

const enc = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const pointerText = (oid: string, size: number) =>
  `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${size}\n`;

async function fixture(): Promise<{
  repo: string;
  media: string;
  object: Uint8Array;
  oid: string;
  text: string;
}> {
  const repo = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-lfs-")));
  const object = enc("synthetic media bytes");
  const oid = hash(object);
  const text = pointerText(oid, object.length);
  await mkdir(join(repo, ".git"), { recursive: true });
  await writeFile(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  await mkdir(join(repo, "lib"), { recursive: true });
  const media = join(repo, "lib", "a.png");
  await writeFile(media, text);
  return { repo, media, oid };
}

async function store(repo: string, oid: string, bytes: Uint8Array): Promise<void> {
  const path = lfsObjectPath(join(repo, ".git"), oid);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, bytes);
}

test("a stored object that does not hash to the oid is not trusted", async () => {
  const { repo, media, oid } = await fixture();
  await store(repo, oid, enc("synthetic media bytez"));
  const read = await readMedia(media);
  assert.equal(read.kind, "lfs-pointer");
  assert.equal("bytes" in read, false);
});
