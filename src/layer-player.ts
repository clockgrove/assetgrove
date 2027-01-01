import type { stageLayers } from "./layer-output.ts";

type Scene = Awaited<ReturnType<typeof stageLayers>>["scene"];
type Picture = { width: number; height: number };
type Canvas = Picture & { getContext(type: "2d"): Context };
type Pixels = { data: Uint8ClampedArray };
type Context = {
  canvas: Canvas;
  drawImage(image: Picture, ...args: number[]): void;
  getImageData(x: number, y: number, w: number, h: number): Pixels;
  putImageData(data: Pixels, x: number, y: number): void;
  save(): void;
  restore(): void;
  transform(...matrix: number[]): void;
  translate(x: number, y: number): void;
  clearRect(...rect: number[]): void;
  fillRect(...rect: number[]): void;
  fillStyle: string | Gradient;
  globalCompositeOperation: string;
  globalAlpha: number;
  createRadialGradient(...args: number[]): Gradient;
};
type Gradient = { addColorStop(at: number, colour: string): void };
type Figure = { x: number; y: number; height: number; draw(ctx: Context, h: number): void };
declare const document: { createElement(tag: "canvas"): Canvas; baseURI: string };
declare const Image: new () => Picture & { src: string; decode(): Promise<void> };

// Self-contained like the picked puppet module. Only loading needs pixel access.
function player() {
  async function loadScene(path: string) {
    const url = new URL(path, document.baseURI);
    const response = await fetch(url);
    if (!response.ok) throw new Error("Cannot load " + url);
    const scene = (await response.json()) as Scene;
    const images: Record<string, Picture> = {};
    const files = [
      scene.background,
      scene.depth,
      scene.ground,
      scene.mirror,
      scene.shade,
      ...scene.pieces.flatMap((p) => [p.file, p.shadow?.file]),
    ];
    await Promise.all(
      files.map(async (file) => {
        if (!file) return;
        const image = new Image();
        image.src = new URL(file, url).href;
        await image.decode();
        images[file] = image;
      }),
    );
    return createScene(scene, images);
  }

  function createScene(scene: Scene, images: Record<string, Picture>) {
    const { width: w, height: h, sun, pieces, shadowColour } = scene;
    function buffer(width = w, height = h) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas.getContext("2d");
    }
    function pixels(file: string) {
      const image = images[file]!;
      scratch.clearRect(0, 0, w, h);
      scratch.drawImage(image, 0, 0);
      return scratch.getImageData(0, 0, image.width, image.height);
    }
    const scratch = buffer(),
      cast = buffer(),
      shade = buffer(),
      mirror = buffer();
    const depth = scene.depth ? pixels(scene.depth).data : undefined;
    const groundMap = scene.ground ? mask(scene.ground) : undefined;
    const floor = groundMap?.data;
    const rows = new Float64Array(h).fill(NaN);
    if (depth) {
      // A hidden foot samples the occluder. Fill gaps from the exposed floor.
      let last = -1;
      for (let y = 0; y < h; y++) {
        let total = 0,
          count = 0;
        for (let i = 4 * y * w; i < 4 * (y + 1) * w; i += 4) {
          if (floor && !floor[i]) continue;
          total += depth[i]!;
          count++;
        }
        if (!count) continue;
        const level = total / count;
        rows[y] = level;
        for (let j = last + 1; j < y; j++)
          rows[j] =
            last < 0 ? level : rows[last]! + ((level - rows[last]!) * (j - last)) / (y - last);
        last = y;
      }
      if (last >= 0) rows.fill(rows[last]!, last + 1);
    }
    const column = (x: number) => Math.max(0, Math.min(w - 1, Math.floor(x)));
    const row = (y: number) => Math.max(0, Math.min(h - 1, Math.floor(y)));
    function order(x: number, y: number) {
      if (!depth) return y;
      const i = 4 * (w * row(y) + column(x));
      const level = rows[row(y)]!;
      return (floor && !floor[i] && Number.isFinite(level) ? level : depth[i]!) / 255;
    }
    function size(y: number, height: number) {
      return scene.vanish === undefined
        ? height
        : Math.max(0, (height * scene.person! * (y - scene.vanish)) / (scene.foot! - scene.vanish));
    }
    function mask(file: string) {
      const map = pixels(file);
      for (let i = 0; i < map.data.length; i += 4) map.data[i + 3] = map.data[i]!;
      return map;
    }
    const puddles = mask(scene.mirror);
    const reflects = puddles.data.some((v, i) => i % 4 === 3 && v > 0);
    if (reflects) mirror.putImageData(puddles, 0, 0);
    const ground = floor ? buffer() : undefined;
    if (ground && groundMap) ground.putImageData(groundMap, 0, 0);
    const tint = mask(scene.shade);
    const rgb = shadowColour.map((f) => Math.round(f * 255));
    for (let i = 0; i < tint.data.length; i += 4) tint.data.set(rgb, i);
    // shadowOf stores maximum channel loss. Recover the fraction of full
    // shade, leaving the binary map only where no crop supplies a sample.
    const owner = new Uint8Array(w * h);
    const casters = pieces.flatMap((piece, index) => {
      const { shadow, shadowColour: factors = shadowColour } = piece;
      if (!shadow) return [];
      const { file, x, y } = shadow;
      const crop = pixels(file);
      const { width, height } = images[file]!;
      const loss = 1 - Math.min(...factors);
      const colour = factors.map((f) => Math.round(f * 255));
      const pixel = (j: number) => (y + Math.floor(j / width)) * w + x + (j % width);
      for (let j = 0; j < width * height; j++) {
        const p = pixel(j);
        const alpha = crop.data[4 * j + 3]!;
        if (!alpha || loss <= 0) continue;
        const coverage = alpha >= Math.round(255 * loss) ? 255 : Math.round(alpha / loss);
        if (owner[p] && coverage <= tint.data[4 * p + 3]!) continue;
        owner[p] = index + 1;
        tint.data[4 * p + 3] = coverage;
        tint.data.set(colour, 4 * p);
      }
      return [{ piece, index, crop, pixel, width, height, x, y }];
    });
    // Keep a disjoint cutout for each caster so a receiver nearer the light
    // can omit that caster without erasing a neighbour's shade.
    const cuts = casters.map(({ piece, index, crop, pixel, width, height, x, y }) => {
      for (let j = 0; j < width * height; j++)
        crop.data[4 * j + 3] = owner[pixel(j)] === index + 1 ? 255 : 0;
      const cut = buffer(width, height);
      cut.putImageData(crop, 0, 0);
      return { piece, x, y, image: cut.canvas };
    });
    const filtered = buffer();
    function receiverShade(x: number, y: number) {
      if (!sun) return shade.canvas;
      let copied = false;
      for (const cut of cuts) {
        const { piece } = cut;
        const along =
          Math.abs(sun.y) >= 0.025
            ? (y - piece.groundY) * sun.y
            : (x - piece.x - images[piece.file]!.width / 2) * sun.x;
        if (along >= 0) continue;
        if (!copied) blend(filtered, "copy", shade.canvas, 0, 0);
        copied = true;
        blend(filtered, "destination-out", cut.image, cut.x, cut.y);
      }
      return copied ? filtered.canvas : shade.canvas;
    }
    shade.putImageData(tint, 0, 0);

    function blend(ctx: Context, mode: string, image: Picture, ...args: number[]) {
      ctx.save();
      ctx.globalCompositeOperation = mode;
      ctx.drawImage(image, ...args);
      ctx.restore();
    }
    // Leave space above the head and below the foot line for moving limbs.
    const foot = (image: Picture) => Math.round(image.height * 0.9);
    function project(image: Canvas, x: number, y: number, height: number) {
      cast.save();
      cast.translate(x, y);
      if (sun) {
        // Give even a horizontal cast a footprint, instead of a singular matrix.
        const slope = Math.abs(sun.y) < 0.025 ? 0.025 : sun.y;
        const step = height / (80 * Math.hypot(sun.x, slope));
        for (let k = -2; k <= 2; k++) {
          cast.save();
          cast.transform(1, 0, -sun.x, -slope, -k * step * slope, k * step * sun.x);
          cast.drawImage(image, -image.width / 2, -foot(image));
          cast.restore();
        }
      } else {
        cast.transform(0.24 * height, 0, 0, 0.06 * height, 0, 0);
        const patch = cast.createRadialGradient(0, 0, 0, 0, 0, 1);
        patch.addColorStop(0, "rgba(0,0,0,0.42)");
        patch.addColorStop(1, "rgba(0,0,0,0)");
        cast.fillStyle = patch;
        cast.fillRect(-1, -1, 2, 2);
      }
      cast.restore();
    }
    const props = pieces.map((p) => ({
      image: images[p.file]!,
      x: p.x,
      y: p.y,
      depth: p.depth ?? p.groundY,
    }));
    const slots: Context[] = [];
    function draw(ctx: Context, figures: Figure[]) {
      cast.clearRect(0, 0, w, h);
      slots.length = figures.length;
      const actors = figures
        .map(({ x, y, height, draw }, i) => {
          const scale = size(y, height);
          // Anchor at the foot, independent of the viewport. Grow a slot only
          // when its silhouette no longer fits, including a margin for motion.
          const radius = Math.max(1, Math.ceil(scale));
          const art = (slots[i] ??= buffer(2 * radius, Math.ceil(radius * 1.25)));
          if (art.canvas.width < 2 * radius) {
            art.canvas.width = 2 * Math.ceil(radius * 1.25);
            art.canvas.height = Math.ceil(art.canvas.width * 0.625);
          }
          const image = art.canvas;
          art.clearRect(0, 0, image.width, image.height);
          art.save();
          art.translate(image.width / 2, foot(image));
          if (scale > 0) draw(art, scale);
          art.restore();
          if (scale > 0) project(image, x, y, scale);
          return { image, x, y, depth: order(x, y) };
        })
        .sort((a, b) => a.depth - b.depth);
      ctx.drawImage(images[scene.background]!, 0, 0);
      if (ground) blend(cast, "destination-in", ground.canvas, 0, 0);
      // All casts share one coverage. Static shade takes priority at overlaps.
      cast.save();
      cast.globalCompositeOperation = "source-in";
      cast.fillStyle = sun ? "rgb(" + rgb.join(",") + ")" : "black";
      cast.fillRect(0, 0, w, h);
      cast.restore();
      blend(cast, "destination-out", shade.canvas, 0, 0);
      blend(cast, "lighter", shade.canvas, 0, 0);
      blend(ctx, "multiply", cast.canvas, 0, 0);

      function paint({ image, x, y }: (typeof actors)[number], reflection: boolean) {
        const left = x - image.width / 2,
          top = y - foot(image);
        const light = receiverShade(x, y);
        // Multiply premultiplied RGB on black. Remove exactly the original
        // coverage then add that RGB, so translucent edges never pick up tint.
        scratch.fillStyle = "black";
        scratch.fillRect(0, 0, w, h);
        scratch.drawImage(image, left, top);
        scratch.save();
        scratch.globalCompositeOperation = "multiply";
        if (sun && Math.abs(sun.y) >= 0.025) {
          scratch.transform(1, 0, -sun.x / sun.y, -1 / sun.y, (sun.x * y) / sun.y, y + y / sun.y);
          scratch.drawImage(light, 0, 0);
        } else {
          scratch.drawImage(light, 0, row(y), w, 1, 0, 0, w, h);
        }
        scratch.restore();
        ctx.save();
        let outline = image;
        if (reflection) {
          cast.clearRect(0, 0, w, h);
          cast.drawImage(image, left, top);
          for (const layer of [cast, scratch]) {
            layer.save();
            layer.transform(1, 0, 0, -1, 0, 2 * y);
            blend(layer, "destination-in", mirror.canvas, 0, 0);
            layer.restore();
          }
          outline = cast.canvas;
          ctx.transform(1, 0, 0, -1, 0, 2 * y);
          ctx.globalAlpha = 0.3;
        }
        blend(ctx, "destination-out", outline, reflection ? 0 : left, reflection ? 0 : top);
        blend(ctx, "lighter", scratch.canvas, 0, 0);
        ctx.restore();
      }
      if (reflects) for (const actor of actors) paint(actor, true);
      // A hanging piece can have a smaller key than its support. Only
      // figures move through the authored back-to-front stack.
      let next = 0;
      for (const prop of props) {
        while (next < actors.length && actors[next]!.depth < prop.depth)
          paint(actors[next++]!, false);
        ctx.drawImage(prop.image, prop.x, prop.y);
      }
      while (next < actors.length) paint(actors[next++]!, false);
    }
    return { width: w, height: h, perspective: scene.vanish !== undefined, draw, size, order };
  }
  return { loadScene, createScene };
}

export function layerPlayerSource() {
  return `export const {loadScene,createScene} = (${player.toString()})();\n`;
}
