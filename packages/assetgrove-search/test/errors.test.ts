import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { extensionContext } from "@clockgrove/assetgrove/testing";
import type { SetupContext } from "@clockgrove/assetgrove/extension";
import { GroveIndexError, type GroveIndexErrorCode } from "@clockgrove/groveindex";
import { assertSupportedPlatform, SearchError, searchError } from "../src/errors.ts";
import searchExtension from "../src/extension.ts";
import { cleanup } from "./helpers/fixture.ts";
import { makeProject } from "./helpers/project.ts";

test("assertSupportedPlatform refuses only Intel Mac", () => {
  assert.throws(
    () => assertSupportedPlatform({ platform: "darwin", arch: "x64" }),
    (e) =>
      e instanceof SearchError &&
      e.code === "extension_unavailable" &&
      e.details["reason"] === "platform",
  );
  assert.doesNotThrow(() => assertSupportedPlatform({ platform: "linux", arch: "x64" }));
  assert.doesNotThrow(() => assertSupportedPlatform({ platform: "darwin", arch: "arm64" }));
});

test("refuses on darwin-x64 with extension_unavailable, reason platform, before opening any index", async () => {
  const p = await makeProject();
  try {
    const onMac = searchExtension(extensionContext("search"), { platform: "darwin", arch: "x64" });
    assert.match(onMac.unsupported ?? "", /Intel Mac/);
    const refused = (e: unknown) =>
      e instanceof SearchError &&
      e.code === "extension_unavailable" &&
      e.details["reason"] === "platform" &&
      e.details["platform"] === "darwin" &&
      e.details["arch"] === "x64";
    await assert.rejects(onMac.search!.find({ words: "lantern", limit: 3 }, p.context()), refused);
    await assert.rejects(onMac.setup!({ search: p.context().settings } as SetupContext), refused);
    assert.equal(existsSync(join(p.stateDir, "search")), false, "nothing was opened");
  } finally {
    await cleanup(p.root, p.stateDir);
  }
});

test("maps each GroveIndex refusal to the code, hint and details core reads", () => {
  const map = (code: GroveIndexErrorCode, details: Record<string, unknown> = {}) =>
    searchError(new GroveIndexError(code, "refused", { details }));
  const expected: [GroveIndexErrorCode, string][] = [
    ["invalid_input", "invalid_input"],
    ["store_settings_invalid", "settings_invalid"],
    ["platform_unsupported", "extension_unavailable"],
    ["embedder_changed", "embedder_changed"],
    ["model_missing", "model_missing"],
    ["model_unpinned", "model_unpinned"],
    ["hash_mismatch", "hash_mismatch"],
    ["download_failed", "setup_failed"],
    ["source_unclean", "invalid_input"],
    ["store_locked", "store_locked"],
    ["unauthorized", "settings_invalid"],
    ["remote_failed", "remote_failed"],
  ];
  for (const [from, to] of expected) assert.equal(map(from).code, to, from);
  assert.match(map("embedder_changed").hint ?? "", /search index --rebuild/);
  assert.match(map("source_unclean").hint ?? "", /Commit or stash/);
  assert.match(map("model_missing").hint ?? "", /extensions setup search/);
  const missing = searchError(
    new GroveIndexError("model_missing", "Run `gidx setup` (or the MCP setup tool).", {
      details: { missing: ["model.onnx"] },
    }),
  ).message;
  assert.match(missing, /assetgrove extensions setup search/);
  assert.match(missing, /model\.onnx/);
  assert.doesNotMatch(missing, /gidx|MCP/);
  assert.match(map("unauthorized").hint ?? "", /serverKey/);
  assert.deepEqual(map("platform_unsupported", { platform: "darwin", arch: "x64" }).details, {
    reason: "platform",
    platform: "darwin",
    arch: "x64",
  });
  assert.deepEqual(map("invalid_input", { field: "colour" }).details, { field: "colour" });
});
