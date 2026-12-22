import { useSigning } from "../fixtures/signing.ts";
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { decode, encode } from "cbor2";
import { ExifTool } from "exiftool-vendored";
import jpeg from "jpeg-js";
import { failureOutcome } from "../../src/commands/result.ts";
import {
  coseSign,
  developmentSigner,
  readCredentials,
  signCredentials,
} from "../../src/credentials.ts";
import { disclose } from "../../src/disclosure.ts";
import { writeToTarget } from "../../src/handoff.ts";
import type { TargetWrite } from "../../src/handoff.ts";
import { PRESETS } from "../../src/handoff/presets/index.ts";
import type { AssetPreset, PresetRegistry } from "../../src/handoff/presets/index.ts";
import { createRaster, encodePng } from "../../src/image/raster.ts";
import { encodeWebpLossless } from "../../src/image/webp.ts";
import {
  DIGITAL_SOURCE_TYPES,
  embedDigitalSourceType,
  readDigitalSourceType,
} from "../../src/metadata.ts";
import { loadSettings, SettingsError } from "../../src/settings.ts";
import type { Provenance } from "../../src/types.ts";
import { readIndependently } from "../fixtures/c2pa-reader.ts";
import { shelterSpec, syntheticProfile } from "../fixtures/synthetic.ts";

const exiftool = new ExifTool({ maxProcs: 1 });
after(() => exiftool.end());

const generated = DIGITAL_SOURCE_TYPES.generated;
const MEDIA = "assets/source/fern/shelter";
const provenance: Provenance = {
  digitalSourceType: generated,
  generator: "sprite-strip",
  route: "scripted",
  models: ["model-a", "model-b"],
  prompt: "a prompt that never reaches the manifest",
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: [],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [],
};

function raster() {
  const r = createRaster(16, 8);
  for (let i = 0; i < r.data.length; i += 4) {
    r.data[i] = i % 251;
    r.data[i + 3] = 255;
  }
  return r;
}

const FORMATS = [
  { mediaType: "image/png", extension: "png", bytes: () => encodePng(raster()) },
  {
    mediaType: "image/jpeg",
    extension: "jpg",
    bytes: () => {
      const r = raster();
      return new Uint8Array(
        jpeg.encode({ data: Buffer.from(r.data), width: r.width, height: r.height }, 90).data,
      );
    },
  },
  { mediaType: "image/webp", extension: "webp", bytes: () => encodeWebpLossless(raster()) },
] as const;

function handoff(
  targetDir: string,
  format: (typeof FORMATS)[number],
  extra: Partial<TargetWrite> = {},
): TargetWrite {
  const profile = syntheticProfile();
  delete profile.validator;
  return {
    profile,
    spec: shelterSpec,
    bibleVersion: "v1",
    output: {
      bytes: format.bytes(),
      mediaType: format.mediaType,
      extension: format.extension,
      fields: {
        frames: { width: 16, height: 8, count: 1, durationMs: 120 },
        anchor: { x: 8, y: 8 },
        bounds: { x: 0, y: 0, width: 16, height: 8 },
      },
    },
    provenance,
    run: { runId: "r1", candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
    targetDir,
    ...extra,
  };
}

const temp = (name: string) => mkdtempSync(join(tmpdir(), `assetgrove-c2pa-${name}-`));

for (const format of FORMATS) {
  test(`${format.extension}: hand-off signs a manifest an independent reader validates`, async () => {
    await useSigning();
    const target = temp(format.extension);
    const result = await writeToTarget(handoff(target, format));
    const rel = `${MEDIA}.${format.extension}`;
    const file = join(target, rel);
    const bytes = new Uint8Array(await readFile(file));

    // Independently: exiftool's JUMBF, the COSE signature, the chain, the hashes.
    const read = await readIndependently(exiftool, file);
    assert.deepEqual(read.actions, [
      { action: "c2pa.created", digitalSourceType: generated, softwareAgent: "model-a; model-b" },
    ]);
    assert.equal(read.claimGenerator, "Assetgrove");
    assert.ok(read.signatureValid, "the COSE signature verifies with the leaf certificate");
    assert.ok(read.chainValid, "the certificate chain verifies");
    assert.ok(read.assertionsValid, "the claim's hashed URIs match the assertions");
    assert.ok(read.dataHashValid, "the data hash matches the file's bytes");
    assert.ok(!Buffer.from(bytes).includes(Buffer.from(provenance.prompt)));

    // The SDK's reader, and the IPTC mark beside the manifest.
    const sdk = await readCredentials(bytes, format.mediaType);
    assert.equal(sdk?.state, "Valid");
    assert.deepEqual(sdk?.failures, []);
    assert.equal(readDigitalSourceType(bytes, format.mediaType), generated);

    // The configured certificate signed, and the result and provenance say so.
    assert.equal(result.contentCredentials?.development, false);
    assert.equal(result.contentCredentials?.warning, undefined);
    assert.deepEqual(result.contentCredentials?.files, [rel]);
    assert.equal(read.signer.subject, "CN=Assetgrove development signer (not trusted)");
    // The profile embeds the provenance in its manifest.
    const manifest = JSON.parse(
      await readFile(join(target, "assets/manifests/fern/shelter.json"), "utf8"),
    ) as { provenance: { generated: Provenance } };
    const recorded = manifest.provenance.generated;
    assert.equal(
      recorded.contentCredentials?.certificateSha256,
      result.contentCredentials?.certificateSha256,
    );
    assert.equal(recorded.contentCredentials?.development, false);
  });

  test(`${format.extension}: re-running hand-off on an unchanged asset leaves its bytes identical`, async () => {
    await useSigning();
    const target = temp(`${format.extension}-again`);
    const file = join(target, `${MEDIA}.${format.extension}`);
    await writeToTarget(handoff(target, format));
    const first = await readFile(file);
    await writeToTarget(handoff(target, format));
    assert.ok(first.equals(await readFile(file)), "the manifest is not signed again");
    // A changed asset is signed again.
    await writeToTarget(
      handoff(target, format, { provenance: { ...provenance, models: ["model-c"] } }),
    );
    assert.ok(!first.equals(await readFile(file)));
  });
}

/** A preset that, at check time, replaces the written media with `replace(bytes)`. */
function tampering(replace: (bytes: Uint8Array) => Promise<Uint8Array>): PresetRegistry {
  const manifest = PRESETS.get("manifest") as AssetPreset;
  const tamper: AssetPreset = {
    ...manifest,
    name: "tamper",
    write: async () => [],
    check: async (context) => {
      const run = context.context["run"] as { targetDir: string };
      const file = join(run.targetDir, `${MEDIA}.png`);
      await writeFile(file, await replace(new Uint8Array(await readFile(file))));
      return [];
    },
  };
  return { presets: new Map([...PRESETS, ["tamper", tamper]]) };
}

test("a missing, invalid (wrong claim or broken signature) or mismatched manifest fails the mark check naming the file", async () => {
  await useSigning();
  const png = FORMATS[0];
  const signer = await developmentSigner(temp("other-signer"));
  const marked = embedDigitalSourceType(png.bytes(), "image/png", generated, {
    models: provenance.models,
  });
  const cases: Array<[string, (bytes: Uint8Array) => Promise<Uint8Array>, RegExp?]> = [
    // Stripped: the IPTC mark stays, the manifest is gone.
    ["credentials_missing", async () => marked],
    // Pixels changed after signing: the hard binding no longer matches.
    [
      "credentials_mismatch",
      async (bytes) => {
        const changed = bytes.slice();
        const idat = Buffer.from(changed).indexOf("IDAT");
        changed[idat + 8] = changed[idat + 8]! ^ 0xff;
        return changed;
      },
    ],
    // A valid signature over a claim that is not this asset's: another model.
    [
      "credentials_invalid",
      async () =>
        signCredentials(
          marked,
          "image/png",
          { digitalSourceType: generated, models: ["model-z"], title: "x.png" },
          signer,
          "0.1.0",
        ),
    ],
    // A broken signature: one byte of the COSE signature in the c2pa.signature box flipped.
    [
      "credentials_invalid",
      async (bytes) => {
        const buffer = Buffer.from(bytes);
        const label = buffer.indexOf("c2pa.signature");
        const content = buffer.indexOf("cbor", label);
        assert.ok(label > 0 && content > label, "the signature box");
        // The COSE_Sign1 ends with its signature: flip a byte inside it.
        const end = content - 4 + buffer.readUInt32BE(content - 4);
        const changed = bytes.slice();
        changed[end - 8] = changed[end - 8]! ^ 0xff;
        return changed;
      },
      /invalid \(claimSignature\.mismatch\)/,
    ],
  ];
  for (const [code, replace, says] of cases) {
    const target = temp(code);
    const write = handoff(target, png, { registry: tampering(replace) });
    write.profile.handoff = [{ preset: "manifest" }, { preset: "tamper" }];
    const error = await writeToTarget({
      ...write,
      // The tamper preset reads the target from its context.
      run: { ...write.run, targetDir: target },
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error, `${code}: the hand-off must fail`);
    const outcome = failureOutcome(error);
    assert.equal(outcome.exitCode, 6);
    assert.equal(outcome.error?.code, "handoff_check_failed");
    const problem = outcome.error?.problems?.find((p) => p.code === code);
    assert.ok(problem, `${code}: ${JSON.stringify(outcome.error?.problems)}`);
    assert.equal(problem.file, `${MEDIA}.png`);
    assert.match(problem.problem ?? "", /assets\/source\/fern\/shelter\.png/);
    if (says) assert.match(problem.problem ?? "", says);
  }
});

test("a certificate from developer settings signs instead of the development one", async () => {
  const own = await useSigning();
  const target = temp("settings-signer");
  const result = await writeToTarget(handoff(target, FORMATS[0]));
  assert.equal(result.contentCredentials?.development, false);
  assert.equal(result.contentCredentials?.warning, undefined);
  assert.equal(result.contentCredentials?.certificateSha256, own.record.certificateSha256);
  const read = await readIndependently(exiftool, join(target, `${MEDIA}.png`));
  assert.ok(read.signatureValid && read.dataHashValid);
  assert.equal(
    read.signer.fingerprint256.replaceAll(":", "").toLowerCase(),
    own.record.certificateSha256,
  );
});

test("the signing key and certificate are refused inside a project", () => {
  const repo = temp("repo");
  execFileSync("git", ["init", "-q", repo]);
  const config = temp("config");
  const path = join(config, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({
      format: "assetgrove-settings/2",
      stateDir: temp("state"),
      contentCredentials: { certificate: join(repo, "chain.pem"), privateKey: "/abs/signer.key" },
    }),
  );
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: repo }),
    (error: unknown) =>
      error instanceof SettingsError && /contentCredentials\.certificate/.test(error.message),
  );
  writeFileSync(
    path,
    JSON.stringify({
      format: "assetgrove-settings/2",
      contentCredentials: { certificate: "chain.pem", privateKey: "/abs/signer.key" },
    }),
  );
  assert.throws(() => loadSettings({ env: { ASSETGROVE_CONFIG: path } }), SettingsError);
});

test("the disclosure summary lists the development certificate's assets", async () => {
  const target = temp("disclosure");
  const { mediaPath } = await writeToTarget(handoff(target, FORMATS[0]));
  // A library from before explicit signing, with credentials embedded in its image.
  await writeFile(
    mediaPath,
    await signCredentials(
      await readFile(mediaPath),
      "image/png",
      { digitalSourceType: generated, models: provenance.models, title: "shelter.png" },
      await developmentSigner(temp("legacy")),
      "1",
    ),
  );
  const summary = await disclose(target);
  assert.equal(summary.contentCredentials.signed, 1);
  assert.equal(summary.contentCredentials.development, 1);
  assert.match(summary.contentCredentials.note ?? "", /development certificate/);
});

// COSE_Sign1 bytes pinned as `@auth0/cose` 1.0.2 wrote them: Ed25519 signs deterministically,
// so its whole output is pinned; ECDSA and RSA-PSS sign randomly, so all but the signature is.
test("COSE_Sign1 bytes are unchanged for the same key, chain and claim", async () => {
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const claim = new TextEncoder().encode("a claim");
  const leaf = new Uint8Array(300).fill(1);
  const ca = new Uint8Array(200).fill(2);
  const seed = Buffer.alloc(32, 7);
  const ed25519 = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  for (const [chain, pinned] of [
    [[leaf], "8bf521f53d95da2cafd2814c77e7a52e4e161f63ab8f2c711130a949d8c3068c"],
    [[leaf, ca], "be75a3531eac5507119e914636d302467e36f9d3a1893bac8d25156b20b4dcfc"],
  ] as const) {
    const size = chain.reduce((n, c) => n + c.length, 0) + 4096;
    const out = await coseSign(
      { key: ed25519, chain: [...chain], record: { alg: "ed25519" } },
      claim,
      size,
    );
    assert.equal(out.length, size);
    assert.equal(sha(out), pinned);
  }
  for (const [alg, key, signatureLength, pinned] of [
    [
      "es256",
      generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
      64,
      "1d0ece2b71ab5ab74c0d6e83e8c0a6548af5d88c8df177a3f9fc838a3777875c",
    ],
    [
      "es384",
      generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey,
      96,
      "6e505200e662bcb852d6b010bc78c79d466681ac159b073d2e2304f0808dc16b",
    ],
    [
      "ps256",
      generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey,
      256,
      "e93e5d7a39c22d3226ff4c8cc2bc0fb6931645ea534a7f279d6eec9a81d1c608",
    ],
  ] as const) {
    const out = await coseSign({ key, chain: [leaf, ca], record: { alg } }, claim, 4596);
    assert.equal(out.length, 4596);
    assert.equal(sha(out.subarray(0, out.length - signatureLength)), pinned, alg);
    // The signature verifies over the Sig_structure of the protected header and the claim.
    const [protectedBytes, , , signature] = (decode(out) as { contents: Uint8Array[] }).contents;
    const toBeSigned = encode([
      "Signature1",
      new Uint8Array(protectedBytes!),
      new Uint8Array(),
      claim,
    ]);
    const options =
      alg === "ps256"
        ? { key, padding: 6, saltLength: -1 }
        : { key, dsaEncoding: "ieee-p1363" as const };
    assert.ok(verify(alg === "es384" ? "sha384" : "sha256", toBeSigned, options, signature!), alg);
  }
});
