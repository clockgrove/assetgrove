import { drawText, textWidth } from "../image/digits.ts";
import { createRaster, encodePng } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
import { browserSource, paint } from "./runtime.ts";
import type { Layer, Parts, Rig } from "./runtime.ts";

const width = 320;
const height = 400;
const pad = 12;

interface Pose {
  name: string;
  distance?: number;
  talking?: boolean;
  holding?: boolean;
}

function bounds(image: Raster, { x, y, scale, angle }: Layer) {
  const c = Math.cos(angle) * scale,
    s = Math.sin(angle) * scale;
  return {
    left: x + Math.min(0, c * image.width) + Math.min(0, -s * image.height),
    right: x + Math.max(0, c * image.width) + Math.max(0, -s * image.height),
    top: y + Math.min(0, s * image.width) + Math.min(0, c * image.height),
    bottom: y + Math.max(0, s * image.width) + Math.max(0, c * image.height),
  };
}

// Match the player's even-odd clip at the sample centre in image space.
function inPolygon(points: { x: number; y: number }[], x: number, y: number) {
  let inside = false;
  let a = points[points.length - 1]!;
  for (const b of points) {
    if (a.y > y !== b.y > y && x < a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside;
    a = b;
  }
  return inside;
}

// Sample into the fixed preview cell so even a long custom limb cannot
// allocate a canvas the size of the puppet in world coordinates.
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
      if (
        layer.clip &&
        inPolygon(layer.clip.polygon, dx * c + dy * s, dy * c - dx * s) !== layer.clip.inside
      )
        continue;
      const from = (v * image.width + u) * 4,
        to = (row * out.width + col) * 4;
      const alpha = (image.data[from + 3] as number) / 255;
      for (let k = 0; k < 3; k++)
        out.data[to + k] = Math.round(
          (image.data[from + k] as number) * alpha * (far ? 0.7 : 1) +
            (out.data[to + k] as number) * (1 - alpha),
        );
    }
  }
}

export function review(rig: Rig, parts: Parts<Raster>, side: Raster, labels: string[]): Uint8Array {
  const poses: Pose[] = [{ name: "standing" }, { name: "talking", talking: true }];
  if (parts.held) poses.push({ name: "holding", holding: true });
  const phases = rig.quadruped ? [0, 0.25, 0.5, 0.75] : [0.05, 0.25, 0.55, 0.75];
  phases.forEach((phase, i) =>
    poses.push({ name: "stride " + (i + 1), distance: rig.stride * phase }),
  );
  const out = createRaster(
    Math.max(4 * width, ...labels.map((line) => textWidth(line, 2) + pad * 2)),
    2 * height + labels.length * 22 + pad,
  );
  for (let i = 0; i < out.data.length; i += 4) out.data.set([241, 242, 240, 255], i);
  const frames = poses.map((pose) => {
    const layers: { image: Raster; layer: Layer }[] = [];
    paint(
      (image, layer) =>
        layers.push({ image, layer: { ...layer, x: layer.x - (pose.distance ?? 0) } }),
      rig,
      parts,
      pose.distance,
      pose.talking,
      pose.holding,
    );
    return { name: pose.name, layers };
  });
  const boxes = frames.flatMap((frame) =>
    frame.layers.map(({ image, layer }) => bounds(image, layer)),
  );
  const left = Math.min(...boxes.map((b) => b.left)),
    right = Math.max(...boxes.map((b) => b.right));
  const top = Math.min(...boxes.map((b) => b.top)),
    bottom = Math.max(...boxes.map((b) => b.bottom));
  const scale = Math.min((width - pad * 2) / (right - left), (height - pad * 4) / (bottom - top));
  const sideScale = Math.min(
    (width - 2 * pad) / side.width,
    ((bottom - top) * scale) / side.height,
  );
  const baseline = height - pad;
  function title(name: string, x: number, y: number) {
    drawText(
      out,
      name,
      x + Math.round((width - textWidth(name, 3)) / 2),
      y + pad,
      3,
      [45, 53, 60, 255],
    );
  }
  title("approved", 0, 0);
  render(out, side, {
    part: "body",
    angle: 0,
    scale: sideScale,
    far: false,
    x: (width - side.width * sideScale) / 2,
    y: baseline - side.height * sideScale,
  });
  frames.forEach(({ name, layers }, i) => {
    const col = ((i + 1) % 4) * width,
      row = Math.floor((i + 1) / 4) * height;
    title(name, col, row);
    for (const { image, layer } of layers)
      render(out, image, {
        ...layer,
        x: col + width / 2 + (layer.x - (left + right) / 2) * scale,
        y: row + baseline + (layer.y - bottom) * scale,
        scale: layer.scale * scale,
      });
  });
  labels.forEach((line, i) => drawText(out, line, pad, height * 2 + i * 22, 2, [161, 38, 11, 255]));
  return encodePng(out);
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
  const scale = animationScale(rig, parts);
  const json = JSON.stringify({ rig, images }).replaceAll("<", "\\u003c");
  return `<!doctype html><meta charset="utf-8"><title>Puppet review</title>
<style>body{background:#f1f2f0;text-align:center;font:18px system-ui}canvas{width:min(100%,1100px)}</style>
<canvas width="1200" height="620"></canvas>
<p><button>Pause</button> <label><input type="checkbox" checked>Talk</label>
${parts.held ? '<label><input type="checkbox" id="hold" checked>Hold</label>' : ""}
${rig.quadruped ? '<label><input type="checkbox" id="run">Run</label>' : ""}</p>
<script type="module">
${browserSource()}
const {rig,images}=${json};
const parts={};
await Promise.all(Object.entries(images).map(async ([key,src])=>{
 const image=new Image(); image.src=src; await image.decode(); parts[key]=image;
}));
const ctx=document.querySelector("canvas").getContext("2d");
const talk=document.querySelector("input");
const hold=document.querySelector("#hold");
const run=document.querySelector("#run");
let paused=false,time=0,last=performance.now();
document.querySelector("button").onclick=e=>{paused=!paused;e.target.textContent=paused?"Play":"Pause"};
function tick(now){
 const running=run?.checked;
 if(!paused)time+=(now-last)/1000*(running?2:1);
 last=now;
 const distance=time*rig.stride;
 ctx.clearRect(0,0,1200,620);
 ctx.save();
 ctx.translate(600,310);ctx.scale(${scale},${scale});
 ctx.translate(-distance-rig.joints.hip.x,-rig.joints.hip.y);
 draw(ctx,rig,parts,distance,talk.checked&&time%1<.35,hold?.checked,running?"run":"walk");
 ctx.restore();
 requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
</script>`;
}

function animationScale(rig: Rig, parts: Parts<Raster>) {
  let radius = 1;
  for (let i = 0; i < 16; i++) {
    const distance = (rig.stride * i) / 16;
    paint(
      (image, layer) => {
        const b = bounds(image, layer);
        const { x, y } = rig.joints.hip;
        radius = Math.max(
          radius,
          y - b.top,
          b.bottom - y,
          (x + distance - b.left) / 2,
          (b.right - x - distance) / 2,
        );
      },
      rig,
      parts,
      distance,
      i % 2 === 0,
      true,
    );
  }
  return 280 / radius;
}
