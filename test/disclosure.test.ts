// suite: must-have:mcp-equals-cli
import "./fixtures/env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { audioGenerators } from "../src/audio/kinds.ts";
import { disclose, disclosureMarkdown } from "../src/disclosure.ts";
import type { Extension } from "../src/extension/api.ts";
import { CORE_ENTRY, ExtensionRegistry } from "../src/extensions/registry.ts";
import { writeToTarget } from "../src/handoff.ts";
import { createRaster, encodePng } from "../src/image/raster.ts";
import { DIGITAL_SOURCE_TYPES, readDigitalSourceType } from "../src/metadata.ts";
import { developmentSigner } from "../src/credentials.ts";
import { useSigning } from "./fixtures/signing.ts";
import { cli as runCli } from "../src/testing/cli.ts";
import { connectMcp } from "../src/testing/mcp.ts";
import type { Settings } from "../src/settings.ts";
import type { Provenance } from "../src/types.ts";
import { shelterSpec, syntheticProfile } from "./fixtures/synthetic.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const prompt = "a secret prompt about dragons";
const clients: Client[] = [];
after(async () => {
  for (const client of clients) await client.close();
});

const provenance = (over: Partial<Provenance>): Provenance => ({
  digitalSourceType: DIGITAL_SOURCE_TYPES.generated,
  generator: "sprite-strip",
  route: "gateway",
  models: ["openai/gpt-image-2"],
  prompt,
  parameters: {},
  requestIds: [],
  referenceHashes: [],
  bibleVersion: "synthetic-1",
  license: "MIT",
  providerTerms: ["OpenAI Services Agreement (as of 2026-11-07)"],
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  costUsd: 0,
  calls: [
    {
      operation: "generate",
      model: "openai/gpt-image-2",
      route: "still",
      prompt,
      parameters: {},
      referenceHashes: [],
      requestId: "req-1",
      requestIdSource: "provider",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      costUsd: 0,
      costSource: "estimate",
      providerTerms: "OpenAI Services Agreement (as of 2026-11-07)",
      providerTermsAsOf: "2026-11-07",
      outputGrant: { license: "MIT", plan: "api", commercial: true, relabel: true },
    },
  ],
  ...over,
});

async function library(
  families: Array<[string, Partial<Provenance>]> = [
    ["shelter", {}],
    ["walk", { models: ["openai/gpt-image-2", "bfl/flux-kontext-pro"] }],
    ["idle", { digitalSourceType: DIGITAL_SOURCE_TYPES.human, models: [], calls: [] }],
  ],
): Promise<string> {
  const target = await mkdtemp(join(tmpdir(), "assetgrove-disclosure-"));
  for (const [family, over] of families) {
    const profile = syntheticProfile({ handoff: [{ preset: "atlas-json" }] });
    delete profile.validator;
    profile.layout.provenance =
      "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.provenance.json";
    await writeToTarget({
      profile,
      spec: { ...shelterSpec, animationFamily: family },
      bibleVersion: "v1",
      output: {
        bytes: encodePng(createRaster(96, 8)),
        mediaType: "image/png",
        extension: "png",
        fields: { frames: { width: 16, height: 8, count: 6, durationMs: 120 } },
      },
      provenance: provenance(over),
      run: { runId: `r-${family}`, candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
      targetDir: target,
    });
  }
  return target;
}

function keylessEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  return env;
}

async function cli(args: string[]): Promise<string> {
  const result = await runCli(args, { env: keylessEnv(), cwd: root });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return result.stdout;
}

test("disclose reports kinds, source types, models, providers and terms with dates", async () => {
  const d = await disclose(await library());
  assert.equal(d.assets, 3);
  assert.deepEqual(d.byKind["sprite-strip"], {
    trainedAlgorithmicMedia: 2,
    digitalCreation: 1,
  });
  assert.deepEqual(d.models, [
    { name: "openai/gpt-image-2", assets: 2 },
    { name: "bfl/flux-kontext-pro", assets: 1 },
  ]);
  assert.deepEqual(
    d.providers.map((p) => p.name),
    ["gateway"],
  );
  assert.deepEqual(d.terms, [
    { terms: "OpenAI Services Agreement (as of 2026-11-07)", asOf: "2026-11-07", assets: 3 },
  ]);
  assert.match(d.steam, /2 of 3 assets/);
  assert.deepEqual(d.itch.tags, ["ai-generated-assets"]);
  assert.ok(!JSON.stringify(d).includes(prompt));
});

const callOf = (route: string, model: string, extra: object = {}): Provenance["calls"][number] => ({
  ...provenance({}).calls[0]!,
  route,
  model,
  ...extra,
});

test("providers come from the call route's provider id, and vendors from the gateway adapter", async () => {
  const target = await library([
    [
      "shelter",
      {
        calls: [
          callOf("gateway:still:openai/gpt-image-2", "openai/gpt-image-2"),
          callOf("anthropic:qa:claude-sonnet-5-5", "claude-sonnet-5-5"),
          callOf("local-sd:still:stabilityai/sdxl-turbo", "stabilityai/sdxl-turbo"),
        ],
      },
    ],
  ]);
  const settings = {
    providers: {
      gateway: { adapter: "vercel-ai-gateway" },
      anthropic: {},
      "local-sd": { adapter: "openai-compatible", baseURL: "http://localhost:1234/v1" },
    },
  } as unknown as Settings;
  const d = await disclose(target, { settings });
  assert.deepEqual(d.providers.map((p) => p.name).sort(), ["anthropic", "gateway", "local-sd"]);
  assert.deepEqual(d.vendors, [{ name: "openai", assets: 1 }]);
  assert.match(disclosureMarkdown(d), /## Model vendors behind gateways\n- openai: 1/);
  assert.deepEqual((await disclose(target)).vendors, []);
});

test("a terms date recorded on the call is used, with or without parentheses in the text", async () => {
  const terms = "Foo terms as of 2026-11-10";
  const target = await library([
    [
      "shelter",
      {
        providerTerms: [terms],
        calls: [
          callOf("gateway:still:foo/bar", "foo/bar", {
            providerTerms: terms,
            providerTermsAsOf: "2026-11-10",
          }),
        ],
      },
    ],
  ]);
  assert.deepEqual((await disclose(target)).terms, [{ terms, asOf: "2026-11-10", assets: 1 }]);
});

test("the CLI and the tool return the same JSON, and no output holds prompt text", async () => {
  const target = await library();
  const printed = await cli(["disclosure", target, "--json"]);
  const doc = JSON.parse(printed) as Record<string, unknown>;
  assert.equal(doc["command"], "disclosure");
  const client = new Client({ name: "assetgrove-disclosure-test", version: "0.0.0" });
  const env = { ...process.env };
  delete env["VERCEL_AI_GATEWAY_API_KEY"];
  await connectMcp(client, { env });
  clients.push(client);
  const tool = await client.callTool({ name: "disclosure", arguments: { root: target } });
  assert.deepEqual(tool.structuredContent, doc);
  assert.ok(!printed.includes(prompt));
  assert.ok(!JSON.stringify(tool).includes(prompt));
});

test("--out writes the Markdown summary without prompt text", async () => {
  const target = await library();
  const cwd = await mkdtemp(join(tmpdir(), "assetgrove-disclosure-out-"));
  const written = await runCli(["disclosure", target, "--out", "summary.md"], {
    env: keylessEnv(),
    cwd,
  });
  assert.equal(written.code, 0, written.stdout + written.stderr);
  const text = await readFile(join(cwd, "summary.md"), "utf8");
  assert.match(text, /Steam AI content survey/);
  assert.ok(!text.includes(prompt));
});

test("content credentials count development and settings signers, and the note names the development one", async () => {
  const target = await mkdtemp(join(tmpdir(), "assetgrove-disclosure-cc-"));
  // A certificate of the developer's own, named by the developer settings.
  const own = await useSigning();
  for (const family of ["shelter", "walk"]) {
    const profile = syntheticProfile({ handoff: [{ preset: "atlas-json" }] });
    delete profile.validator;
    profile.layout.provenance =
      "assets/source/{{spec.assetId}}/{{spec.animationFamily}}.provenance.json";
    const written = await writeToTarget({
      profile,
      spec: { ...shelterSpec, animationFamily: family },
      bibleVersion: "v1",
      output: {
        bytes: encodePng(createRaster(96, 8)),
        mediaType: "image/png",
        extension: "png",
        fields: { frames: { width: 16, height: 8, count: 6, durationMs: 120 } },
      },
      provenance: provenance({}),
      run: { runId: `r-${family}`, candidateId: "c1", pickedAt: "2026-01-01T00:00:02.000Z" },
      targetDir: target,
    });
    if (family === "shelter") {
      // A legacy provenance record, made before signing became opt-in.
      const path = written.provenancePath!;
      const record = JSON.parse(await readFile(path, "utf8"));
      record.contentCredentials = (await developmentSigner(target)).record;
      await writeFile(path, JSON.stringify(record));
    }
  }
  const d = await disclose(target);
  assert.equal(d.contentCredentials.signed, 2);
  assert.equal(d.contentCredentials.development, 1);
  assert.deepEqual(d.contentCredentials.signers.map((s) => [s.development, s.assets]).sort(), [
    [false, 1],
    [true, 1],
  ]);
  assert.ok(
    d.contentCredentials.signers.some(
      (s) => !s.development && s.certificateSha256 === own.record.certificateSha256,
    ),
  );
  assert.match(
    d.contentCredentials.note ?? "",
    /1 asset was signed with Assetgrove's local development certificate/,
  );
  assert.match(d.contentCredentials.note ?? "", /no C2PA trust list/);
  const md = disclosureMarkdown(d);
  assert.match(md, /## Content credentials\nSigned assets: 2/);
  assert.ok(md.includes(`(sha256 ${own.record.certificateSha256}): 1`));
});

test("versioned release fixture scopes store evidence and retains legacy summaries", async () => {
  const fixture = JSON.parse(
    await readFile(new URL("./fixtures/disclosure-v1.json", import.meta.url), "utf8"),
  ) as {
    version: number;
    missing: string;
    records: Array<[string, Partial<Provenance>]>;
    selected: string[];
    expected: { godot: Record<string, unknown>; playdate: Record<string, unknown> };
  };
  assert.equal(fixture.version, 1);
  const target = await library(fixture.records);
  const selected = fixture.selected;
  const summary = await disclose(target, { selected });
  assert.equal(summary.assets, 1);
  assert.deepEqual(summary.godot, fixture.expected.godot);
  assert.deepEqual(summary.playdate, fixture.expected.playdate);
  const missing = await disclose(target, { selected: [fixture.missing] });
  assert.equal(missing.godot.status, "unresolved");
  assert.deepEqual(missing.godot.unresolvedAssets, [fixture.missing]);
  const all = await disclose(target);
  assert.equal(all.assets, 3);
  assert.deepEqual(all.itch.tags, ["ai-generated-assets"]);
  assert.match(all.steam, /2 of 3/);
  const empty = await disclose(target, { selected: [] });
  assert.equal(empty.assets, 0);
});

test("release evidence names unclassified, unknown-source and changed media", async () => {
  const target = await library();
  const { scanCards } = await import("../src/library/write.ts");
  const { relative } = await import("node:path");
  const cards = scanCards(target);
  const card = cards[0]!;
  const media = join(card.dir, card.resource!);
  const name = relative(target, media).split("\\").join("/");
  const mediaBytes = await readFile(media);
  await writeFile(media, new Uint8Array([1, 2, 3]));
  const changed = await disclose(target, { selected: [name] });
  assert.deepEqual(changed.playdate.unresolvedAssets, [name]);
  await writeFile(media, mediaBytes);
  const cardPath = join(card.dir, `${card.id}.md`);
  const original = await readFile(cardPath, "utf8");
  await writeFile(cardPath, original.replace("kind: ai-generated", "kind: unknown"));
  const unclassified = await disclose(target, { selected: [name] });
  assert.deepEqual(unclassified.playdate.unresolvedAssets, [name]);
  const unknown = await library([["unknown", {}]]);
  const { readdir } = await import("node:fs/promises");
  async function unclassify(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await unclassify(path);
      else if (entry.name.endsWith(".provenance.json")) {
        const record = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        record["digitalSourceType"] = "unrecognised";
        await writeFile(path, JSON.stringify(record));
      }
    }
  }
  await unclassify(unknown);
  const unknownCard = scanCards(unknown)[0]!;
  const unknownName = relative(unknown, join(unknownCard.dir, unknownCard.resource!))
    .split("\\")
    .join("/");
  const result = await disclose(unknown, { selected: [unknownName] });
  assert.deepEqual(result.playdate.unresolvedAssets, [unknownName]);
  assert.equal(result.playdate.status, "unresolved");
});

test("whole-library unreadable cards remain unresolved without changing legacy summaries", async () => {
  const target = await library([["broken", {}]]);
  const { scanCards } = await import("../src/library/write.ts");
  const { relative } = await import("node:path");
  const card = scanCards(target)[0]!;
  const path = join(card.dir, `${card.id}.md`);
  await writeFile(
    path,
    (await readFile(path, "utf8")).replace("assetgrove-card/1", "assetgrove-card/999"),
  );
  const empty = await disclose(target, { selected: [] });
  assert.equal(empty.playdate.status, "resolved");
  assert.deepEqual(empty.playdate.unresolvedAssets, []);
  const result = await disclose(target);
  const name = relative(target, path).split("\\").join("/");
  assert.equal(result.assets, 0);
  assert.equal(result.steam, "Pre-generated AI content: none recorded in 0 library assets.");
  assert.deepEqual(result.itch, { tags: [], text: "No AI-generated assets recorded." });
  for (const store of [result.godot, result.playdate]) {
    assert.equal(store.status, "unresolved");
    assert.deepEqual(store.unresolvedAssets, [name]);
  }
});

test("audio assets get a sound line from their route record in the Steam and itch.io text", async () => {
  const sound = (over: Partial<Provenance>): Partial<Provenance> => ({
    models: ["stable-audio-2.5"],
    ...over,
  });
  const target = await library([
    [
      "boom",
      sound({
        calls: [callOf("stability:audio:stable-audio-2.5", "stable-audio-2.5")],
      }),
    ],
    [
      "theme",
      sound({
        models: ["eleven_music"],
        calls: [
          callOf("elevenlabs:audio:eleven_music", "eleven_music", {
            outputGrant: {
              license: "ElevenLabs",
              plan: "creator",
              commercial: true,
              relabel: true,
              exclusive: false,
            },
            trainingOptOut: {
              optedOut: true,
              since: "2026-11-01",
              source: "declared by the developer",
            },
          }),
        ],
      }),
    ],
    ["bare", sound({ calls: [] })],
    ["walk", {}],
  ]);
  const { scanCards } = await import("../src/library/write.ts");
  for (const card of scanCards(target)) {
    const path = join(card.dir, `${card.id}.md`);
    const text = await readFile(path, "utf8");
    const family = ["boom", "theme", "bare"].find((f) => card.resource?.includes(f));
    if (family === undefined) continue;
    await writeFile(
      path,
      text.replace(/^kind: .*$/m, family === "theme" ? "kind: music" : "kind: sfx"),
    );
  }
  const d = await disclose(target);
  assert.deepEqual(
    d.sounds.map((s) => [s.kind, s.models, s.providers, s.plans, s.exclusive]),
    [
      ["sfx", [], [], [], undefined],
      ["sfx", ["stable-audio-2.5"], ["stability"], ["api"], undefined],
      ["music", ["eleven_music"], ["elevenlabs"], ["creator"], false],
    ],
  );
  assert.deepEqual(d.sounds[2]!.trainingOptOut, {
    optedOut: true,
    since: "2026-11-01",
    source: "declared by the developer",
  });
  const lines = d.sounds.map((s) => s.line);
  assert.match(lines[0]!, /^Sound: .+ \(sfx\): route record unavailable$/);
  assert.match(lines[1]!, /\(sfx\): stable-audio-2.5 via stability, api plan$/);
  assert.match(
    lines[2]!,
    /\(music\): eleven_music via elevenlabs, creator plan, non-exclusive, training opt-out declared by the developer: yes since 2026-11-01$/,
  );
  for (const text of [d.steam, d.itch.text]) {
    assert.equal(text.split("\n").filter((l) => l.startsWith("Sound:")).length, 3);
    assert.ok(lines.every((l) => text.includes(`\n${l}`)));
    assert.ok(!text.includes(prompt));
  }
  const plain = await disclose(await library());
  assert.deepEqual(plain.sounds, []);
  assert.ok(!plain.steam.includes("\n") && !plain.itch.text.includes("\n"));
});

test("an extension's audio kind gets a sound line, asked of its media trait", async () => {
  const target = await library([
    [
      "chime",
      {
        models: ["stable-audio-2.5"],
        calls: [callOf("stability:audio:stable-audio-2.5", "stable-audio-2.5")],
      },
    ],
  ]);
  const { scanCards } = await import("../src/library/write.ts");
  for (const card of scanCards(target)) {
    if (!card.resource?.includes("chime")) continue;
    const path = join(card.dir, `${card.id}.md`);
    await writeFile(path, (await readFile(path, "utf8")).replace(/^kind: .*$/m, "kind: fx:chime"));
  }
  const sfx = audioGenerators.find((k) => k.kind === "sfx")!;
  const extension = {
    api: 3,
    name: "fx",
    kinds: [{ ...sfx, kind: "fx:chime" }],
  } as unknown as Extension;
  const kinds = new ExtensionRegistry([
    CORE_ENTRY,
    { extension, info: { package: "fx-pack", version: "1.0.0", entry: "/x/index.js" } },
  ]);
  assert.deepEqual((await disclose(target)).sounds, []);
  const d = await disclose(target, { kinds });
  assert.deepEqual(
    d.sounds.map((s) => s.kind),
    ["fx:chime"],
  );
  assert.match(d.sounds[0]!.line, /\(fx:chime\): stable-audio-2.5 via stability, api plan$/);
  assert.ok(d.steam.includes(`\n${d.sounds[0]!.line}`));
});

test("a long run of NULs in a file's XMP box is read at once", () => {
  const box = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + data.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data]);
  };
  const xmp = Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex");
  const file = Buffer.concat([
    box("ftyp", Buffer.from("M4A \0\0\0\0", "latin1")),
    box("uuid", Buffer.concat([xmp, Buffer.alloc(200_000), Buffer.from("x")])),
  ]);
  const started = performance.now();
  assert.equal(readDigitalSourceType(file, "audio/mp4"), undefined);
  // Trimmed with a regular expression, this took about 40 seconds.
  assert.ok(performance.now() - started < 5_000);
});
