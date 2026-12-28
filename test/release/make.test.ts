import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { test } from "node:test";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { make, readPicture, type Context, type Request } from "../../src/make.ts";
import { DIGITAL_SOURCE_TYPES, encodePngChunk, readDigitalSourceType } from "../../src/metadata.ts";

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
    provider: async () => ({
      requestId: "r",
      costUsd: 0.1,
      text: ["4", "null", "!", "```json\n6\n```"][calls++],
    }),
  };
  assert.equal((await readPicture({ ...input, painter: "paint" }, context)).ok, false);
  for (const expected of [5, null, "output", 7]) {
    const result = await readPicture(input, context);
    assert.equal(result.ok ? result.value : result.error, expected);
    assert.equal(result.costUsd, 0.1);
  }
  assert.equal(calls, 4);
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

const privatePicture = {
  ...picture,
  bytes: Buffer.concat([
    picture.bytes.slice(0, 33),
    encodePngChunk({
      type: "iTXt",
      data: Buffer.from(
        'XML:com.adobe.xmp\0\0\0\0\0<rdf:RDF><rdf:Description dc:description="synthetic subject"/></rdf:RDF>',
      ),
    }),
    picture.bytes.slice(33),
  ]),
};
const reader = {
  picture: privatePicture,
  painter: "other",
  route,
  prompt: "read",
  decode: String,
  maxOutputTokens: 32,
};

test("generation and read-back strip reference metadata and track sent bytes", async () => {
  const sent: Uint8Array[] = [];
  const context: Context = {
    ...ctx,
    provider: async (call) => {
      sent.push(call.references[0]!.bytes);
      return { requestId: "a", text: "null", media: picture };
    },
  };
  const made = await make(
    { ...request, references: [{ ...privatePicture, role: "layout" }] },
    context,
  );
  const read = await readPicture(reader, context);
  for (const result of [made, read]) {
    assert.ok(result.ok);
    const ref = result.provenance.references[0]!;
    assert.equal(ref.sha256, hash("sha256", privatePicture.bytes));
    assert.equal(ref.sentSha256, hash("sha256", picture.bytes));
  }
  assert.deepEqual(
    sent.map((b) => Buffer.from(b)),
    [Buffer.from(picture.bytes), Buffer.from(picture.bytes)],
  );
});

test("source mark replaces provider prompt XMP", async () => {
  const result = await make(request, {
    ...ctx,
    provider: async () => ({ requestId: "a", media: privatePicture }),
  });
  assert.ok(result.ok);
  assert.equal(
    readDigitalSourceType(result.value.bytes, picture.mediaType),
    DIGITAL_SOURCE_TYPES.generated,
  );
  assert.equal(Buffer.from(result.value.bytes).includes(request.prompt), false);
});

test("reader rejects painter aliases before spending", async (t) => {
  const provider = t.mock.fn(async () => ({ requestId: "a", text: "null" }));
  const context = { ...ctx, provider };
  for (const [painter, model] of [
    ["google/nano-banana-3", "google/gemini-nano-banana-3"],
    ["google/gemini-3-flash", "google/gemini-3-flash-preview"],
    ["gpt-image-2.6-sunburst", "openai/gpt-image-2.6-sunburst"],
  ] as const) {
    const result = await readPicture({ ...reader, painter, route: { ...route, model } }, context);
    assert.deepEqual(result, { ok: false, error: "invalid", costUsd: 0 });
  }
  assert.equal(provider.mock.callCount(), 0);
});
