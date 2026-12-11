/**
 * The prompt layout of an image request (#886). A Gemini image route gets the labelled layout: the
 * look first, each image with its role beside it, the subject last. Every other route keeps the
 * flat layout, pinned byte for byte against the requests the base commit built.
 */
import "../fixtures/env.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Budget } from "../../src/budget.ts";
import { Caller } from "../../src/calls.ts";
import type { ImageRequest } from "../../src/gateway/provider.ts";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import { spriteStripGenerator, stillGenerator } from "../../src/generators/image.ts";
import { encodePng } from "../../src/image/raster.ts";
import { loadReference } from "../../src/request.ts";
import { defaultRoutes, resolveRoute } from "../../src/routes.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { STYLE_REFERENCE_LABEL } from "../../src/request.ts";
import type { Routes } from "../../src/routes.ts";
import { generateSheet } from "../../src/sheet/generate.ts";
import type { StyleBible } from "../../src/types.ts";
import { drawSubject, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const PINNED = fileURLToPath(new URL("../fixtures/flat-requests.json", import.meta.url));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * A request's pin: the sha256 of its JSON, every byte array replaced by its own hash, keys in the
 * order they were sent. test/fixtures/flat-requests.json holds the pins of the base commit (aa962fc).
 */
function pinned(request: ImageRequest): string {
  return hash(
    new TextEncoder().encode(
      JSON.stringify(request, (_k, v) => (v instanceof Uint8Array ? `sha256:${hash(v)}` : v)),
    ),
  );
}

/** The still, the first frame edit and the sheet request built from one spec on `routes`. */
async function requests(
  routes: Routes,
  edit: (bible: StyleBible) => StyleBible = (b) => b,
  providerName?: string,
) {
  const w = await syntheticWorld();
  const bible = edit(w.bible);
  writeFileSync(join(w.dir, "style.png"), encodePng(drawSubject(48, 6, [230, 200, 160])));
  const style = await loadReference("style.png", "style", w.dir);
  const styleReferences = { operations: ["still", "sheet", "edit"], references: [style] };
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("captured");
    },
    vision: () => ({ text: "" }),
  });
  const call = new Caller({
    provider,
    ...(providerName !== undefined && { providerName }),
    budget: new Budget(50),
    routes,
    styleReferences,
  });
  const base = { specDir: w.dir, bible, bibleDir: w.bibleDir, profile: w.profile, index: 0 };
  const still = { kind: "still", assetId: "fern", animationFamily: "idle" } as const;
  await assert.rejects(stillGenerator.generate({ ...base, spec: still, call, seed: 7 }));
  await assert.rejects(
    spriteStripGenerator.generate({ ...base, spec: shelterSpec, call, seed: 9 }),
  );
  await assert.rejects(
    generateSheet({
      ...base,
      spec: {
        kind: "sprite-sheet",
        assetId: "fern",
        animationFamily: "walk",
        frames: { count: 6 },
      },
      routes,
      provider,
      importsDir: join(w.dir, "imports"),
      styleReferences,
    } as never),
  );
  const all = provider.calls.filter((c) => c.kind === "image").map((c) => c.request);
  // The strip's frame edits are sent together (#878): the still, the first frame edit, the sheet.
  assert.equal(all.length, 2 + (shelterSpec.frames?.count ?? 1));
  const sent = [all[0]!, all.find((r) => /frame 1 of/.test(r.prompt))!, all.at(-1)!];
  return { sent: sent as ImageRequest[], records: call.records, style };
}

const gptImage2Edit: Routes = {
  ...defaultRoutes,
  edit: { ...defaultRoutes.edit, model: "openai/gpt-image-2", supportsSeed: false },
};

test("flat routes: the gpt-image-2 still, sheet and edit requests and the default edit are pinned", async () => {
  const got = {
    "openai/gpt-image-2": (await requests(gptImage2Edit)).sent.map(pinned),
    default: (await requests(defaultRoutes)).sent.map(pinned),
  };
  assert.deepEqual(got, JSON.parse(readFileSync(PINNED, "utf8")));
});

const NB3 = "google/gemini-nano-banana-3";
const ops = ["still", "edit", "sheet"] as const;
const settings = {
  roles: {},
  routes: Object.fromEntries(
    ops.map((op) => [op, { provider: "gw", model: NB3, styleReferences: 4 }]),
  ),
};
const nb3: Routes = {
  ...defaultRoutes,
  ...Object.fromEntries(
    ops.map((op) => [
      op,
      resolveRoute(settings as never, op, [{ id: "gw", adapter: gatewayAdapter }]),
    ]),
  ),
};
/** Each part in order: t for text, else the index of the reference sent. */
const shape = (r: ImageRequest) => r.parts!.map((p) => ("text" in p ? "t" : p.reference));
const texts = (r: ImageRequest) => r.parts!.flatMap((p) => ("text" in p ? [p.text] : []));

test("Gemini route: the look, each style reference, each subject reference, the perspective sample and the palette swatch with its label, the subject last", async () => {
  const { sent, style } = await requests(nb3, undefined, "gw");
  const [still, edit, sheet] = sent as [ImageRequest, ImageRequest, ImageRequest];
  assert.deepEqual(shape(still), ["t", "t", 0, "t", 1, "t", 2, "t", 3, "t", 4, "t"]);
  assert.equal(still.references[0]!.bytes, style.bytes);
  const t = texts(still);
  assert.match(t[0]!, /^Look and style/);
  assert.equal(t[1], STYLE_REFERENCE_LABEL);
  assert.match(
    t[2]!,
    /^Subject reference \(character sheet\): take only the subject's shape, proportions and identity/,
  );
  assert.match(t[3]!, /^Subject reference \(turnaround\)/);
  assert.match(t[4]!, /^Perspective sample/);
  assert.match(t[5]!, /^Palette swatch: use only these colours, in the style the style references/);
  assert.match(t[6]!, /^Subject: fern/);
  assert.equal(still.prompt, t.join("\n"));
  // The frame edit: the key pose with its label; the sheet: style first, then its own references.
  assert.deepEqual(shape(edit), ["t", "t", 0, "t", 1, "t"]);
  assert.equal(texts(sheet)[1], STYLE_REFERENCE_LABEL);
});

test("Gemini route: no pixel art or sprite unless the look asks for it; the frame is scaled down", async () => {
  const { sent } = await requests(nb3, undefined, "gw");
  for (const request of sent) assert.doesNotMatch(request.prompt, /pixel|sprite/i);
  for (const request of [sent[0]!, sent[2]!])
    assert.match(request.prompt, /will be scaled down to 32x32 px/);
  const asks = (b: StyleBible) => ({ ...b, notes: ["rendering: pixel art, 1 px outlines"] });
  for (const sent of (await requests(nb3, asks, "gw")).sent)
    assert.match(sent.prompt, /pixel art, 1 px outlines/);
});

const png = { mediaType: "image/png", bytes: encodePng(drawSubject(8)) };
const ref = { ...png, role: "prop", path: "p.png", sha256: "p" };
const scripted = () =>
  new ScriptedProvider({ image: () => ({ images: [png] }), vision: () => ({ text: "" }) });

test("each image call's provenance records its layout", async () => {
  const layout = { style: "look", labels: ["subject"], subject: "a den" };
  const layouts = [];
  for (const routes of [nb3, defaultRoutes]) {
    const call = new Caller({
      provider: scripted(),
      providerName: "gw",
      budget: new Budget(50),
      routes,
    });
    await call.image("still", "a den", [ref], 1, { layout });
    await call.image("still", "a den", [ref], 1);
    layouts.push(...call.records.map((r) => r.promptLayout));
  }
  assert.deepEqual(layouts, ["labelled", "labelled", "flat", "flat"]);
});

test("Gemini route: a call without a layout sends each style reference, then each image, after its label, its prompt last", async () => {
  const provider = scripted();
  const styleReferences = { operations: ["edit"], references: [{ ...ref, sha256: "s" }] };
  const call = new Caller({
    provider,
    providerName: "gw",
    budget: new Budget(9),
    routes: nb3,
    styleReferences,
  });
  await call.image("edit", "make it blue", [ref], 1);
  const sent = provider.calls[0]!.request as ImageRequest;
  assert.deepEqual(shape(sent), ["t", "t", 0, "t", 1, "t"]);
  const label = "Reference image (prop): use it as the instructions below describe.";
  assert.deepEqual(texts(sent).slice(1), [STYLE_REFERENCE_LABEL, label, "make it blue"]);
  assert.match(texts(sent)[0]!, /^The style reference images that follow show the game's look/);
});

test("Gemini route: the palette swatch's label names the style references only when the call sends them", async () => {
  const none = { ...nb3, still: { ...nb3.still, styleReferences: 0 } };
  const t = texts((await requests(none, undefined, "gw")).sent[0]!);
  assert.equal(
    t.find((x) => x.startsWith("Palette")),
    "Palette swatch: use only these colours.",
  );
});

test("a file's provenance prompt is the text the call sent on the labelled layout, else the flat prompt", async () => {
  const provider = scripted();
  const layout = { style: "look", labels: ["subject"], subject: "a den" };
  const prompts = [];
  for (const routes of [nb3, defaultRoutes]) {
    const call = new Caller({ provider, providerName: "gw", budget: new Budget(50), routes });
    prompts.push((await call.imageSent("still", "flat den", [ref], 1, { layout })).prompt);
  }
  assert.deepEqual(prompts, ["look\nsubject\na den", "flat den"]);
});
