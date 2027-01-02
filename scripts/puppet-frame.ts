// Emit a standalone page for Chromium --dump-dom. A readback includes deferred canvas work.
import { browserSource } from "../src/puppet/runtime.ts";

console.log(`<!doctype html><body><script type="module">
${browserSource()}
function paint(width,height,x,y,w,h){
  const canvas=document.createElement("canvas");
  canvas.width=width;
  canvas.height=height;
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="#404050";
  ctx.fillRect(0,0,width,height);
  ctx.fillStyle="white";
  ctx.fillRect(x,y,w,h);
  return canvas;
}
const parts={body:paint(240,320,110,80,20,160), limb:paint(80,240,0,60,80,16)};
const limbs=Array.from({length:4},(_,i)=>({
  name:"part"+i, parent:"body", pictures:["limb"], pin:[.5,0],
  attach:[i%2?.7:.3,i<2?.2:.75], rest:0, far:i%2===0, soft:true
}));
const rig={height:200, images:{body:"body.png",limb:"limb.png"},liveSoft:["limb"],
  parts:[limbs[0],limbs[2],{name:"body",parent:null,pictures:["body"],pin:[.5,.5],
    attach:[0,0],rest:0,far:false},limbs[1],limbs[3]],
  cycles:{walk:{travels:false,moments:[45,-45].map(a=>({height:200,
    angles:{body:0,part0:a,part1:-a,part2:-a,part3:a}}))}}};
const puppet=createPlayer(rig,parts);
puppet.play("walk");
const ctx=paint(640,640,0,0,0,0).getContext("2d");
ctx.translate(320,400);
function batch(){
  const start=performance.now();
  for(let i=0;i<120;i++){
    ctx.clearRect(-320,-400,640,640);
    puppet.advance(1/60);
    puppet.draw(ctx);
    ctx.getImageData(320,200,1,1);
  }
  return (performance.now()-start)/120;
}
batch();
const times=Array.from({length:7},batch).sort((a,b)=>a-b);
document.body.textContent="ms/frame "+times.join(" ");
</script>`);
