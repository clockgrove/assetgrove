import type { Rig, Parts, pose, render, stride } from "./puppet/runtime.ts";

export function walkingFigure(
  player: { pose: typeof pose; stride: typeof stride; render: typeof render },
  rig: Rig,
  parts: Parts<{ width: number; height: number }>,
) {
  const cycle = Object.hasOwn(rig.cycles, "walk") ? "walk" : null;
  const distancePerCycle = player.stride(rig, parts, cycle);
  const standing = player.pose(rig, parts, null, 0);
  let size = rig.height;
  for (const { picture, y, angle, size: factor, left, top } of standing) {
    const image = parts[picture]!;
    const a = (angle * Math.PI) / 180;
    for (const u of [0, 1])
      for (const v of [0, 1])
        size = Math.max(
          size,
          -y -
            (left + u * image.width) * factor * Math.sin(a) -
            (top + v * image.height) * factor * Math.cos(a),
        );
  }
  return (travel: number) => {
    const distance = travel * size;
    const phase = distancePerCycle ? distance / distancePerCycle : travel;
    const offset = distancePerCycle ? distance : 0;
    const layers = player.pose(rig, parts, cycle, phase);
    let radius = 1;
    for (const { x, y, picture, size: factor } of layers) {
      const image = parts[picture]!;
      radius = Math.max(
        radius,
        (Math.max(Math.abs(x - offset), Math.abs(y)) +
          factor * Math.hypot(image.width, image.height)) /
          size,
      );
    }
    return {
      radius,
      draw(
        c: Parameters<typeof render>[0] & {
          scale(x: number, y: number): void;
          translate(x: number, y: number): void;
        },
        height: number,
        facing: number,
      ) {
        c.scale((facing * height) / size, height / size);
        c.translate(-offset, 0);
        player.render(c, rig, parts, layers);
      },
    };
  };
}

export function walkPage(module: string, manifest: string) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Walk through the scene</title>
<style>
body { margin:0; background:#182028; color:#fff; font:1rem system-ui; text-align:center }
canvas { max-width:100%; max-height:84vh; cursor:crosshair }
p { margin:.6rem }
</style>
<canvas></canvas>
<p>Click to walk somewhere. <a style="color:#ace" href="?">Plain figure</a></p>
<p role="alert"></p>
<script type="module">
import { loadScene } from "${module}"
async function start() {
  const scene = await loadScene("${manifest}")
  const canvas = document.querySelector("canvas")
  const w = canvas.width = scene.width
  const h = canvas.height = scene.height
  const ctx = canvas.getContext("2d")
  let travel = 0, facing = 1
  function plain(c, height) {
    c.scale(height, height)
    c.fillStyle = "#fff2cf"
    c.beginPath()
    c.arc(0, -.89, .11, 0, 2*Math.PI)
    c.fill()
    c.fillStyle = "#dc693d"
    c.fillRect(-.12,-.78,.24,.39)
    c.strokeStyle = "#2d3749"
    c.lineWidth = .09
    for (const side of [-1,1]) {
      c.beginPath()
      c.moveTo(.055*side,-.42)
      c.lineTo(side*.18*Math.sin(travel*7),0)
      c.stroke()
    }
  }
  const actor = {x:.15*w, y:.8*h, height:scene.perspective?1:h*.25, draw:plain}
  let figure
  const name = new URLSearchParams(location.search).get("puppet")
  if (name) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw Error("Use a puppet folder name")
    const base = "./"+name+"/"
    const player = await import(base+"puppet.js")
    const rig = await (await fetch(base+"rig.json")).json()
    const parts = {}
    await Promise.all(Object.entries(rig.images).map(async ([part,file])=>{
      const image = new Image()
      image.src = base+file
      await image.decode()
      parts[part] = image
    }))
    player.validate(rig,parts)
    figure = (${walkingFigure.toString()})(player,rig,parts)
  }
  let target = {x:.85*w,y:.59*h}, auto = true, last
  canvas.onclick = event=>{
    const box = canvas.getBoundingClientRect()
    target = {x:(event.clientX-box.left)*w/box.width,y:(event.clientY-box.top)*h/box.height}
    auto = false
  }
  function frame(now) {
    const dx = target.x-actor.x, dy = target.y-actor.y
    const distance = Math.hypot(dx,dy)
    const height = Math.max(h*.08,scene.size(actor.y,actor.height))
    const advance = Math.min(distance,Math.min(80,now-(last??now))*height*.00085)
    last = now
    if (distance>0.01) {
      actor.x += advance*dx/distance
      actor.y += advance*dy/distance
      travel += advance/height
      if (dx) facing = Math.sign(dx)
    } else if (auto) {
      target = actor.x>w/2 ? {x:.15*w,y:.8*h} : {x:.85*w,y:.59*h}
    }
    if (figure) {
      const current = figure(travel)
      actor.radius = current.radius
      actor.draw = (c,height)=>current.draw(c,height,facing)
    }
    scene.draw(ctx,[actor])
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
start().catch(error=>document.querySelector("[role=alert]").textContent=error.message)
</script>
</html>
`;
}
