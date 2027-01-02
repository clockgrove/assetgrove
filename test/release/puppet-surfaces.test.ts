import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodePng } from "../../src/image/raster.ts";
import * as pairs from "../../src/puppet/pairs.ts";
import { image } from "../../src/puppet/paint.ts";
import { makePuppet, project } from "../../src/puppet/stage.ts";
import { checked, drawing, plan } from "../fixtures/painted-script.ts";

for (const [name, outer, inner, repair, scenario] of [
  ["hand", "bare knuckles", "open palm", false],
  ["boot", "plain leather", "plain leather", false],
  ["shoe", "outer star", "no mark", false],
  ["paw", "fur", "pads", false],
  ["wheel", "hub", "rim", false, "cast a four-wheel cart with one far wheel"],
  ["glove", "seam", "lining", false, "cast a complete rig after adding a cycle"],
  ["grip", "cloth", "cloth", false],
  ["hand", "bare knuckles", "open palm", true],
  ["hand", "bare knuckles", "open palm", "both"],
] as const) {
  const action =
    repair === "both"
      ? "repair both uses of a shared"
      : repair
        ? "repair a falsely shared"
        : "plan a hidden far";
  test(scenario ?? action + " " + name, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pair-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const side = decodePng(drawing());
    const view = image(side, "turnaround");
    const list = join(dir, "parts.json");
    const specs: Parameters<typeof plan>[0] = [
      { name: "body", pictures: { body: "body" } },
      { name, pictures: { [name]: name } },
    ];
    const far = name === "glove" ? "back_glove" : "far_" + name;
    if (name === "glove") specs.push({ name: far, pictures: { [far]: "lining" } });
    const supplied = name === "shoe" || name === "glove" || repair === "both";
    if (supplied) await writeFile(list, JSON.stringify(specs));
    const rig = join(dir, "rig.json");
    const cart = name === "wheel";
    const joint = { pin: [0.5, 0.5], attach: [0, 0], rest: 0 };
    if (cart) {
      const parts = ["body", "wheel", "rear", "far_wheel", "far_rear"].map((id, i) => ({
        ...joint,
        name: id,
        parent: i ? "body" : null,
        pictures: [i ? name : id],
        far: i > 2,
      }));
      const images = { body: "body.png", wheel: "wheel.png" };
      await writeFile(rig, JSON.stringify({ height: 24, images, parts, cycles: {} }));
    }
    const input = await project(cart ? { rig } : supplied ? { parts: list } : {});
    let distinct = outer !== inner;
    let split = (distinct && !repair) || name === "grip";

    const ids = ["body", name, ...(split ? [far] : [])];
    const names = ["body", name, far];
    const angles = names.map((name) => ({ name, value: 0 }));
    const value = { travels: false, moments: [{ angles, contact: null, height: 24, rise: null }] };
    const data = plan(specs);
    if (name === "glove") {
      data.parts[2]!.side = "far";
      data.parts[2]!.pictures[0]!.nearPicture = name;
    }
    if (name === "grip")
      data.parts.push({
        ...plan([{ name: far, pictures: { [far]: "held object" } }]).parts[0]!,
        side: "far",
      });
    const pair = data.parts[1]!;
    Object.assign(pair, {
      side: "near",
      comparison: {
        appearance: split && distinct ? "different" : "same",
        outer,
        inner: repair ? outer : inner,
      },
    });
    const events: unknown[] = [];
    let checks = 0;
    const build = (source: typeof input, template?: Parameters<typeof makePuppet>[6]) =>
      makePuppet(
        source,
        side,
        dir,
        async (prompt, images, schema, kind) => {
          if (images[1] === view) return schema.parse(data);
          if (template && kind === "correction") return schema.parse({});
          if (template && images[1] === template.sheet)
            return schema.parse({ ...data, add: [], remove: [] });
          if (images[1]?.role === "shapes") {
            const labels = JSON.parse(prompt.split("<data>")[1]!.split("</data>")[0]!);
            assert.deepEqual(
              labels.map((p: { id: string }) => p.id),
              ids,
            );
            assert.ok(labels[1].value.includes(outer));
            if (split) assert.ok(labels[2].value.includes(inner));
            return schema.parse({
              warnings: [],
              faults: [],
              labels: ids.map((name, i) => ({ name, value: !split && i === 0 ? [1, 3] : [i + 1] })),
            });
          }
          if (images[0]?.role === "cutouts") {
            assert.equal(images.length, 1);
            const first = checks++ === 0;
            const reply = JSON.parse(checked(first ? ids.length : 1).text);
            if (distinct) {
              if (first)
                Object.assign(reply.readings[1], { pair: true, side: "right", shows: outer });
              if (!first || split)
                Object.assign(reply.readings.at(-1), { pair: true, side: "left", shows: inner });
            }
            if (repair === "both" && checks <= 2)
              Object.assign(reply.readings.at(-1), {
                side: first ? "left" : "right",
                surface: "outer",
              });
            return schema.parse(reply);
          }
          if (kind === "correction") return schema.parse({ faults: [], change: {} });
          return schema.parse({
            height: 24,
            warnings: [],
            parts: names.map((name, i) => ({
              name,
              parent: i ? "body" : null,
              ...joint,
              size: null,
              offsets: null,
              soft: false,
              bends: false,
              far: i === 2,
            })),
            cycles: [{ name: "walk", value }],
          });
        },
        async (prompt) => {
          events.push("paint");
          if (checks) {
            const target = repair === "both" && checks === 1 ? name : far;
            assert.ok(prompt.includes(target + " / " + target));
            assert.ok(!prompt.includes("body / body"));
          }
          return drawing();
        },
        true,
        template,
        undefined,
        (count) => events.push(count),
        [view],
      );
    const stage = await build(input);
    assert.deepEqual(events, [
      "paint",
      Number(!!repair),
      ...(repair === "both" ? ["paint", 1] : []),
      ...(repair ? ["paint"] : []),
    ]);
    assert.equal(checks, repair === "both" ? 3 : repair ? 2 : 1);
    if (cart) {
      data.parts.push({
        ...plan([{ name: far, pictures: { [far]: inner } }]).parts[0]!,
        side: "far",
      });
      data.parts[2]!.pictures[0]!.nearPicture = name;
      checks = 0;
      const cast = await build(await project({}), { rig: stage.rig, sheet: image(side, "cast") });
      for (const r of [stage.rig, cast.rig]) {
        assert.deepEqual(r.nearPictures, { [far]: name });
        assert.deepEqual(pairs.Pairing.farRepairs(r, true), [far]);
        assert.deepEqual(
          r.parts.map((p) => p.pictures),
          [["body"], [name], [name], [far], [far]],
        );
      }
      return;
    }
    assert.deepEqual(
      stage.rig.parts.map((p) => p.pictures),
      [["body"], [name], [distinct || split ? far : name]],
    );
    assert.equal(
      stage.warnings.some((w) => w.includes(far)),
      !!repair,
    );
    if (name === "boot" || name === "glove") {
      await writeFile(rig, JSON.stringify(stage.rig));
      for (const id of ids) await writeFile(join(dir, id + ".png"), drawing());
      const motion = await project({ rig, cycles: "walk,wave" });
      Object.assign(pair, { comparison: { appearance: "different", outer, inner: "lining" } });
      const wave = await makePuppet(
        motion,
        side,
        dir,
        async (_, images, schema, kind) =>
          schema.parse(
            images[1] === view
              ? data
              : kind === "correction"
                ? { faults: [], change: {} }
                : { warnings: [], cycles: [{ name: "wave", value }] },
          ),
        async () => assert.fail(),
        true,
        undefined,
        undefined,
        () => assert.fail(),
        [view],
      );
      assert.deepEqual(wave.rig.parts, JSON.parse(JSON.stringify(stage.rig.parts)));
      assert.ok(wave.rig.cycles.wave);
      if (name === "glove") {
        assert.deepEqual(wave.rig.nearPictures, { [far]: name });
        data.parts.pop();
        Object.assign(pair, { comparison: { appearance: "same", outer, inner: outer } });
        checks = 0;
        distinct = split = false;
        ids.pop();
        const cast = await build(await project({}), { rig: wave.rig, sheet: image(side, "cast") });
        assert.deepEqual(cast.rig.parts[2]!.pictures, [name]);
      }
    }
  });
}
