import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ScriptedProvider } from "../../src/gateway/scripted.ts";
import type { VisionRequest, ImageRequest } from "../../src/gateway/provider.ts";
import { fill } from "../../src/contact.ts";
import { blit } from "../../src/sheet/import.ts";
import { createRaster, decodePng, encodePng, setPixel } from "../../src/image/raster.ts";
import { sha256 } from "../../src/request.ts";
import { flipHorizontal, resampleTo } from "../../src/image/resample.ts";
import { crop } from "../../src/image/region.ts";
import { numbered, shapes, combine } from "../../src/puppet/cut.ts";
import { cli } from "../../src/testing/cli.ts";
import { approve } from "../fixtures/env.ts";
import { drawing } from "../fixtures/painted-script.ts";
import { syntheticWorld, syntheticBibleMd } from "../fixtures/synthetic.ts";

function samePixels(actual: Uint8Array, expected: ReturnType<typeof decodePng>) {
  assert.equal(sha256(encodePng(decodePng(actual))), sha256(encodePng(expected)));
}
for (const scenario of [
  "two repairs",
  "far repair",
  "second failure",
  "local flip",
  "四文字",
  "wrong edit digits",
  "outline retry",
  "digit retry",
  "white jersey",
  "white edit ground",
  "detached ball",
  "gradient",
  "texture",
  "texture noise",
  "texture opaque",
  "texture offset",
  "gradient shadow",
  "white shadow",
  "wrong part digits",
  "quadruped",
]) {
  test("camera check – " + scenario, async (t) => {
    const w = await syntheticWorld();
    const path = "refs/fern-sheet.png";
    const badEdit = scenario === "wrong edit digits";
    const outline = scenario === "outline retry";
    const retry = scenario === "digit retry";
    const opaque = scenario === "white jersey";
    const whiteEdit = scenario === "white edit ground";
    const offset = scenario === "texture offset";
    const detached = scenario === "texture noise" || scenario === "texture opaque";
    const texture = scenario === "texture" || detached || offset;
    const shadow = scenario === "gradient shadow" || scenario === "white shadow";
    const gradient = scenario === "gradient" || texture || shadow;
    const digits =
      opaque ||
      whiteEdit ||
      gradient ||
      scenario === "detached ball" ||
      badEdit ||
      retry ||
      outline ||
      scenario === "wrong part digits";
    const writing = scenario === "四文字" || digits;
    const original = writing ? createRaster(96, 192) : decodePng(drawing());
    const white = [255, 255, 255, 255];
    const red = [255, 0, 0, 255];
    if (opaque) fill(original, 0, 0, 96, 192, white);
    if (gradient) for (let y = 0; y < 192; y++) fill(original, 0, y, 96, 1, [y, y, y, 255]);
    if (shadow) {
      if (scenario === "white shadow") fill(original, 0, 0, 96, 192, white);
      for (let y = 120; y < 190; y++) {
        const shade = scenario === "white shadow" ? 205 : y - 10;
        fill(original, 60, y, 35, 1, [shade, shade, shade, 255]);
      }
    }
    if (texture) for (let x = 0; x < 96; x += 2) fill(original, x, 0, 1, 192, white);
    if (scenario === "detached ball") fill(original, 75, 60, 18, 18, red);
    if (writing && !texture)
      for (let y = 5; y < 185; y++)
        for (let x = 3; x < (y < 80 ? 30 : 60); x++) setPixel(original, x, y, [255, 0, 0, 255]);
    if (opaque || whiteEdit) fill(original, 6, 85, 48, 80, white);
    if (offset) fill(original, 48, 24, 36, 120, red);
    else if (texture) fill(original, 24, 0, 48, 192, red);
    if (detached) fill(original, 6, 48, 12, 12, red);
    await writeFile(join(w.bibleDir, path), encodePng(original));
    const bible = await syntheticBibleMd(w, (b) => {
      b.identities.fern = {
        approved: true,
        version: "1",
        turnaround: path,
        signatureFeatures: ["scarf"],
        proportions: "small",
        palette: ["#ff0000"],
      };
      b.anchors.positive.find((a) => a.path === path)!.view = "left";
    });
    const profile = join(w.dir, "profile.json");
    await writeFile(profile, JSON.stringify(w.profile));
    const script = fileURLToPath(new URL("../fixtures/painted-script.ts", import.meta.url));
    approve(script);
    const args = [
      "puppet",
      "--provider-script",
      script,
      "--subject",
      "fern",
      "--profile",
      profile,
      "--bible",
      bible,
      "--runs",
      w.runsDir,
      "--json",
    ];
    const both = scenario === "two repairs";
    const far = both || scenario === "far repair" || scenario === "second failure";
    const inscription = digits ? "27" : "四文字";
    const flip = scenario === "local flip";
    const aligned = flipHorizontal(original);
    const approved = decodePng(encodePng(aligned));
    if (writing) setPixel(approved, 90, 9, [0, 0, 0, 255]);
    if (opaque || whiteEdit) fill(approved, 43, 85, 48, 80, red);
    if (whiteEdit) fill(approved, 48, 90, 32, 65, white);
    if (texture) {
      approved.data.fill(0);
      if (offset) fill(approved, 12, 24, 36, 120, red);
      else fill(approved, 24, 0, 48, 192, red);
      if (detached) fill(approved, 78, 48, 12, 12, red);
      setPixel(approved, 46, offset ? 36 : 9, [0, 0, 0, 255]);
    }
    const edited = decodePng(encodePng(approved));
    if (opaque || (gradient && !texture))
      for (let y = 0; y < 192; y++)
        for (let x = 0; x < 96; x++)
          if (y < 5 || y >= 185 || x >= 93 || x < (y < 80 ? 66 : 36))
            setPixel(edited, x, y, [0, 0, 0, 0]);
    const sheet = decodePng(drawing());
    setPixel(sheet, 2, 2, [0, 0, 255, 255]);
    const cuts = shapes(sheet);
    const first = combine([cuts[0]!, cuts[2]!]);
    const second = cuts[1]!.image;
    const replacement = encodePng(
      resampleTo(second, 2, { x: 1, y: 1 }, { width: 34, height: 52 }, "crisp"),
    );
    const padded = resampleTo(
      edited,
      gradient ? 4 : digits ? 1 : 2,
      { x: digits ? 280 : 150, y: digits ? 32 : 0 },
      gradient ? { width: 1024, height: 1536 } : { width: 768, height: 400 },
      "crisp",
    );
    // A second figure on a wide canvas. The first has the same bounds but the wrong outline.
    const wrong = createRaster(96, 192);
    for (let y = 5; y < 185; y++)
      for (let x = 36; x < 93; x++) setPixel(wrong, x, y, [255, 0, 0, 255]);
    if (writing && !gradient) blit(padded, wrong, 0, 0);
    if (scenario === "texture noise")
      for (let i = 3; i < padded.data.length; i += 4) padded.data[i] ||= 2;
    if (whiteEdit || scenario === "texture opaque")
      for (let i = 0; i < padded.data.length; i += 4)
        if (!padded.data[i + 3]) padded.data.set(white, i);
    const names = [both ? "arm" : "body", far ? "far_arm" : "head"];
    const body = offset
      ? { x: 12, y: 24, width: 36, height: 120 }
      : { x: 24, y: 0, width: 48, height: 192 };
    const detail = detached
      ? { x: 78, y: 48, width: 12, height: 12 }
      : texture
        ? { x: 36, y: 30, width: 12, height: 24 }
        : { x: 48, y: 0, width: 48, height: approved.height / 2 };
    const bounds = ({ x, y, width, height }: typeof body) => ({
      left: x / 96,
      top: y / approved.height,
      right: (x + width) / 96,
      bottom: (y + height) / approved.height,
    });
    const calls: ImageRequest[] = [];
    let editChecks = 0,
      checks = 0,
      joints = 0;
    t.mock.method(ScriptedProvider.prototype, "generateImage", async (req: ImageRequest) => {
      calls.push(req);
      const edits = badEdit || outline || retry ? 2 : Number(writing);
      const edit = calls.length <= edits;
      const repair = calls.length > edits + 1;
      assert.equal(req.size, edit ? "1024x1536" : "1536x1024");
      if (edit && calls.length === 2) {
        assert.notEqual(req.prompt, calls[0]!.prompt);
        if (!outline) assert.ok(req.prompt.includes("21"));
      }
      samePixels(req.references[0]!.bytes, edit ? aligned : approved);
      assert.equal(req.references.length, edit || far || repair ? 2 : 1);
      if (edit) samePixels(req.references[1]!.bytes, original);
      else if (req.references.length === 2)
        samePixels(req.references[1]!.bytes, numbered([crop(approved, detail)]));
      if (repair) {
        assert.ok(req.prompt.includes(names[both && calls.length === 2 ? 0 : 1]!));
        assert.ok(!req.prompt.includes("body / body"));
      }
      return {
        requestId: "paint-" + calls.length,
        images: [
          {
            mediaType: "image/png",
            bytes: edit
              ? encodePng(outline && calls.length === 1 ? wrong : padded)
              : repair
                ? both && calls.length === 2
                  ? encodePng(first)
                  : replacement
                : encodePng(sheet),
          },
        ],
      };
    });
    t.mock.method(
      ScriptedProvider.prototype,
      "analyzeImages",
      async ({ prompt, images, responseSchema }: VisionRequest) => {
        const reply = (data: unknown) => ({ requestId: "read", text: JSON.stringify(data) });
        const required = responseSchema?.["required"] as string[];
        if (required.includes("texts")) {
          editChecks++;
          assert.ok(!prompt.includes("<data>"));
          assert.equal(images.length, 1);
          samePixels(images[0]!.bytes, approved);
          assert.ok(!prompt.includes(inscription));
          return reply({
            writing: "right",
            texts:
              scenario === "wrong part digits"
                ? [
                    { text: "2", covered: true },
                    { text: "27", covered: false },
                  ]
                : [
                    {
                      text: badEdit || (retry && editChecks === 1) ? "21" : inscription,
                      covered: false,
                    },
                  ],
          });
        }
        if (required.includes("readings")) {
          checks++;
          assert.equal(images.length, 1);
          assert.equal(prompt.includes("far_arm"), false);
          samePixels(
            images[0]!.bytes,
            numbered(checks === 1 ? [first, second] : [both && checks === 2 ? first : second]),
          );
          const single = {
            what: "head",
            points: "none",
            pair: false,
            shows: "",
            side: "none",
            writing: "absent",
            texts: [],
          };
          const wrong = checks === 1 || scenario === "second failure";
          const part = far
            ? {
                ...single,
                what: "hand",
                pair: true,
                shows: "thumb",
                side: wrong ? "right" : "left",
              }
            : writing
              ? {
                  ...single,
                  writing: !digits && wrong ? "mirrored" : "right",
                  texts: [{ text: digits && wrong ? "21" : inscription, covered: false }],
                }
              : single;
          return reply({
            readings:
              checks === 1
                ? [
                    { number: 2, ...part },
                    both
                      ? { ...part, number: 1, side: "right", points: "left" }
                      : {
                          number: 1,
                          ...single,
                          ...(digits && {
                            writing: "right",
                            texts: [{ text: "2", covered: true }],
                          }),
                          ...(flip && { pair: true, side: "left", points: "left" }),
                        },
                  ]
                : [
                    {
                      number: 1,
                      ...part,
                      ...(both && checks === 2 && { side: "left", points: "left" }),
                    },
                  ],
          });
        }
        if (required.includes("writing")) {
          samePixels(images[0]!.bytes, aligned);
          samePixels(images[1]!.bytes, original);
          return reply({
            warnings: [],
            biped: scenario !== "quadruped",
            writing: scenario === "wrong part digits" ? ["27", "28"] : writing ? [inscription] : [],
            parts: names.map((name, i) => ({
              name,
              side: i && far ? "far" : both || (flip && !i) ? "near" : "single",
              pictures: [{ name, value: name, box: bounds(texture && !i ? body : detail) }],
            })),
          });
        }
        samePixels(images[0]!.bytes, approved);
        if (required.includes("labels"))
          return reply({
            labels: names.map((name, i) => ({ name, value: i ? [2] : [1, 3] })),
            warnings: [],
            faults: [],
          });
        assert.equal(prompt.includes("<measurements>"), scenario !== "quadruped");
        if (required.includes("change")) return reply({ faults: [], change: {} });
        joints++;
        samePixels(
          images[1]!.bytes,
          numbered([flip || both ? flipHorizontal(first) : first, second]),
        );
        return reply({
          warnings: [],
          height: 24,
          parts: names.map((name, i) => ({
            name,
            parent: i ? names[0] : null,
            pin: [0.5, 0.5],
            attach: [0, 0],
            rest: 0,
            size: null,
            offsets: null,
            far: false,
            soft: false,
            bends: false,
          })),
          cycles: [
            {
              name: "walk",
              value: {
                travels: false,
                moments: [
                  {
                    angles: names.map((name) => ({ name, value: 0 })),
                    contact: null,
                    height: 24,
                    rise: null,
                  },
                ],
              },
            },
          ],
        });
      },
    );
    const { plan } = JSON.parse((await cli([...args, "--dry-run"])).stdout);
    const extra = plan.perAdditionalRepair.reduce(
      (sum: number, c: { estimatedCostUsd: number }) => sum + c.estimatedCostUsd,
      0,
    );
    const result = await cli([...args, "--cap", String(plan.estimateUsd + (both ? extra : 0))]);
    const data = JSON.parse(result.stdout);
    assert.equal(editChecks, badEdit || retry ? 2 : Number(writing), result.stderr.slice(-500));
    if (badEdit) {
      assert.notEqual(result.code, 0);
      assert.ok(data.error.message.includes("21") && data.error.message.includes("27"));
      assert.deepEqual([calls.length, checks, joints], [2, 0, 0]);
      return;
    }
    if (scenario === "second failure") {
      assert.notEqual(result.code, 0);
      assert.ok(
        data.error.message.includes("far_arm") && data.error.message.includes("right"),
        data.error.message,
      );
      assert.equal(joints, 0);
    } else {
      assert.equal(result.code, 0, result.stderr.slice(-500));
      assert.equal(joints, 1);
      samePixels(await readFile(join(data.runDir, "parts", names[1] + ".png")), second);
      assert.deepEqual(decodePng(await readFile(join(data.runDir, "side.png"))), approved);
    }
    assert.equal(calls.length, retry || outline ? 4 : writing || both ? 3 : far ? 2 : 1);
    assert.equal(checks, both ? 3 : far || writing ? 2 : 1);
    assert.deepEqual(
      plan.perCall
        .filter((c: { operation: string }) => c.operation === "puppet-paint")
        .map((c: { purpose: string }) => c.purpose),
      ["restore writing if mirrored", "retry writing edit", "sheet", "repaint", "repair picture"],
    );
  });
}
