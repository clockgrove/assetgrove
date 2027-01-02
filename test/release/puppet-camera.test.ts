import "../fixtures/command-directory.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Journal } from "../../src/runs/journal.ts";
import { runIdOfDir } from "../../src/runs/dir.ts";
import { ProviderError } from "../../src/errors.ts";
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
  "resume invalid reading",
  "resume failed edit",
  "resume fallback",
  "gradient",
  "wrong part digits",
  "quadruped",
]) {
  test("camera check – " + scenario, async (t) => {
    const w = await syntheticWorld();
    const path = "refs/fern-sheet.png";
    const badEdit = scenario === "wrong edit digits";
    const outline = scenario === "outline retry";
    const resume = scenario.startsWith("resume");
    const failedEdit = scenario === "resume failed edit";
    const failedChecks = scenario === "resume fallback";
    const retry = scenario === "digit retry" || resume;
    const gradient = scenario === "gradient";
    const digits = gradient || badEdit || retry || outline || scenario === "wrong part digits";
    const writing = scenario === "四文字" || digits;
    const original = writing ? createRaster(96, 192) : decodePng(drawing());
    if (gradient) for (let y = 0; y < 192; y++) fill(original, 0, y, 96, 1, [y, y, y, 255]);
    if (writing)
      for (let y = 5; y < 185; y++)
        for (let x = 3; x < (y < 80 ? 30 : 60); x++) setPixel(original, x, y, [255, 0, 0, 255]);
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
    const fallback = gradient || badEdit || failedChecks;
    const edited = decodePng(encodePng(aligned));
    if (writing) setPixel(edited, 90, 9, [0, 0, 0, 255]);
    const approved = fallback ? aligned : edited;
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
      digits ? 1 : 2,
      { x: digits ? 280 : 150, y: digits ? 32 : 0 },
      { width: 768, height: 400 },
      "crisp",
    );
    const copies = structuredClone(padded);
    if (outline) blit(copies, edited, 0, 0);
    const names = [both ? "arm" : "body", far ? "far_arm" : flip ? "far_body" : "head"];
    const detail = { x: 48, y: 0, width: 48, height: approved.height / 2 };
    const box = { left: 0.5, top: 0, right: 1, bottom: 0.5 };
    const edits = badEdit || outline || retry ? 2 : Number(writing && !gradient);
    const calls: ImageRequest[] = [];
    let editChecks = 0,
      checks = 0,
      joints = 0;
    t.mock.method(ScriptedProvider.prototype, "generateImage", async (req: ImageRequest) => {
      calls.push(req);
      const edit = calls.length <= edits;
      const repair = calls.length > edits + 1;
      assert.equal(req.size, edit ? "1024x1536" : "1536x1024");
      if (edit && calls.length === 2) {
        assert.notEqual(req.prompt, calls[0]!.prompt);
        if (!outline && !resume) assert.ok(req.prompt.includes("21"));
      }
      if (failedEdit && calls.length === 1) throw new ProviderError("busy", { status: 503 });
      samePixels(req.references[0]!.bytes, edit ? aligned : approved);
      const board = !edit && (far || flip || repair);
      assert.equal(req.references.length, 1 + Number(board) + Number(edit || fallback));
      if (edit || fallback) samePixels(req.references.at(-1)!.bytes, original);
      if (board) samePixels(req.references[1]!.bytes, numbered([crop(approved, detail)]));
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
              ? encodePng(outline && calls.length === 1 ? copies : padded)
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
          if (failedChecks) throw new ProviderError("unavailable");
          if (scenario === "resume invalid reading" && editChecks === 1)
            return { requestId: "invalid", text: "{" };
          assert.ok(!prompt.includes("<data>"));
          assert.equal(images.length, 1);
          samePixels(images[0]!.bytes, edited);
          assert.ok(!prompt.includes(inscription));
          return reply({
            writing: "right",
            texts:
              scenario === "wrong part digits"
                ? [
                    { text: "2", partial: true },
                    { text: "27", partial: false },
                  ]
                : [
                    {
                      text: badEdit || (retry && !resume && editChecks === 1) ? "21" : inscription,
                      partial: false,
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
            surface: "unsure",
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
                  texts: [{ text: digits && wrong ? "21" : inscription, partial: false }],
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
                            texts: [{ text: "2", partial: true }],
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
              side: i && (far || flip) ? "far" : (both || flip) && !i ? "near" : "single",
              keepEdges: null,
              comparison:
                (both || flip) && !i
                  ? { appearance: "different", outer: "back", inner: "palm" }
                  : null,
              pictures: [{ name, value: name, nearPicture: null, shown: true, box }],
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
        if (resume && joints === 1) throw new Error("interrupted");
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
    assert.ok(extra > 0);
    const command = [...args, "--cap", String(plan.estimateUsd)];
    if (resume) {
      assert.notEqual((await cli(command)).code, 0);
      assert.equal(joints, 1);
    }
    const result = await cli(command);
    const data = JSON.parse(result.stdout);
    assert.equal(editChecks, edits - Number(outline || failedEdit), result.stderr.slice(-500));
    if (scenario === "second failure") {
      assert.notEqual(result.code, 0);
      assert.ok(
        data.error.message.includes("far_arm") && data.error.message.includes("right"),
        data.error.message,
      );
      assert.equal(joints, 0);
    } else {
      assert.equal(result.code, 0, result.stderr.slice(-500));
      assert.equal(joints, resume ? 2 : 1);
      if (resume) {
        const journal = new Journal(data.runDir, runIdOfDir(data.runDir));
        assert.ok(Math.abs(data.spentUsd - journal.spentUsd()) < 1e-9);
      }
      if (badEdit)
        assert.ok(data.warnings.some((w: string) => w.includes("21") && w.includes("27")));
      samePixels(await readFile(join(data.runDir, "parts", names[1] + ".png")), second);
      assert.deepEqual(decodePng(await readFile(join(data.runDir, "side.png"))), approved);
    }
    assert.equal(calls.length, edits + checks);
    assert.equal(checks, both ? 3 : far || writing ? 2 : 1);
    assert.equal(
      plan.perCall.filter((c: { purpose: string }) => c.purpose?.includes("writing")).length,
      gradient ? 0 : 4,
    );
    assert.deepEqual(
      plan.perCall
        .filter((c: { operation: string }) => c.operation === "puppet-paint")
        .map((c: { purpose: string }) => c.purpose),
      [
        ...(gradient ? [] : ["restore writing if mirrored", "retry writing edit"]),
        "sheet",
        "repaint",
        "repair picture",
        "repair picture far",
      ],
    );
    assert.deepEqual(
      plan.reviewRepaint.perCall
        .filter((c: { operation: string }) => c.operation === "puppet-paint")
        .map((c: { purpose: string }) => c.purpose),
      ["review repaint"],
    );
  });
}
