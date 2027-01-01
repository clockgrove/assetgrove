import { drawText, textWidth } from "../image/digits.ts";
import { createRaster, encodePng, opaqueBox } from "../image/raster.ts";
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
  const bands = layer.clip;
  for (let row = Math.max(0, Math.floor(top)); row < Math.min(out.height, bottom); row++) {
    if (layer.clipY !== undefined && row + 0.5 < layer.clipY) continue;
    let band = 0;
    for (let col = Math.max(0, Math.floor(left)); col < Math.min(out.width, right); col++) {
      if (bands) {
        while (band < bands.length && bands[band]!.x + bands[band]!.width <= col + 0.5) band++;
        const b = bands[band];
        if (!b || col + 0.5 < b.x || row + 0.5 < b.y || row + 0.5 >= b.y + b.height) continue;
      }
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
          (image.data[from + k] as number) * alpha * (far ? 0.7 : 1) +
            (out.data[to + k] as number) * (1 - alpha),
        );
    }
  }
}

function wrapLabel(label: string) {
  const lines: string[] = [];
  let line = "";
  for (const char of label) {
    if (textWidth(line + char, 2) > 4 * width - 2 * pad) {
      const space = line.lastIndexOf(" ");
      const end = space > 0 && char !== " " ? space : line.length;
      lines.push(line.slice(0, end));
      line = line.slice(end).trimStart();
    }
    if (line || char !== " ") line += char;
  }
  lines.push(line);
  return lines;
}

export function review(rig: Rig, parts: Parts<Raster>, side: Raster, labels: string[]): Uint8Array {
  const poses: Pose[] = [{ name: "standing" }, { name: "talking", talking: true }];
  if (parts.held) poses.push({ name: "holding", holding: true });
  const phases = rig.quadruped ? [0, 0.25, 0.5, 0.75] : [0.05, 0.25, 0.55, 0.75];
  phases.forEach((phase, i) =>
    poses.push({ name: "stride " + (i + 1), distance: rig.stride * phase }),
  );
  const lines = labels.flatMap(wrapLabel);
  const out = createRaster(4 * width, 2 * height + lines.length * 22 + pad);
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
    return { name: pose.name, layers, pose };
  });
  const boxes = frames.flatMap((frame) =>
    frame.layers.map(({ image, layer }) => bounds(image, layer)),
  );
  boxes.push(bounds(side, { part: "body", x: 0, y: 0, angle: 0, scale: 1, far: false }));
  const left = Math.min(...boxes.map((b) => b.left)),
    right = Math.max(...boxes.map((b) => b.right));
  const top = Math.min(...boxes.map((b) => b.top)),
    bottom = Math.max(...boxes.map((b) => b.bottom));
  const scale = Math.min((width - pad * 2) / (right - left), (height - pad * 4) / (bottom - top));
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
    scale,
    far: false,
    x: width / 2 - ((left + right) * scale) / 2,
    y: baseline - bottom * scale,
  });
  frames.forEach(({ name, layers, pose }, i) => {
    const col = ((i + 1) % 4) * width,
      row = Math.floor((i + 1) / 4) * height;
    title(name, col, row);
    for (const { image, layer } of layers)
      render(out, image, {
        ...layer,
        x: col + width / 2 + (layer.x - (left + right) / 2) * scale,
        y: row + baseline + (layer.y - bottom) * scale,
        ...(layer.clipY === undefined
          ? {}
          : { clipY: row + baseline + (layer.clipY - bottom) * scale }),
        clip: layer.clip?.map((b) => ({
          x: col + width / 2 + (b.x - (pose.distance ?? 0) - (left + right) / 2) * scale,
          y: row + baseline + (b.y - bottom) * scale,
          width: b.width * scale,
          height: b.height * scale,
        })),
        scale: layer.scale * scale,
      });
  });
  lines.forEach((line, i) => drawText(out, line, pad, height * 2 + i * 22, 2, [161, 38, 11, 255]));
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
 const distance=time*(running?rig.runStride:rig.stride);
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
