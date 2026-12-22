import assert from "node:assert/strict";
import { test } from "node:test";
import { ProviderError } from "../../src/errors.ts";
import { CloudflareProvider } from "../../src/gateway/cloudflare.ts";

test("Cloudflare Bria rejects other edits before forecast or dispatch", async (t) => {
  const fetch = t.mock.fn(async () => Response.json({}));
  const client = new CloudflareProvider({ apiKey: "synthetic", accountId: "synthetic", fetch });
  const frame = { mediaType: "image/png", bytes: new Uint8Array([1]) };
  const removal = { model: "bria/rmbg-3.0", prompt: "remove background", references: [frame] };
  assert.ok(client.estimate(removal, "image") > 0);
  for (const request of [
    { ...removal, prompt: "Draw a variation of it" },
    { ...removal, prompt: "remove background and change the palette" },
    { ...removal, references: [] },
    { ...removal, references: [frame, frame] },
  ]) {
    assert.throws(() => client.estimate(request, "image"), ProviderError);
    await assert.rejects(client.generateImage(request), ProviderError);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
