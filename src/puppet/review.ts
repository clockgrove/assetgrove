import { drawText, textWidth } from "../image/digits.ts";
import { createRaster, encodePng, opaqueBox } from "../image/raster.ts";
import type { Raster } from "../image/raster.ts";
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

function frame(rig: Rig, parts: Parts<Raster>, cycle: string | null, phase: number) {
  const positions = pose(rig, parts, cycle, phase);
  const offset = positions[rig.parts.findIndex((p) => p.parent === null)]!.x;
  return positions.map(({ picture, x, y, angle, far }, i) => {
    const [u, v] = rig.parts[i]!.pin;
    const image = parts[picture]!;
    const radians = (angle * Math.PI) / 180,
      c = Math.cos(radians),
      s = Math.sin(radians);
    const layer = {
      x: x - offset - u * image.width * c + v * image.height * s,
      y: y - u * image.width * s - v * image.height * c,
      angle: radians,
      far,
      scale: 1,
    };
    return { image, layer };
  });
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
  const lines = [...(cycles.includes("walk") ? [] : ["No walk"]), ...labels].flatMap(wrapLabel);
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
  frames.forEach(({ name, layers }, i) => {
    const col = i === 0 ? width : ((i - 1) % 4) * width,
      row = Math.ceil(i / 4) * height;
    title(name, col, row);
    for (const { image, layer } of layers)
      render(out, image, {
        ...layer,
        x: col + width / 2 + (layer.x - (left + right) / 2) * scale,
        y: row + baseline + (layer.y - bottom) * scale,
        scale,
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
 for(const [i,{picture,x,y,angle}] of layers.entries()){
   const {width,height}=parts[picture], [u,v]=rig.parts[i].pin;
   const s=Math.sin(angle*Math.PI/180), c=Math.cos(angle*Math.PI/180);
   for(const dx of [-u*width,(1-u)*width])for(const dy of [-v*height,(1-v)*height])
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
