import { checkPixelCount } from "../image/size.ts";
import { drawText, textWidth } from "../image/digits.ts";
import { createRaster, encodePng, opaqueBox } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import {
  boxBorder,
  components,
  hasTransparency,
  LABEL_FRACTION,
  wholeImageFigure,
} from "../sheet/slice.ts";
import { browserSource, pose } from "./runtime.ts";
import type { Parts, Rig } from "./runtime.ts";

const width = 320;
const height = 400;
const pad = 12;

interface Layer {
  x: number;
  y: number;
  angle: number;
  scale: number;
  far: boolean;
}

// Full-frame transparent margins rotate with each limb. Frame the visible
// paint so those empty corners do not shrink the review or the animation.
const extents = new WeakMap<Raster, NonNullable<ReturnType<typeof opaqueBox>>>();
function bounds(image: Raster, { x, y, scale, angle }: Layer) {
  const c = Math.cos(angle) * scale,
    s = Math.sin(angle) * scale;
  const box = extents.get(image) ?? opaqueBox(image) ?? { x: 0, y: 0, width: 0, height: 0 };
  extents.set(image, box);
  const left = x + c * box.x - s * box.y,
    top = y + s * box.x + c * box.y;
  return {
    left: left + Math.min(0, c * box.width) + Math.min(0, -s * box.height),
    right: left + Math.max(0, c * box.width) + Math.max(0, -s * box.height),
    top: top + Math.min(0, s * box.width) + Math.min(0, c * box.height),
    bottom: top + Math.max(0, s * box.width) + Math.max(0, c * box.height),
  };
}

function render(out: Raster, image: Raster, layer: Layer) {
  const { x, y, scale, angle, far } = layer;
  const c = Math.cos(angle) / scale,
    s = Math.sin(angle) / scale;
  const { left, top, right, bottom } = bounds(image, layer);
  for (let row = Math.max(0, Math.floor(top)); row < Math.min(out.height, bottom); row++) {
    for (let col = Math.max(0, Math.floor(left)); col < Math.min(out.width, right); col++) {
      const dx = col + 0.5 - x,
        dy = row + 0.5 - y;
      const u = Math.floor(dx * c + dy * s),
        v = Math.floor(dy * c - dx * s);
      if (u < 0 || u >= image.width || v < 0 || v >= image.height) continue;
      const from = (v * image.width + u) * 4,
        to = (row * out.width + col) * 4;
      const alpha = (image.data[from + 3] as number) / 255;
      for (let k = 0; k < 3; k++)
        out.data[to + k] = Math.round(
          (image.data[from + k] as number) * alpha * (far ? 0.8 : 1) +
            (out.data[to + k] as number) * (1 - alpha),
        );
    }
  }
}

function shortLabel(label: string) {
  const text = label.trim().replace(/\s+/g, " ");
  return text.length > 80 ? text.slice(0, 77).trimEnd() + "..." : text;
}

function frame(rig: Rig, parts: Parts<Raster>, cycle: string | null, phase: number) {
  const positions = pose(rig, parts, cycle, phase);
  const offset = positions[rig.parts.findIndex((p) => p.parent === null)]!.x;
  return positions.map(({ picture, x, y, angle, far, left, top, size }) => {
    const image = parts[picture]!;
    const radians = (angle * Math.PI) / 180,
      c = Math.cos(radians),
      s = Math.sin(radians);
    const layer = {
      x: x - offset + size * (left * c - top * s),
      y: y + size * (left * s + top * c),
      angle: radians,
      far,
      scale: size,
    };
    return { image, layer };
  });
}

/**
 * The approved figure as one solid shape, lifted off its ground: every piece but specks, and on a
 * transparent picture everything that shows, however faint. Nothing if the ground cannot be told
 * from the figure, as with a textured or shaded one that reaches along the picture's border.
 */
export function silhouette(side: Raster) {
  const { width, height, data } = side;
  const whole = { x: 0, y: 0, width, height };
  const clear = hasTransparency(side);
  let mask = new Uint8Array(width * height);
  if (clear) for (let p = 0; p < mask.length; p++) mask[p] = data[4 * p + 3]! >= 32 ? 1 : 0;
  else {
    mask = new Uint8Array(wholeImageFigure(side).mask);
    const border = boxBorder(side, whole);
    if (border.filter((p) => mask[p]).length > border.length / 4) return;
    // On a flat ground a stricter reading finds the same figure. Shade and grain fall away.
    const area = (m: Uint8Array) => m.reduce((n, v) => n + (v ? 1 : 0), 0);
    const found = area(mask);
    if (found - area(wholeImageFigure(side, 60).mask) > found / 20) return;
  }
  const pieces = components(mask, whole, width);
  const most = pieces.reduce((n, piece) => Math.max(n, piece.pixels.length), 0);
  // A cut-out has no labels or dirt around it, so there only specks are dropped.
  const least = most * (clear ? LABEL_FRACTION / 8 : LABEL_FRACTION);
  const shape = createRaster(width, height);
  for (const { pixels } of pieces)
    if (pixels.length >= least) for (const p of pixels) shape.data.fill(255, 4 * p, 4 * p + 4);
  const box = opaqueBox(shape);
  return box && { shape, box };
}

function alignment(standing: ReturnType<typeof frame>, box: { width: number; height: number }) {
  const boxes = standing.map(({ image, layer }) => bounds(image, layer));
  const left = Math.min(...boxes.map((b) => b.left)),
    bottom = Math.max(...boxes.map((b) => b.bottom));
  const size = {
    width: Math.max(...boxes.map((b) => b.right)) - left,
    height: bottom - Math.min(...boxes.map((b) => b.top)),
  };
  // One scale for both: the diagonal is steadier than a width a tail or an arm can change.
  const same = Math.hypot(size.width, size.height) / Math.hypot(box.width, box.height);
  return { boxes, left, bottom, size, same };
}

function closeUp(width: number, height: number) {
  const scale = 360 / Math.min(width, height);
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Empty part");
  const size = { width: Math.ceil(width * scale), height: Math.ceil(height * scale) };
  checkPixelCount(size);
  const out = createRaster(size.width, size.height);
  out.data.fill(128);
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return { out, scale };
}

export function isolated(image: Raster) {
  const { out, scale } = closeUp(image.width, image.height);
  render(out, image, { x: 0, y: 0, angle: 0, scale, far: false });
  return out;
}

/** Render both views through one window in rest coordinates, including neighbouring layers. */
export function partWindows(rig: Rig, parts: Parts<Raster>, side: Raster) {
  const standing = frame(rig, parts, null, 0);
  const box = silhouette(side)?.box ?? { x: 0, y: 0, width: side.width, height: side.height };
  const { boxes, left, bottom, size, same } = alignment(standing, box);
  const approved = {
    x: left + size.width / 2 - (box.x + box.width / 2) * same,
    y: bottom - (box.y + box.height) * same,
    scale: same,
    angle: 0,
    far: false,
  };
  return (index: number) => {
    const b = boxes[index]!;
    const w = b.right - b.left,
      h = b.bottom - b.top;
    function crop(layers: typeof standing) {
      const { out, scale } = closeUp(1.5 * w, 1.5 * h);
      for (const { image, layer } of layers)
        render(out, image, {
          ...layer,
          x: (layer.x - b.left + w / 4) * scale,
          y: (layer.y - b.top + h / 4) * scale,
          scale: layer.scale * scale,
        });
      return out;
    }
    return [crop([{ image: side, layer: approved }]), crop(standing)];
  };
}

/** The approved figure's outline over the standing puppet, both at one scale, feet on one line. */
function overlay(out: Raster, side: Raster, standing: ReturnType<typeof frame>) {
  const room = { x: 2 * width, width: 2 * width };
  const figure = silhouette(side);
  if (!figure) return;
  const { shape, box } = figure;
  drawText(out, "approved outline", room.x + pad, pad, 2, [220, 20, 20, 255]);
  const fit = (s: { width: number; height: number }) =>
    Math.min((room.width - 4 * pad) / s.width, (height - 5 * pad) / s.height);
  const { left, bottom, size, same } = alignment(standing, box);
  const scale = Math.min(fit(size), fit(box) / same);
  const middle = room.x + room.width / 2;
  const baseline = height - 2 * pad;
  for (const { image, layer } of standing)
    render(out, image, {
      ...layer,
      x: middle + (layer.x - left - size.width / 2) * scale,
      y: baseline + (layer.y - bottom) * scale,
      scale: layer.scale * scale,
    });
  const mask = createRaster(out.width, height);
  render(mask, shape, {
    angle: 0,
    scale: scale * same,
    far: false,
    x: middle - (box.x + box.width / 2) * scale * same,
    y: baseline - (box.y + box.height) * scale * same,
  });
  // Only the outer edge: a pale marking taken for ground inside the figure draws no line.
  const outside = new Uint8Array(out.width * height);
  const stack = [0];
  outside[0] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % out.width;
    for (const q of [
      x ? p - 1 : -1,
      x < out.width - 1 ? p + 1 : -1,
      p - out.width,
      p + out.width,
    ]) {
      if (q < 0 || q >= outside.length || outside[q] || mask.data[4 * q]! >= 128) continue;
      outside[q] = 1;
      stack.push(q);
    }
  }
  for (let y = 1; y < height - 1; y++)
    for (let x = room.x + 1; x < out.width - 1; x++) {
      const p = y * out.width + x;
      if (!outside[p] && [p - 1, p + 1, p - out.width, p + out.width].some((q) => outside[q]))
        for (const [dx, dy] of [
          [0, 0],
          [1, 0],
          [0, 1],
        ] as const)
          out.data.set([220, 20, 20, 255], 4 * ((y + dy) * out.width + x + dx));
    }
}

export function review(rig: Rig, parts: Parts<Raster>, side: Raster, labels: string[]) {
  const cycles = Object.keys(rig.cycles);
  const frames = [
    { name: "standing", layers: frame(rig, parts, null, 0) },
    ...cycles.flatMap((name) =>
      [0, 1, 2, 3].map((i) => ({
        name: name + " " + (i + 1),
        layers: frame(rig, parts, name, i / 4),
      })),
    ),
  ];
  const lines = [...(cycles.includes("walk") ? [] : ["No walk"]), ...labels]
    .slice(0, 3)
    .map(shortLabel);
  const footer = height * (cycles.length + 1);
  const out = createRaster(4 * width, footer + lines.length * 22 + pad);
  for (let i = 0; i < out.data.length; i += 4) out.data.set([241, 242, 240, 255], i);
  const boxes = frames.flatMap((frame) =>
    frame.layers.map(({ image, layer }) => bounds(image, layer)),
  );
  const left = Math.min(...boxes.map((b) => b.left)),
    right = Math.max(...boxes.map((b) => b.right));
  const top = Math.min(...boxes.map((b) => b.top)),
    bottom = Math.max(...boxes.map((b) => b.bottom));
  const scale = Math.min((width - pad * 2) / (right - left), (height - pad * 4) / (bottom - top));
  const baseline = height - pad;
  function title(name: string, x: number, y: number) {
    const size = Math.max(1, Math.min(3, Math.floor((width - pad) / textWidth(name, 1))));
    drawText(
      out,
      name,
      x + Math.round((width - textWidth(name, size)) / 2),
      y + pad,
      size,
      [45, 53, 60, 255],
    );
  }
  title("approved", 0, 0);
  const box = opaqueBox(side) ?? { x: 0, y: 0, width: side.width, height: side.height };
  const fit = Math.min((width - 2 * pad) / box.width, (height - 4 * pad) / box.height);
  render(out, side, {
    angle: 0,
    scale: fit,
    far: false,
    x: width / 2 - (box.x + box.width / 2) * fit,
    y: baseline - (box.y + box.height) * fit,
  });
  overlay(out, side, frames[0]!.layers);
  frames.forEach(({ name, layers }, i) => {
    const col = i === 0 ? width : ((i - 1) % 4) * width,
      row = Math.ceil(i / 4) * height;
    title(name, col, row);
    for (const { image, layer } of layers)
      render(out, image, {
        ...layer,
        x: col + width / 2 + (layer.x - (left + right) / 2) * scale,
        y: row + baseline + (layer.y - bottom) * scale,
        scale: layer.scale * scale,
      });
  });
  lines.forEach((line, i) => drawText(out, line, pad, footer + i * 22, 2, [161, 38, 11, 255]));
  return Buffer.from(encodePng(out));
}

// Inline just the rig and PNGs so the reviewer can open a local file without
// a server. The page has no project text, model responses or network requests.
export function animation(rig: Rig, parts: Parts<Raster>) {
  const images = Object.fromEntries(
    Object.entries(parts).map(([name, image]) => [
      name,
      "data:image/png;base64," + Buffer.from(encodePng(image)).toString("base64"),
    ]),
  );
  const json = JSON.stringify({ rig, images }).replaceAll("<", "\\u003c");
  return `<!doctype html><meta charset="utf-8"><title>Puppet review</title>
<style>body{background:#f1f2f0;text-align:center;font:18px system-ui}canvas{width:min(100%,1100px)}label{margin:0 1em}</style>
<canvas width="1200" height="620"></canvas>
<p><button>Pause</button><label>Cycle <select><option value="">Standing</option></select></label>${Object.hasOwn(rig.cycles, "walk") ? "" : "No walk"}</p>
<script type="module">
${browserSource()}
const {rig,images}=JSON.parse(${JSON.stringify(json)});
const parts={};
await Promise.all(Object.entries(images).map(async ([key,src])=>{
 const image=new Image(); image.src=src; await image.decode(); parts[key]=image;
}));
const ctx=document.querySelector("canvas").getContext("2d");
const player=createPlayer(rig,parts);
const cycles=document.querySelector("select");
for(const name of Object.keys(rig.cycles))cycles.add(new Option(name,name));
cycles.onchange=()=>player.play(cycles.value||null,.25);
cycles.value=Object.hasOwn(rig.cycles,"walk")?"walk":"";
player.play(cycles.value||null);
const choices={};
for(const part of rig.parts){
 if(part.pictures.length<2)continue;
 const label=document.createElement("label"), select=document.createElement("select");
 for(const id of part.pictures)select.add(new Option(id,id));
 select.onchange=()=>{choices[part.name]=select.value};
 label.append(part.name+" ",select);
 document.body.append(label);
}
let paused=false,last=performance.now(),scale=Infinity;
document.querySelector("button").onclick=e=>{paused=!paused;e.target.textContent=paused?"Play":"Pause"};
const root=rig.parts.findIndex(p=>p.parent===null);
function tick(now){
 if(!paused)player.advance((now-last)/1000);
 last=now;
 const layers=player.pose(choices), offset=layers[root].x;
 for(const {picture,x,y,angle,left,top,size} of layers){
   const {width,height}=parts[picture];
   const s=Math.sin(angle*Math.PI/180), c=Math.cos(angle*Math.PI/180);
   for(const dx of [left*size,(left+width)*size])for(const dy of [top*size,(top+height)*size])
     scale=Math.min(scale,580/Math.abs(x-offset+c*dx-s*dy),290/Math.abs(y+rig.height/2+s*dx+c*dy));
 }
 ctx.clearRect(0,0,1200,620);
 ctx.save();
 ctx.translate(600,310);ctx.scale(scale,scale);
 ctx.translate(-offset,rig.height/2);
 player.draw(ctx,choices);
 ctx.restore();
 requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
</script>`;
}
