import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { OggVorbisDecoder } from "@wasm-audio-decoders/ogg-vorbis";
import type { AudioItem } from "../../src/audio/engine.ts";
import { encodeOgg } from "../../src/audio/ogg.ts";
import { readVorbisComments, vorbisComment } from "../../src/audio/vorbis-comments.ts";
import {
  developmentSigner,
  readSidecarCredentials,
  sidecarCredentialProblem,
  sidecarCredentialed,
  signSidecarCredentials,
} from "../../src/credentials.ts";
import { markProblems, markableMediaType } from "../../src/handoff/mark-check.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readMarkedCallsSha256,
  readMarkedModels,
} from "../../src/metadata.ts";

const temporary: string[] = [];
after(async () => {
  await Promise.all(temporary.map((d) => rm(d, { recursive: true, force: true })));
});
async function tempDir(): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "assetgrove-ogg-")));
  temporary.push(dir);
  return dir;
}

function tone(seconds: number, freq: number, rate = 44100): Float64Array {
  const out = new Float64Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}
const stereo = (): AudioItem => ({
  name: "loop",
  channels: [tone(1, 440), tone(1, 660)],
  sampleRate: 44100,
  bitDepth: "16",
  meta: {},
});

/** Decodes with an independent libvorbis decoder (a devDependency); core never decodes an Ogg. */
async function decode(bytes: Uint8Array) {
  const decoder = new OggVorbisDecoder();
  await decoder.ready;
  try {
    return await decoder.decodeFile(bytes);
  } finally {
    decoder.free();
  }
}

test("the AI mark is a Vorbis comment, and the mark check reads it", async () => {
  const ogg = await encodeOgg(stereo(), 4, 7);
  const marked = embedDigitalSourceType(ogg, "audio/ogg", DIGITAL_SOURCE_TYPES.generated, {
    models: ["stable-audio-2.5"],
    callsSha256: "a".repeat(64),
  });
  const comments = readVorbisComments(marked);
  assert.equal(
    vorbisComment(comments, "DIGITALSOURCETYPE"),
    DIGITAL_SOURCE_TYPES.generated,
    "the IPTC source type is a Vorbis comment",
  );
  assert.equal(vorbisComment(comments, "aisystemused"), "stable-audio-2.5");
  assert.equal(comments.vendor, readVorbisComments(ogg).vendor, "the vendor string stays");
  assert.equal(readMarkedModels(marked, "audio/ogg"), "stable-audio-2.5");
  assert.equal(readMarkedCallsSha256(marked, "audio/ogg"), "a".repeat(64));
  const decoded = await decode(marked);
  assert.deepEqual(decoded.errors, [], "the rewritten header pages still decode");
  assert.equal(decoded.samplesDecoded, 44100);
  const again = embedDigitalSourceType(marked, "audio/ogg", DIGITAL_SOURCE_TYPES.generated, {
    models: ["stable-audio-2.5"],
    callsSha256: "a".repeat(64),
  });
  assert.deepEqual(again, marked, "marking twice is stable");

  assert.equal(markableMediaType("x/rendition.ogg"), "audio/ogg");
  const expected = {
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    models: ["stable-audio-2.5"],
  } as const;
  assert.deepEqual(markProblems("a.ogg", marked, "audio/ogg", expected), []);
  assert.equal(markProblems("a.ogg", ogg, "audio/ogg", expected)[0]?.code, "mark_missing");
  const other = embedDigitalSourceType(ogg, "audio/ogg", DIGITAL_SOURCE_TYPES.human);
  assert.equal(markProblems("a.ogg", other, "audio/ogg", expected)[0]?.code, "mark_invalid");
  assert.equal(
    markProblems("a.ogg", new Uint8Array([1, 2, 3]), "audio/ogg", expected)[0]?.code,
    "mark_invalid",
  );
});

test("an Ogg carries a C2PA sidecar manifest bound to its bytes", async () => {
  const dir = await tempDir();
  const signer = await developmentSigner(dir);
  const ogg = embedDigitalSourceType(
    await encodeOgg(stereo(), 4, 9),
    "audio/ogg",
    DIGITAL_SOURCE_TYPES.generated,
    { models: ["stable-audio-2.5"] },
  );
  const claim = {
    digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
    models: ["stable-audio-2.5"],
    title: "loop.ogg",
  };
  const sidecar = await signSidecarCredentials(ogg, "audio/ogg", claim, signer, "test");
  const read = await readSidecarCredentials(sidecar, ogg);
  assert.ok(read);
  assert.deepEqual(read.failures, []);
  assert.equal(read.state, "Valid");
  assert.equal(read.actions[0]?.digitalSourceType, DIGITAL_SOURCE_TYPES.generated);
  assert.equal(read.actions[0]?.softwareAgent, "stable-audio-2.5");
  assert.equal(read.certificateSha256, signer.record.certificateSha256);
  const expected = { digitalSourceType: claim.digitalSourceType, models: claim.models };
  assert.equal(await sidecarCredentialProblem("loop.c2pa", sidecar, ogg, expected), undefined);
  // Other bytes than those signed: the binding fails.
  const changed = embedDigitalSourceType(ogg, "audio/ogg", DIGITAL_SOURCE_TYPES.generated, {
    models: ["other-model"],
  });
  assert.equal(
    (await sidecarCredentialProblem("loop.c2pa", sidecar, changed, expected))?.code,
    "credentials_mismatch",
  );
  assert.equal(
    (await sidecarCredentialProblem("loop.c2pa", undefined, ogg, expected))?.code,
    "credentials_missing",
  );
  // An existing sidecar that still holds is kept; one for other bytes is re-signed.
  assert.deepEqual(
    await sidecarCredentialed(ogg, "audio/ogg", claim, signer, "test", sidecar),
    sidecar,
  );
  const resigned = await sidecarCredentialed(changed, "audio/ogg", claim, signer, "test", sidecar);
  assert.notDeepEqual(resigned, sidecar);
  assert.equal(
    await sidecarCredentialProblem("loop.c2pa", resigned, changed, {
      digitalSourceType: claim.digitalSourceType,
      models: claim.models,
    }),
    undefined,
  );
});
