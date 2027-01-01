import test from 'node:test';
import assert from 'node:assert/strict';
import {wireGeometry} from '../../modules/fiber-planner/public/visual-connections-ui.mjs';

const rect=(left,top,right,bottom,extra={})=>({left,right,top,bottom,...extra});
const adapter=rect(50,10,120,115);
const upper=rect(64,30,106,65,{stack:2,lane:0,adapter}),lower=rect(64,71,106,106,{stack:2,lane:1,adapter});
const c1=rect(65,250,105,290),c2=rect(125,250,165,290);
test('Rear termination avoids the adjacent duplex socket, anchors at edges, and uses distinct guides',()=>{
 const a=wireGeometry(c1,upper,'termination'),b=wireGeometry(c2,lower,'termination');
 assert.deepEqual(a.start,{x:85,y:250});
 assert.deepEqual(a.end,{x:64,y:47.5});
 assert.deepEqual(a.endGuide,{x:56,y:120});
 assert.deepEqual(b.end,{x:85,y:106});
 assert.notEqual(a.endGuide.x,b.endGuide.x);
 assert.match(a.d,/56 120 L 56 47.5 L 64 47.5$/);
 assert.notEqual(a.d,b.d);
});
test('Crossed duplex uses independent side exits on both banks; changing endpoint order is symmetric',()=>{
 const bottomAdapter=rect(190,240,260,345);
 const bottomUpper=rect(204,260,246,295,{stack:2,lane:0,adapter:bottomAdapter}),bottomLower=rect(204,301,246,336,{stack:2,lane:1,adapter:bottomAdapter});
 const a=wireGeometry(upper,bottomLower,'patch-cord'),b=wireGeometry(lower,bottomUpper,'patch-cord');
 assert.deepEqual(a.startGuide,{x:56,y:120});assert.deepEqual(a.endGuide,{x:254,y:235});
 assert.deepEqual(b.startGuide,{x:85,y:106});assert.deepEqual(b.endGuide,{x:225,y:260});
 const reverse=wireGeometry(bottomLower,upper,'patch-cord');assert.deepEqual(reverse.start,a.end);assert.deepEqual(reverse.end,a.start);
});
test('Splice uses opposing physical edges, including reversed visual order; simplex has no fabricated lane',()=>{
 const a=rect(10,100,50,140),b=rect(200,150,240,190),g=wireGeometry(a,b,'splice');
 assert.deepEqual(g.start,{x:50,y:120});assert.deepEqual(g.end,{x:200,y:170});
 assert.deepEqual(wireGeometry(b,a,'splice').start,g.end);
 assert.deepEqual(wireGeometry(c1,rect(60,40,110,80),'termination').end,{x:85,y:80});
});
