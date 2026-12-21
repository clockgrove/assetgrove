import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { extensionContext } from "@clockgrove/assetgrove/testing";
import type { PinnedDownload, SetupContext } from "@clockgrove/assetgrove/extension";
import { MODEL_MANIFEST, modelFolder } from "@clockgrove/groveindex";
import { SearchError } from "../src/errors.ts";
import searchExtension, { searchSlot } from "../src/extension.ts";
import { makeProject } from "./helpers/project.ts";

describe("search setup", () => {
  // The bytes, the hash check and the fallback are core's pinned download (test/extension-setup.test.ts),
  // and the package's setup runs through it in test/core.test.ts.
  it("hands each missing file to the download port, pinned to GroveIndex's manifest", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ag-search-"));
    const calls: PinnedDownload[] = [];
    const extension = searchExtension(extensionContext("search"));
    const context = {
      dir,
      search: { embedder: "local" },
      download: async (file: PinnedDownload) => {
        calls.push(file);
        return join(dir, file.path);
      },
      log: () => undefined,
    } as unknown as SetupContext;
    const result = await extension.setup!(context);
    assert.equal(result["dir"], modelFolder(dir));
    assert.deepEqual(
      calls.map((c) => c.path),
      MODEL_MANIFEST.files.map((f) => `${MODEL_MANIFEST.id}/${f.path}`),
    );
    for (const [i, call] of calls.entries()) {
      assert.equal(call.version, MODEL_MANIFEST.revision);
      assert.equal(call.sha256, MODEL_MANIFEST.files[i]!.sha256);
      assert.ok(call.urls[0]!.startsWith(MODEL_MANIFEST.primaryBase));
      assert.ok(call.urls[1]!.startsWith(MODEL_MANIFEST.mirrorBase));
    }
    assert.deepEqual(extension.downloadOrigins, [
      ...new Set(
        [MODEL_MANIFEST.primaryBase, MODEL_MANIFEST.mirrorBase].map((u) => new URL(u).origin),
      ),
    ]);
    await rm(dir, { recursive: true });
  });
});

describe("the shipped manifest", () => {
  it("package.json declares each file's size in bytes", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
      assetgrove: { downloads: Array<{ path: string; bytes: number }> };
    };
    const declared = pkg.assetgrove.downloads;
    assert.deepEqual(
      declared.map((d) => d.path),
      MODEL_MANIFEST.files.map((f) => `${MODEL_MANIFEST.id}/${f.path}`),
    );
    assert.deepEqual(
      declared.map((d) => d.bytes),
      MODEL_MANIFEST.files.map((f) => f.bytes),
    );
  });

  it("package.json names the dependencies whose build scripts the install needs, each in the lockfile", async () => {
    const read = (name: string) => readFile(new URL(`../${name}`, import.meta.url), "utf8");
    const pkg = JSON.parse(await read("package.json")) as { assetgrove: { allowBuilds: string[] } };
    assert.deepEqual(pkg.assetgrove.allowBuilds, ["onnxruntime-node", "protobufjs", "sharp"]);
    const lock = await read("pnpm-lock.yaml");
    for (const name of pkg.assetgrove.allowBuilds) {
      assert.match(lock, new RegExp(`^  ${name}@\\d`, "m"), name);
    }
  });
});

describe("offline loading", () => {
  it("fails with an error naming extensions setup search and makes no network call", async () => {
    const p = await makeProject();
    const real = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (() => {
      calls++;
      throw new Error("network");
    }) as typeof fetch;
    try {
      const folder = modelFolder(join(p.stateDir, "models"));
      for (const f of MODEL_MANIFEST.files.slice(1)) {
        await mkdir(dirname(join(folder, f.path)), { recursive: true });
        await writeFile(join(folder, f.path), "x");
      }
      await assert.rejects(
        searchSlot.find({ words: "lantern", limit: 3 }, p.context({ embedder: "local" })),
        (e: unknown) => {
          assert.ok(e instanceof SearchError);
          assert.equal(e.code, "model_missing");
          assert.match(String(e.hint), /extensions setup search/);
          return true;
        },
      );
    } finally {
      globalThis.fetch = real;
    }
    assert.equal(calls, 0);
    await rm(p.root, { recursive: true });
    await rm(p.stateDir, { recursive: true });
  });
});
