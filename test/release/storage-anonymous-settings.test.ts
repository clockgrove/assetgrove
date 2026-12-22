import { writeSettings } from "../fixtures/env.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSettings } from "../../src/settings.ts";

test("anonymous destinations are allowed for public media only", () => {
  const root = { use: "media" };
  const media = { uri: "https://example.test/art", auth: { kind: "anonymous" } };
  const stores = { media };
  writeSettings({ storage: { stores, public: root } });
  const settings = loadSettings().storage!;
  assert.deepEqual(settings.public, root);
  assert.equal(settings.stores["media"]!.access, "read");
  for (const role of ["store", "runs"]) {
    writeSettings({ storage: { stores, [role]: root } });
    assert.throws(() => loadSettings(), { code: "settings_invalid" });
  }
});

test("anonymous stores refuse writable access, embedded credentials and non-loopback HTTP", () => {
  for (const definition of [
    { uri: "https://example.test", access: "read-write" },
    { uri: "https://user@example.test" },
    { uri: "http://example.test" },
    { uri: "s3://example" },
  ]) {
    writeSettings({
      storage: { stores: { media: { ...definition, auth: { kind: "anonymous" } } } },
    });
    assert.throws(() => loadSettings(), { code: "settings_invalid" });
  }
});
