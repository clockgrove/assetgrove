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
    function buffer() {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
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
    // The PNGs encode painted colour and opacity, not multipliers. Use their
    // alpha to assign shade pixels to the strongest owner, including soft edges.
    const owner = new Uint8Array(w * h);
    for (const { shadow, shadowColour: local } of pieces) {
      if (!shadow) continue;
      const { file, x, y } = shadow;
      const crop = pixels(file).data;
      const width = images[file]!.width;
      const colour = local ? local.map((f) => Math.round(f * 255)) : rgb;
      for (let i = 0; i < crop.length; i += 4) {
        const p = (y + Math.floor(i / 4 / width)) * w + x + ((i / 4) % width);
        const alpha = crop[i + 3]!;
        if (alpha <= owner[p]!) continue;
        owner[p] = alpha;
        tint.data[4 * p + 3] = Math.max(alpha, tint.data[4 * p + 3]!);
        tint.data.set(colour, 4 * p);
      }
    }
    shade.putImageData(tint, 0, 0);

    function blend(ctx: Context, mode: string, image: Picture, ...args: number[]) {
      ctx.save();
      ctx.globalCompositeOperation = mode;
      ctx.drawImage(image, ...args);
      ctx.restore();
    }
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
          cast.drawImage(image, -x, -y);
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
      const actors = figures.map(({ x, y, height, draw }, i) => {
        const art = (slots[i] ??= buffer());
        const scale = size(y, height);
        art.clearRect(0, 0, w, h);
        art.save();
        art.translate(x, y);
        if (scale > 0) draw(art, scale);
        art.restore();
        if (scale > 0) project(art.canvas, x, y, scale);
        return { image: art.canvas, y, depth: order(x, y) };
      });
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

      function paint(image: Picture, y: number, reflection: boolean) {
        // Multiply premultiplied RGB on black. Remove exactly the original
        // coverage then add that RGB, so translucent edges never pick up tint.
        scratch.fillStyle = "black";
        scratch.fillRect(0, 0, w, h);
        scratch.drawImage(image, 0, 0);
        scratch.save();
        scratch.globalCompositeOperation = "multiply";
        if (sun && Math.abs(sun.y) >= 0.025) {
          scratch.transform(1, 0, -sun.x / sun.y, -1 / sun.y, (sun.x * y) / sun.y, y + y / sun.y);
          scratch.drawImage(shade.canvas, 0, 0);
        } else {
          scratch.drawImage(shade.canvas, 0, row(y), w, 1, 0, 0, w, h);
        }
        scratch.restore();
        ctx.save();
        let outline = image;
        if (reflection) {
          cast.clearRect(0, 0, w, h);
          cast.drawImage(image, 0, 0);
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
        blend(ctx, "destination-out", outline, 0, 0);
        blend(ctx, "lighter", scratch.canvas, 0, 0);
        ctx.restore();
      }
      const layers = [...props, ...actors].sort((a, b) => a.depth - b.depth);
      if (reflects)
        for (const layer of layers) {
          if (!("x" in layer)) paint(layer.image, layer.y, true);
        }
      for (const layer of layers) {
        if ("x" in layer) ctx.drawImage(layer.image, layer.x, layer.y);
        else paint(layer.image, layer.y, false);
      }
    }
    return { width: w, height: h, perspective: scene.vanish !== undefined, draw, size, order };
  }
  return { loadScene, createScene };
}

export function layerPlayerSource() {
  return `export const {loadScene,createScene} = (${player.toString()})();\n`;
}
