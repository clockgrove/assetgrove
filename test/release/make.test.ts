import assert from "node:assert/strict";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { make, readPicture, type Context, type Request } from "../../src/make.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../../src/metadata.ts";

const picture = { bytes: encodePng(createRaster(4, 4)), mediaType: "image/png" };
const route = { gateway: "vercel" as const, model: "paint", maxCostUsd: 1 };
const request: Request = { route, kind: "image", prompt: "synthetic subject" };
const ctx: Context = { capUsd: 1, now: () => new Date(0), signal: new AbortController().signal };

test("one recorded answer yields marked media and separate provenance for ordered roles", async (t) => {
  const logs = ["log", "info", "warn", "error"].map((k) =>
    t.mock.method(console, k as "log", () => {}),
  );
  const roles = ["piece", "style", "layout"] as const;
  const result = await make(
    {
      ...request,
      style: "synthetic recipe",
      seed: 4,
      references: roles.map((role, i) => ({ ...picture, role, label: String(i) })),
    },
    {
      ...ctx,
      provider: async (call) => {
        assert.deepEqual(call.references, [picture, picture, picture]);
        assert.ok(call.prompt.includes("synthetic recipe"));
        return { media: picture, requestId: "a", seed: 9, costUsd: 0.2 };
      },
    },
  );
  assert.ok(result.ok);
  const { provenance: p, value } = result;
  assert.deepEqual(
    p.references.map((r) => r.role),
    roles,
  );
  assert.equal(new Set(p.prompt.split("\n").slice(0, 3)).size, 3);
  assert.deepEqual(
    [p.time, p.requestId, p.seed, p.reportedSeed, p.route, result.costUsd],
    [new Date(0).toISOString(), "a", 4, 9, route, 0.2],
  );
  assert.equal(readDigitalSourceType(value.bytes, value.mediaType), DIGITAL_SOURCE_TYPES.generated);
  assert.equal(Buffer.from(value.bytes).includes("synthetic"), false);
  assert.deepEqual(
    logs.map((l) => l.mock.callCount()),
    [0, 0, 0, 0],
  );
});

test("sound effects, ambience, music and caller kinds use the same audio operation", async () => {
  for (const kind of [
    "sound-effect",
    "ambience",
    "music",
    { name: "jingle", output: "audio" },
  ] as const) {
    const result = await make(
      { ...request, kind, durationS: 3 },
      {
        ...ctx,
        provider: async (call) => {
          assert.equal(call.operation, "audio");
          assert.equal(call.durationS, 3);
          return { requestId: "a", media: { mediaType: "audio/mpeg", bytes: Uint8Array.of(1) } };
        },
      },
    );
    assert.ok(result.ok);
    assert.equal(result.value.mediaType, "audio/mpeg");
    assert.equal(result.costUsd, "unknown");
  }
});

test("a separate reader decodes caller data, absence and malformed output distinctly", async () => {
  const input = {
    picture,
    route,
    painter: "other",
    prompt: "read",
    maxOutputTokens: 50,
    decode: (value: unknown) => Number(value) + 1,
  };
  let calls = 0;
  const context = {
    ...ctx,
    provider: async () => ({ requestId: "r", costUsd: 0.1, text: ["4", "null", "!"][calls++] }),
  };
  assert.equal((await readPicture({ ...input, painter: "paint" }, context)).ok, false);
  for (const expected of [5, null, "output"]) {
    const result = await readPicture(input, context);
    assert.equal(result.ok ? result.value : result.error, expected);
    assert.equal(result.costUsd, 0.1);
  }
  assert.equal(calls, 3);
});

test("refusal and pre-abort spend zero, a provider failure is never retried", async () => {
  let calls = 0;
  const context = {
    ...ctx,
    provider: async () => {
      calls++;
      throw new Error();
    },
  };
  for (const capUsd of [NaN, -1, 0.99])
    assert.deepEqual(await make(request, { ...context, capUsd }), {
      ok: false,
      error: "cap",
      costUsd: 0,
    });
  assert.equal((await make(request, { ...context, signal: AbortSignal.abort() })).costUsd, 0);
  assert.equal(calls, 0);
  assert.equal((await make(request, { ...context, capUsd: 1.01 })).costUsd, "unknown");
  assert.equal(calls, 1);
});

test("cancellation stops waiting even when the provider ignores the signal", async () => {
  const controller = new AbortController();
  const pending = make(request, {
    ...ctx,
    signal: controller.signal,
    provider: () => new Promise(() => {}),
  });
  controller.abort(new DOMException("", "TimeoutError"));
  assert.deepEqual(await pending, { ok: false, error: "aborted", costUsd: "unknown" });
});

test("a caller can add a media kind through its provider", async () => {
  const media = { mediaType: "application/x-synthetic", bytes: Uint8Array.of(42) };
  const result = await make(
    { ...request, kind: { name: "pattern", output: "custom" } },
    { ...ctx, provider: async ({ kind }) => ({ requestId: kind, media }) },
  );
  assert.ok(result.ok);
  assert.equal(result.provenance.requestId, "pattern");
  assert.deepEqual(result.value, media);
});
