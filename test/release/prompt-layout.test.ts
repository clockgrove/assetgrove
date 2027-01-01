/**
 * The prompt layout of an image request. A Gemini image route gets the labelled layout: the
 * look first, each image with its role beside it, the subject last. Every other route keeps the
 * flat layout, pinned byte for byte.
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
import { encodeReferencePng } from "../../src/image/raster.ts";
import { groundColour } from "../../src/image/ground.ts";
import { nativeAlphaRoute } from "../../src/image-output.ts";
import { frameGrid, loadBibleInputs, loadReference } from "../../src/request.ts";
import { defaultRoutes, OPENAI_DEFAULT_ROUTES, resolveRoute } from "../../src/routes.ts";
import { gatewayAdapter } from "../../src/providers/adapter.ts";
import { STYLE_REFERENCE_CLOSE, STYLE_REFERENCE_LABEL } from "../../src/request.ts";
import type { Route, Routes } from "../../src/routes.ts";
import {
  buildSheetPrompt,
  frameGuidance,
  generateSheet,
  motionLines,
  sheetLayout,
} from "../../src/sheet/generate.ts";
import { BUILTIN_TEMPLATES } from "../../src/animation/templates.ts";
import type { StyleBible } from "../../src/types.ts";
import { drawSubject, shelterSpec, syntheticWorld } from "../fixtures/synthetic.ts";

const PINNED = fileURLToPath(new URL("../fixtures/flat-requests.json", import.meta.url));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * A request's pin: the sha256 of its JSON, every byte array replaced by its own hash, keys in the
 * order they were sent. test/fixtures/flat-requests.json holds the flat layout's pins, which the
 * Gemini route's rules leave unchanged, and the pins of the default routes.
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
  writeFileSync(join(w.dir, "style.png"), encodeReferencePng(drawSubject(48, 6, [230, 200, 160])));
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
  // The still, the first frame edit (the strip's frame edits are all sent together) and the sheet.
  const all = provider.calls.filter((c) => c.kind === "image").map((c) => c.request);
  const sent = [all[0], all[1], all.at(-1)];
  assert.equal(all.length, 8);
  return { sent: sent as ImageRequest[], records: call.records, style };
}

const gpt = (size: string): Route => ({
  model: "openai/gpt-image-2.6-sunburst",
  estimatedCostUsd: 0.5,
  size,
  providerOptions: structuredClone(OPENAI_DEFAULT_ROUTES["still"]!.providerOptions!),
  imagePricing: OPENAI_DEFAULT_ROUTES["still"]!.imagePricing!,
  styleReferences: 4,
});
/** Routes with no image model, whose calls send the flat layout: gpt-image-2.6-sunburst and an edit model. */
const flat: Routes = {
  ...defaultRoutes,
  still: gpt("1024x1024"),
  sheet: gpt("1536x1024"),
  edit: {
    model: "bfl/flux-kontext-pro",
    estimatedCostUsd: 0.05,
    supportsSeed: true,
    providerOptions: { blackForestLabs: { outputFormat: "png" } },
  },
};
const gptImage2Edit: Routes = {
  ...flat,
  edit: { ...flat.edit, model: "openai/gpt-image-2.6-sunburst", supportsSeed: false },
};

test("flat routes and the default routes: the still, sheet and edit requests are pinned", async () => {
  const defaults = (await requests(defaultRoutes)).sent;
  assert.deepEqual(
    defaults.map((r) => r.providerOptions?.["google"]?.["responseFormat"]),
    [
      [{ type: "image", background: "transparent" }],
      undefined,
      [{ type: "image", background: "transparent" }],
    ],
  );
  const got = {
    "openai/gpt-image-2.6-sunburst": (await requests(gptImage2Edit)).sent.map(pinned),
    flat: (await requests(flat)).sent.map(pinned),
    default: defaults.map(pinned),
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
test("opaque stills and sheets separate the ground from both palette and subject pixels", async () => {
  const opaque = {
    ...nb3,
    still: { ...nb3.still, nativeAlpha: false },
    sheet: { ...nb3.sheet, nativeAlpha: false },
  };
  for (const routes of [flat, opaque]) {
    // The synthetic references contain pale and dark colours. White alone would pick #303030.
    for (const [colour, expected] of [
      ["#ffffff", "#b87c70"],
      ["#b87c70", "#649482"], // RGB distance would pick #6688aa.
    ] as const) {
      const { sent } = await requests(routes, (b) => ({ ...b, palette: [colour] }));
      for (const request of [sent[0]!, sent[2]!])
        assert.equal(request.prompt.split(expected).length, 2);
    }
  }
});

/** Each part in order: t for text, else the index of the reference sent. */
const shape = (r: ImageRequest) => r.parts!.map((p) => ("text" in p ? "t" : p.reference));
const texts = (r: ImageRequest) => r.parts!.flatMap((p) => ("text" in p ? [p.text] : []));

test("Gemini route: the look, each subject reference, the perspective sample, the palette swatch and each style reference with its label, the subject last", async () => {
  const { sent, style } = await requests(nb3, undefined, "gw");
  const [still, edit, sheet] = sent as [ImageRequest, ImageRequest, ImageRequest];
  // The call's own references first, the style references nearest the subject.
  assert.deepEqual(shape(still), ["t", "t", 0, "t", 1, "t", 2, "t", 3, "t", 4, "t"]);
  assert.equal(still.references[4]!.bytes, style.bytes);
  const t = texts(still);
  assert.match(t[0]!, /^Look and style/);
  assert.match(
    t[1]!,
    /^Subject reference \(character sheet\): take only the subject's shape, proportions and identity/,
  );
  assert.match(t[2]!, /^Subject reference \(turnaround\)/);
  assert.match(t[3]!, /^Perspective sample/);
  assert.match(t[4]!, /^Palette swatch: use only these colours, in the style the style references/);
  assert.equal(t[5], STYLE_REFERENCE_LABEL);
  assert.match(t[6]!, /^Subject: fern/);
  assert.ok(t[6]!.endsWith(STYLE_REFERENCE_CLOSE));
  assert.match(t[6]!, /^Colour it only in the palette's colours \(#/m);
  assert.equal(still.prompt, t.join("\n"));
  // The frame edit: the key pose with its label, then the style; the sheet: style last.
  assert.deepEqual(shape(edit), ["t", "t", 0, "t", 1, "t"]);
  assert.equal(edit.references[1]!.bytes, style.bytes);
  assert.equal(texts(sheet).at(-2), STYLE_REFERENCE_LABEL);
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

const png = { mediaType: "image/png", bytes: encodeReferencePng(drawSubject(8)) };
const ref = { ...png, role: "prop", path: "p.png", sha256: "p" };
const scripted = () =>
  new ScriptedProvider({ image: () => ({ images: [png] }), vision: () => ({ text: "" }) });

test("each image call's provenance records its layout", async () => {
  const layout = { style: "look", labels: ["subject"], subject: "a den" };
  const layouts = [];
  for (const routes of [nb3, flat]) {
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

test("Gemini route: a call without a layout sends each image, then each style reference, after its label, its prompt last", async () => {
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
  assert.deepEqual(texts(sent).slice(1), [
    label,
    STYLE_REFERENCE_LABEL,
    `make it blue\n${STYLE_REFERENCE_CLOSE}`,
  ]);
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
  for (const routes of [nb3, flat]) {
    const call = new Caller({ provider, providerName: "gw", budget: new Budget(50), routes });
    prompts.push((await call.imageSent("still", "flat den", [ref], 1, { layout })).prompt);
  }
  assert.deepEqual(prompts, ["look\nsubject\na den", "flat den"]);
});

test("Gemini route: a faced sheet states its facing, the view to take and each frame's beat", async () => {
  const walk = BUILTIN_TEMPLATES.find((t) => t.name === "walk")!;
  const guide = frameGuidance(walk, 6);
  assert.equal(guide.length, 7);
  assert.equal(guide[1], "Frame 1: contact a.");
  assert.equal(guide[4], "Frame 4: contact b.");
  assert.equal(guide[2], "Frame 2: between contact a and passing a.");
  assert.equal(guide[3], "Frame 3: passing a.");
  assert.equal(guide[6], "Frame 6: passing b.");
  assert.deepEqual(frameGuidance(walk, 1), []);
  const bible = { version: "1", palette: ["#000000"], references: [] } as unknown as StyleBible;
  const sub = { ...ref, role: "turnaround" };
  const inputs = { subject: [sub], perspective: { ...ref, role: "perspective" }, palette: ref };
  const grid = { frame: { width: 64, height: 64 }, count: 6 };
  const spec = { kind: "sheet", assetId: "fox", animationFamily: "walk" } as const;
  const faced = sheetLayout({ ...spec, facing: "east" } as never, bible, grid, inputs, false);
  assert.match(faced.labels[0] as string, /draw the side that faces east/);
  assert.match(faced.subject, /^Every frame shows the character facing east/m);
  assert.match(faced.subject.split("\n").at(-1)!, /faces east .* in every frame\.$/);
  const plain = sheetLayout(spec as never, bible, grid, inputs, false);
  assert.doesNotMatch(plain.subject, /facing/);
});
async function sheetRequest(routes: Routes, template: string) {
  const w = await syntheticWorld();
  const idle = BUILTIN_TEMPLATES.find((t) => t.name === "idle")!;
  const settle = { ...idle, name: "settle", loop: false };
  const spec = {
    kind: "sprite-sheet",
    assetId: "fern",
    animationFamily: "fern-motion",
    template,
    frames: { count: 6 },
  };
  const provider = new ScriptedProvider({
    image: () => {
      throw new Error("captured");
    },
    vision: () => ({ text: "" }),
  });
  await assert.rejects(
    generateSheet({
      specDir: w.dir,
      bible: w.bible,
      bibleDir: w.bibleDir,
      profile: { ...w.profile, animation: { templates: [settle] } },
      spec,
      routes,
      provider,
      importsDir: join(w.dir, "imports"),
    }),
  );
  const [sent] = provider.calls;
  assert.ok(sent?.kind === "image");
  return { request: sent.request, spec, w, idle, settle };
}

for (const [layout, routes] of [
  ["flat", flat],
  ["Gemini", nb3],
] as const) {
  test(`one-shot sheet on the ${layout} route plays once and ends in its final pose`, async () => {
    const { request, settle, idle } = await sheetRequest(routes, "settle");
    const { motionEnding, promptLoops } = await import("../../src/sheet/generate.ts");
    assert.equal(promptLoops(settle), false);
    assert.equal(request.parts !== undefined, routes === nb3);
    const subject = routes === nb3 ? texts(request).at(-1)! : request.prompt;
    assert.ok(subject.includes(motionEnding(false, "sheet")));
    assert.ok(!subject.includes(motionEnding(true, "sheet")));

    // A held pose, the drawing instruction and the beat heading all distinguish the two modes.
    const { request: looping } = await sheetRequest(routes, "idle");
    const draw = (r: ImageRequest) =>
      r.prompt.split("\n").find((line) => line.includes("fern-motion"));
    assert.ok(draw(request));
    assert.notEqual(draw(request), draw(looping));
    const held = motionLines(settle, undefined).at(-1)!;
    assert.ok(subject.includes(held));
    assert.ok(!motionLines(idle, undefined).includes(held));
    if (routes === nb3) {
      const guide = frameGuidance(settle, 6);
      assert.notEqual(guide[0], frameGuidance(idle, 6)[0]);
      assert.ok(subject.includes(guide.join("\n")));
    }
  });
}

test("unchanged sheet prompts for looping and untemplated families", async () => {
  // Existing callers omit the loop argument. Their default layout is the cycle contract.
  for (const routes of [flat, nb3]) {
    for (const template of ["idle", "none"]) {
      const { request, spec, w, idle } = await sheetRequest(routes, template);
      const chosen = template === "idle" ? idle : undefined;
      const inputs = await loadBibleInputs(spec, w.bible, w.bibleDir);
      if (!nativeAlphaRoute(routes.sheet))
        inputs.ground = await groundColour(w.bible.palette, inputs.subject);
      const grid = frameGrid(spec, w.profile, 1);
      const motion = motionLines(chosen, undefined);
      if (routes === flat) {
        assert.equal(request.prompt, buildSheetPrompt(spec, w.bible, grid, inputs, false, motion));
      } else {
        const layout = sheetLayout(spec, w.bible, grid, inputs, false, [
          ...motion,
          ...frameGuidance(chosen, grid.count),
        ]);
        assert.deepEqual(texts(request), [
          layout.style,
          ...layout.labels.map((l) => (typeof l === "string" ? l : l.plain)),
          layout.subject,
        ]);
      }
    }
  }
});
