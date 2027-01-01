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
  const name = new URLSearchParams(location.search).get("puppet")
  if (name) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw Error("Use a puppet folder name")
    const base = "./"+name+"/"
    const {draw} = await import(base+"puppet.js")
    const rig = await (await fetch(base+"rig.json")).json()
    const parts = {}
    await Promise.all(Object.entries(rig.images).map(async ([part,file])=>{
      const image = new Image()
      image.src = base+file
      await image.decode()
      parts[part] = image
    }))
    const hip = rig.joints.hip
    const floor = rig.paws?.ground ?? hip.y+rig.walk.ground
    actor.radius = Math.max(2, .5+Math.max(hip.x,parts.body.width-hip.x)/floor)
    actor.draw = (c,height)=>{
      const distance = travel*floor
      c.scale(facing*height/floor,height/floor)
      c.translate(-distance-hip.x,-floor)
      draw(c,rig,parts,distance)
    }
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
