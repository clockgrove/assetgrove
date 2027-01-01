import assert from "node:assert/strict";
import { test } from "node:test";
import { layerPlayerSource } from "../../src/layer-player.ts";

const { createScene } = await import(
  `data:text/javascript;base64,${Buffer.from(layerPlayerSource()).toString("base64")}`
);
const width = 24,
  height = 20;
function picture(value = 0) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([value, value, value, 255], i);
  return { width, height, data };
}
type Picture = ReturnType<typeof picture>;
type Call = {
  target: Picture;
  image: Picture;
  mode: string;
  alpha: number;
  matrix: number[];
  args: number[];
};
const sceneColour = [0.44, 0.57, 0.76];
const local = [0.3, 0.4, 0.5];
const lamp = {
  file: "lamp",
  x: 0,
  y: 0,
  depth: 0.7,
  groundY: 3,
  shadowColour: local,
  shadow: { file: "shadow", x: 10, y: 12 },
};
const arch = { file: "arch", x: 5, y: 0, depth: 0.3, groundY: 18 };
function fixture(options: Record<string, unknown> = {}, opacity = 179) {
  const calls: Call[] = [];
  const fills: string[] = [];
  const contexts: ReturnType<typeof context>[] = [];
  const origins: number[][] = [];
  let loading = true;
  function context() {
    const canvas = picture();
    const stack: { globalCompositeOperation: string; globalAlpha: number; matrix: number[] }[] = [];
    return {
      canvas,
      globalCompositeOperation: "source-over",
      globalAlpha: 1,
      matrix: [] as number[],
      fillStyle: "",
      save() {
        stack.push({
          globalCompositeOperation: this.globalCompositeOperation,
          globalAlpha: this.globalAlpha,
          matrix: this.matrix,
        });
      },
      restore() {
        Object.assign(this, stack.pop()!);
      },
      transform(...args: number[]) {
        this.matrix = args;
      },
      translate(x: number, y: number) {
        origins.push([x, y]);
      },
      fillRect() {
        fills.push(this.fillStyle);
      },
      clearRect() {},
      createRadialGradient() {
        return { addColorStop() {} };
      },
      drawImage(image: Picture, ...args: number[]) {
        if (loading) canvas.data.set(image.data);
        else {
          const { globalAlpha: alpha, globalCompositeOperation: mode, matrix } = this;
          calls.push({ target: canvas, image, args, mode, alpha, matrix });
        }
      },
      ...(loading && {
        getImageData(_x: number, _y: number, w: number, h: number) {
          return { data: canvas.data.slice(0, w * h * 4) };
        },
        putImageData(map: Picture) {
          canvas.data.set(map.data);
        },
      }),
    };
  }
  const document = {
    createElement() {
      const ctx = context();
      contexts.push(ctx);
      return Object.assign(ctx.canvas, { getContext: () => ctx });
    },
  };
  const shade = picture(),
    ground = picture(255),
    mirror = picture(),
    depth = picture(128);
  const index = (x: number, y: number) => 4 * (y * width + x);
  shade.data[index(10, 12)] = shade.data[index(11, 12)] = 255;
  mirror.data[index(7, 14)] = 255;
  ground.data[index(9, 10)] = 0;
  depth.data[index(9, 10)] = 255;
  const images = {
    shade,
    ground,
    mirror,
    depth,
    background: picture(),
    empty: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
    lamp: {
      width: 4,
      height: 12,
      data: new Uint8ClampedArray(4 * 4 * 12).fill(255, 0, 4 * 4 * 10),
    },
    arch: picture(),
    shadow: {
      width: 3,
      height: 1,
      data: new Uint8ClampedArray([0, 0, 0, 31, 0, 0, 0, 0, 0, 0, 0, opacity]),
    },
  };
  Object.assign(globalThis, { document });
  const scene = createScene(
    {
      width,
      height,
      vanish: 0,
      person: 10,
      foot: 10,
      depth: "depth",
      ground: "ground",
      shade: "shade",
      mirror: "mirror",
      background: "background",
      shadowColour: sceneColour,
      sun: { x: 1, y: 0.5 },
      pieces: [arch, lamp],
      ...options,
    },
    images,
  );
  loading = false;
  for (const ctx of contexts) {
    delete ctx.getImageData;
    delete ctx.putImageData;
  }
  const out = context();
  let foot: number[] = [];
  const sizes: number[] = [];
  function frame(x = 6, y = 10, n = 1, radius?: number) {
    calls.length = 0;
    scene.draw(
      out,
      Array.from({ length: n }, () => ({
        x,
        y,
        height: 2,
        radius,
        draw(_ctx: unknown, h: number) {
          sizes.push(h);
          foot = origins.at(-1)!;
        },
      })),
    );
    return calls.filter((c) => c.target === out.canvas);
  }
  const light = () => calls.find((c) => c.mode === "multiply" && c.matrix.length)!;
  const footOrigin = () => foot;
  return { footOrigin, images, light, calls, contexts, fills, frame, sizes, index };
}
function order(f: ReturnType<typeof fixture>, x: number, y: number) {
  return f
    .frame(x, y)
    .filter((c) => c.mode === "source-over" || (c.mode === "destination-out" && c.alpha === 1))
    .map((c) =>
      c.image === f.images.lamp ? "lamp" : c.image === f.images.arch ? "arch" : "figure",
    )
    .slice(1);
}

test("hidden feet use ground depth between a high lamp and a wide arch", () => {
  const f = fixture();
  assert.deepEqual(order(f, 9, 10), ["arch", "figure", "lamp"]);
  f.frame(4, 5);
  assert.deepEqual(f.sizes, [20, 10]);
});
test("flat figures keep pixel height and cross piece foot lines", () => {
  const f = fixture({
    depth: undefined,
    ground: undefined,
    vanish: undefined,
    pieces: [
      { ...lamp, depth: undefined },
      { ...arch, depth: undefined },
    ],
  });
  assert.deepEqual(order(f, 9, 10), ["lamp", "figure", "arch"]);
  assert.deepEqual(order(f, 9, 19), ["lamp", "arch", "figure"]);
  assert.deepEqual(f.sizes, [2, 2]);
});
test("casts share one ground-clipped multiply below pieces and outside existing shade", () => {
  const f = fixture();
  const output = f.frame(5, 10, 2);
  const multiplies = output.filter((c) => c.mode === "multiply");
  assert.equal(multiplies.length, 1);
  const [ground] = multiplies;
  assert.equal(output[1], ground);
  const ops = f.calls.filter((c) => c.target === ground!.image);
  assert.equal(ops.filter((c) => c.matrix[2] === -1 && c.matrix[3] === -0.5).length, 10);
  const [clip, cut, add] = ops.filter((c) => c.mode !== "source-over").slice(0, 3);
  assert.deepEqual(
    [clip!.mode, cut!.mode, add!.mode],
    ["destination-in", "destination-out", "lighter"],
  );
  assert.equal(clip!.image.data[f.index(9, 10) + 3], 0);
  assert.equal(cut!.image, add!.image);
  assert.equal(cut!.image.data[f.index(12, 12) + 3], 255);
  assert.equal(cut!.image.data[f.index(10, 12) + 3], 44);
  assert.equal(f.fills[0], "rgb(112,145,194)");
  assert.equal(cut!.image.data[f.index(11, 12) + 3], 255);
});
test("walking past a lamp to the side shades only the projected strip, with local and fallback factors", () => {
  const f = fixture();
  const samples = [];
  for (const x of [5, 6, 7, 8]) {
    f.frame(x);
    const { matrix, image } = f.light();
    const [a, b, c, d, e, g] = matrix as [number, number, number, number, number, number];
    // Map the two adjacent lit-mask samples back onto the moving torso.
    const hit = [10, 11].find((u) => a * u + c * 12 + e === x && b * u + d * 12 + g === 6);
    const i = f.index(hit ?? 0, 12);
    samples.push(image.data[i + 3] ? Array.from(image.data.slice(i, i + 3)) : null);
  }
  assert.deepEqual(samples, [null, [77, 102, 128], [112, 145, 194], null]);
});
test("shade multiplies boots and fur while soft outlines retain their coverage", () => {
  const f = fixture();
  const output = f.frame();
  const tint = f.light().image;
  const i = f.index(11, 12);
  const factors = Array.from(tint.data.slice(i, i + 3));
  assert.deepEqual(
    output
      .filter((c) => c.alpha === 1 && c.mode !== "source-over" && c.mode !== "multiply")
      .map((c) => c.mode),
    ["destination-out", "lighter"],
  );
  const rgb = (channels: number[]) => channels.map((v, k) => Math.round((v * factors[k]!) / 255));
  assert.deepEqual(rgb([40, 28, 22]), [18, 16, 17]);
  assert.deepEqual(rgb([240, 235, 225]), [105, 134, 171]);
});
test("without sun only a soft contact patch remains and the foot row supplies shade", () => {
  const f = fixture({ sun: undefined });
  f.frame();
  assert.equal(typeof f.fills[0], "object");
  const row = f.calls.find((c) => c.mode === "multiply" && c.args.length === 8)!;
  assert.deepEqual(row.args, [0, 10, width, 1, 0, 0, width, height]);
});
test("a weaker inverted reflection is clipped to the puddle", () => {
  const f = fixture();
  const reflected = f.frame().find((c) => c.alpha === 0.3 && c.mode === "lighter")!;
  assert.deepEqual(reflected.matrix, [1, 0, 0, -1, 0, 20]);
  const mask = f.calls.find((c) => c.mode === "destination-in" && c.target === reflected.image)!;
  assert.deepEqual(mask.matrix, reflected.matrix);
  assert.equal(mask.image.data[f.index(7, 14) + 3], 255);
  assert.equal(mask.image.data[f.index(8, 14) + 3], 0);
});
test("100 frames of six pieces and five figures reuse canvases without pixel APIs", () => {
  const f = fixture({ pieces: Array(6).fill(arch) });
  f.frame(5, 10, 5);
  const count = f.contexts.length;
  for (let i = 0; i < 100; i++) {
    const output = f.frame(i % width, 10, 5);
    assert.equal(output.filter((c) => c.image === f.images.arch).length, 6);
    assert.equal(output.filter((c) => c.mode === "lighter" && c.alpha === 1).length, 5);
  }
  assert.equal(f.contexts.length, count);
});

test("authored piece order survives inverted foot lines and depth", () => {
  const flat = [
    { ...arch, depth: undefined },
    { ...lamp, depth: undefined },
  ];
  const perspective = fixture({ pieces: [lamp, arch] });
  const side = fixture({ depth: undefined, vanish: undefined, pieces: flat });
  assert.equal(perspective.frame(0, 0, 0).at(-1)!.image, perspective.images.arch);
  assert.equal(side.frame(0, 0, 0).at(-1)!.image, side.images.lamp);
});
test("a crop without local factors shades fully outside the binary map", () => {
  const f = fixture({ pieces: [{ ...lamp, shadowColour: undefined }] }, 143);
  f.frame();
  const i = f.index(12, 12);
  const tint = f.light().image;
  assert.deepEqual(Array.from(tint.data.slice(i, i + 4)), [112, 145, 194, 255]);
});
test("the light side excludes the lamp from inverse projection", () => {
  const f = fixture({ pieces: [{ ...lamp, x: 5, groundY: 11 }] });
  f.frame(6, 10);
  const filtered = f.light().image;
  const cut = f.calls.find((c) => c.target === filtered && c.mode === "destination-out")!;
  assert.deepEqual(cut.args, [10, 12]);
  assert.equal(cut.image.data[3], 255);
  f.frame(8, 12);
  assert.notEqual(f.light().image, filtered);
});
test("casts retain art above and outside the scene", () => {
  const f = fixture();
  f.frame(-5, 15);
  const cast = f.calls.find((c) => c.matrix[2] === -1)!;
  const [left, top] = cast.args;
  assert.ok(left! < 0 && left! + cast.image.width > 0 && top! <= -30);
  assert.deepEqual(f.footOrigin(), [-left!, -top!]);
});

test("a jumping figure and a long pose fit in the same art used for the cast", () => {
  const f = fixture();
  for (const radius of [undefined, 3]) {
    const output = f.frame(6, 10, 1, radius);
    const cast = f.calls.find((c) => c.matrix[2] === -1)!;
    assert.ok(output.some((c) => c.image === cast.image));
    assert.ok(
      f.footOrigin()[1]! >= 30 && cast.image.width - f.footOrigin()[0]! >= (radius ? 59 : 22),
    );
  }
});
test("oblique shade starts at the centre of a deep lamp base", () => {
  const f = fixture({ pieces: [{ ...lamp, x: 5, groundY: 12 }], sun: { x: 0.57, y: 0.11 } });
  for (const x of [7, 10]) {
    f.frame(x, 11);
    const shade = f.light().image;
    assert.equal(shade.data[f.index(12, 12)], 77);
  }
});
test("a joined crop keeps the nearer post's shade when the farther post is excluded", () => {
  const f = fixture({
    sun: { x: 1, y: -0.5 },
    pieces: [
      { ...lamp, x: 8, y: 2, groundY: 12, shadowColour: undefined },
      { ...lamp, x: 6, y: 4, groundY: 14, shadow: { file: "shadow", x: 7, y: 14 } },
    ],
  });
  f.frame(8, 14);
  const shade = f.light().image;
  const cut = f.calls.find((c) => c.target === shade && c.mode === "destination-out")!;
  assert.deepEqual([...cut.args, cut.image.width], [10, 12, 1]);
  const tint = f.calls.find((c) => c.target === shade && c.mode === "copy")!.image;
  assert.equal(tint.data[f.index(12, 12)], 77);
});

const stall = { ...lamp, file: "arch", groundY: 10 };
test("oblique light crosses the full width of the stall", () => {
  for (const y of [0.5, -0.5]) {
    const f = fixture({ pieces: [stall], sun: { x: 0.4, y } });
    f.frame(y > 0 ? 5 : 19, 11);
    const filtered = f.calls.some(
      (c) => c.target === f.light().image && c.mode === "destination-out",
    );
    assert.equal(filtered, y < 0);
  }
});
test("a light-side cut includes painted shade outside the projected strip", () => {
  const f = fixture({
    pieces: [{ ...lamp, x: 5, groundY: 11, shadow: { file: "shadow", x: 10, y: 7 } }],
  });
  f.frame(4, 9);
  const cut = f.calls.find((c) => c.target === f.light().image && c.mode === "destination-out");
  assert.equal(cut?.image.data[3], 255);
});
test("a smaller piece inside the stall projection leaves its shade intact", () => {
  const post = {
    ...lamp,
    x: 10,
    y: 2,
    groundY: 12,
    shadowColour: undefined,
    shadow: { file: "empty", x: 10, y: 12 },
  };
  const f = fixture({ pieces: [stall, post] });
  f.frame(16, 14);
  const tint = f.light().image;
  assert.equal(tint.data[f.index(12, 12)], 77);
  f.frame(10, 11);
  assert.equal(f.light().image, tint);
});
