import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { decodePng, encodePng } from "../../src/image/raster.ts";
import { image } from "../../src/puppet/paint.ts";
import { InvalidReading, makePuppet, project } from "../../src/puppet/stage.ts";
import { checked, drawing, plan } from "../fixtures/painted-script.ts";

const label = { picture: "case", fault: "fixed duplicate dial", omit: "pointer", remedy: "paint" };
const check = {
  fault: "second dial, faded root shows above the back",
  omit: "tick marks",
  remedy: "paint",
};
const fit = { picture: "dial", fault: "rotating frame", omit: "frame", remedy: "paint" };

async function build(
  t: TestContext,
  mode:
    | "clean"
    | "better"
    | "worse"
    | "failed"
    | "invalid"
    | "cast"
    | "repair"
    | "unknown"
    | "more"
    | "fewer"
    | "higher"
    | "same"
    | "badChoice",
  template?: Parameters<typeof makePuppet>[6],
) {
  const dir = await mkdtemp(join(tmpdir(), "repaint-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = await project({});
  const data = plan([
    { name: "body", pictures: { case: "coat to hem" } },
    {
      name: "wheel",
      pictures: { dial: "clock face, no soft root. Do not paint a faded end at the joint" },
    },
  ]);
  Object.assign(data.parts[0]!.pictures[0]!, {
    details: [
      { detail: "trouser seat", hidden: true },
      { detail: "brass button", hidden: false },
    ],
  });
  const paints: string[] = [];
  const calls: string[] = [];
  const reviews: {
    roles: string[];
    faults: unknown;
    assembly: string;
    original?: string | undefined;
  }[] = [];
  const side = decodePng(drawing());
  const result = await makePuppet(
    input,
    side,
    dir,
    async (prompt, images, schema, kind) => {
      calls.push(kind);
      const first = paints.length === 1;
      const both = first || !template;
      const extraNote = mode === "more" || mode === "higher";
      const stillFaulty = first || mode === "worse" || extraNote;
      if (!paints.length) return schema.parse(template ? { ...data, add: [], remove: [] } : data);
      if (images[1]?.role === "shapes")
        return schema.parse({
          labels: both
            ? [
                { name: "case", value: [1, 3] },
                { name: "dial", value: [2] },
              ]
            : [{ name: "dial", value: [1, 2, 3] }],
          assessments:
            first && !template && mode !== "unknown"
              ? [{ ...label, remedy: mode === "clean" ? "overlap" : "paint" }]
              : [],
          warnings:
            first && mode === "worse"
              ? ["thin brim"]
              : !first && (template || extraNote)
                ? ["dull rim"]
                : [],
          faults: [],
        });
      if (images[0]?.role === "cutouts") {
        const reply = JSON.parse(checked(both && (first || mode !== "repair") ? 2 : 1).text);
        if (mode === "repair" && first) reply.readings[0].writing = "mirrored";
        if (!template && mode !== "unknown" && stillFaulty)
          reply.readings[0].assessments = [
            { ...check, remedy: mode === "clean" ? "rig" : "paint" },
          ];
        return schema.parse(reply);
      }
      if (kind === "correction") {
        const assessments =
          mode === "unknown"
            ? [{ ...fit, picture: "unlisted" }]
            : mode !== "repair" && stillFaulty
              ? [
                  {
                    ...fit,
                    picture: template ? "wheel" : "dial",
                    remedy: mode === "clean" ? "rig" : "paint",
                  },
                ]
              : [];
        reviews.push({
          roles: images.map((i) => i.role),
          faults: JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!).repaintFaults,
          assembly: images[2]!.sha256,
          original: images[3]?.sha256,
        });
        const paintChoice =
          mode === "worse" || mode === "fewer"
            ? "original"
            : mode === "same" || mode === "higher"
              ? "same"
              : mode === "badChoice"
                ? "both"
                : "replacement";
        return schema.parse({
          assessments,
          ...(images[3] && { paintChoice }),
          ...(!template && {
            faults: !first && mode === "more" && images[3] ? ["tilt"] : [],
            change: {},
          }),
        });
      }
      if (!first && mode === "invalid") throw new InvalidReading("bad placement");
      return schema.parse({
        height: 20,
        warnings: [],
        parts: ["body", "wheel"].map((name, i) => ({
          name,
          parent: i ? "body" : null,
          pin: [0.5, 0.5],
          attach: mode === "repair" || (mode === "higher" && !first) ? [0.1, 0.5] : [0.5, 0.5],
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
              moments: [{ angles: [], contact: null, height: 20, rise: null }],
            },
          },
        ],
      });
    },
    async (prompt) => {
      paints.push(prompt);
      if (paints.length === 1) return drawing();
      if (mode === "failed") throw new Error("unavailable");
      const next = decodePng(drawing());
      for (let i = 0; i < next.data.length; i += 4) next.data[i] = 0;
      if (mode === "better") {
        for (let y = 25; y < 30; y++)
          for (let x = 50; x < 66; x++) next.data[(y * next.width + x) * 4 + 3] = 0;
      }
      return encodePng(next);
    },
    true,
    template,
    undefined,
    () => {},
  );
  return {
    result,
    reviews,
    paints,
    calls,
    dial: input.parts["dial"]!,
    red: input.parts["dial"]!.data.some((v, i) => i % 4 === 0 && v === 255),
    sheet: image(side, "cast"),
  };
}

test("both sheet readings and moving review share one repaint and the better refit survives", async (t) => {
  const { result, paints, calls, red, dial } = await build(t, "better");
  assert.equal(paints.length, 2);
  for (const value of [
    "body / case",
    "no soft root",
    "Do not paint a faded end at the joint",
    "wheel / dial",
    label.fault,
    label.omit,
    check.fault,
    check.omit,
    fit.fault,
    fit.omit,
  ])
    assert.ok(paints[1]!.includes(value), value);
  assert.deepEqual(calls, [
    "short",
    "short",
    "short",
    "joints",
    "correction",
    "short",
    "short",
    "joints",
    "correction",
  ]);
  assert.equal(red, false);
  assert.deepEqual(result.reviewNotes, []);
  assert.deepEqual([dial.width, dial.height], [16, 20]);
});

test("a cast fit repaints only the requested picture and reviews it again", async (t) => {
  const source = await build(t, "clean");
  const { paints, calls, red, result } = await build(t, "cast", {
    rig: source.result.rig,
    sheet: source.sheet,
  });
  assert.equal(paints.length, 2);
  for (const value of ["wheel / dial", fit.fault, fit.omit]) assert.ok(paints[1]!.includes(value));
  assert.ok(!paints[1]!.includes("body / case"));
  assert.ok(result.warnings.includes("dull rim"));
  assert.equal(calls.filter((c) => c === "correction").length, 2);
  assert.equal(red, false);
});

for (const mode of ["failed", "invalid", "worse"] as const)
  test(mode + " repaint leaves original paint and reports the fault without looping", async (t) => {
    const { paints, result, red, calls } = await build(t, mode);
    assert.equal(paints.length, 2);
    if (mode === "invalid") assert.equal(calls.filter((c) => c === "joints").length, 2);
    assert.equal(red, true);
    if (mode === "worse") assert.ok(result.reviewNotes.includes("thin brim"));
    assert.ok(result.reviewNotes.some((n) => n.includes(label.fault)));
  });

test("joint overlap and correctable geometry buy no paint or extra reviews", async (t) => {
  const { paints, calls } = await build(t, "clean");
  assert.equal(paints.length, 1);
  assert.deepEqual(calls, ["short", "short", "short", "joints", "correction"]);
});

test("the piece ending at the hem excludes the clothes it hides", async (t) => {
  const { paints } = await build(t, "clean");
  assert.ok(
    paints[0]!.includes("body / case: coat to hem. Leave out: trouser seat. Include: brass button"),
  );
});

test("a clean isolated repair retires both sheet requests without buying another repaint", async (t) => {
  const { paints, result } = await build(t, "repair");
  assert.equal(paints.length, 2);
  for (const value of [label.fault, label.omit, check.fault, check.omit])
    assert.ok(paints[1]!.includes(value));
  assert.deepEqual(result.reviewNotes, []);
});

test("an unknown paint target stays in the report without guessing a picture", async (t) => {
  const { paints, result } = await build(t, "unknown");
  assert.equal(paints.length, 1);
  assert.ok(result.warnings.some((note) => note.includes("unlisted") && note.includes(fit.fault)));
});

test("comparison shows the finished original and ordered faults only on first repaint review", async (t) => {
  const { reviews } = await build(t, "more");
  assert.deepEqual(
    reviews.map((r) => r.roles.slice(2)),
    [["assembly"], ["assembly", "original"], ["assembly"]],
  );
  assert.equal(reviews[1]!.original, reviews[0]!.assembly);
  assert.deepEqual(
    reviews.map((r) => r.faults),
    [
      undefined,
      {
        case: [label, check].map((a) => a.fault + ". Leave out: " + a.omit),
        dial: [fit.fault + ". Leave out: " + fit.omit],
      },
      undefined,
    ],
  );
});

test("reviewer keeps a replacement with equal flagged pictures and more notes", async (t) => {
  const { red, result } = await build(t, "more");
  assert.equal(red, false);
  assert.ok(result.reviewNotes.includes("dull rim"));
  for (const a of [check, fit]) assert.ok(result.reviewNotes.some((n) => n.includes(a.fault)));
});

test("reviewer rejects a replacement with fewer flagged pictures", async (t) => {
  const { red, result } = await build(t, "fewer");
  assert.equal(red, true);
  assert.ok(result.reviewNotes.some((n) => n.includes(label.fault)));
});

test("same choice keeps the original on an equal standing match", async (t) => {
  assert.equal((await build(t, "same")).red, true);
});

test("an invalid choice keeps the original", async (t) => {
  assert.equal((await build(t, "badChoice")).red, true);
});

test("same choice favours a higher replacement standing match", async (t) => {
  assert.equal((await build(t, "higher")).red, false);
});
