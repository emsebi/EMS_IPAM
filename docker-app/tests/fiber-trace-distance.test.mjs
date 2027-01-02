import test from 'node:test';
import assert from 'node:assert/strict';
import {distanceInput,directionalSpans,locateDistance,mm} from '../../modules/fiber-planner/public/trace-distance.mjs';

const steps=[{id:'a',code:'ORIGIN'},{id:'b',code:'MANHOLE'},{id:'c',code:'ODC'}];
const spans=[{fromStepId:'a',toStepId:'b',lengthM:180,startSlackM:0,endSlackM:20},{fromStepId:'b',toStepId:'c',lengthM:50,startSlackM:0,endSlackM:5}];
const doc={revision:1,routeRevision:3,spans};
const walked=(reverse=false,document=doc,revision=3)=>{
 const visits=(reverse?[...steps].reverse():steps).map(s=>({stepId:s.id,code:s.code}));
 return {reason:'unconnected',hops:[{kind:'cable',code:'F1',core:2,steps:visits,measurements:directionalSpans(visits,document,revision,reverse)}]};
};
const locate=(direction,distanceM,origin='link',launchM=null)=>locateDistance(direction,{origin,distanceM,launchM});
test('200m from link and 300m from OTDR with 100m launch hit identical manhole slack boundary',()=>{
 const a=locate(walked(),200),b=locate(walked(),300,'instrument',100);
 assert.equal(a.status,'located');assert.equal(a.kind,'slack');assert.equal(a.point.code,'MANHOLE');assert.equal(a.atEnd,true);
 for(const k of ['linkDistanceM','kind','offsetM','partLengthM'])assert.equal(a[k],b[k]);
 assert.deepEqual(a.point,b.point);assert.equal(b.distanceM,300);
 assert.equal(locate(walked(),300,'link',100).status,'beyond-trace');
 assert.equal(locate(walked(),300,'instrument').status,'unknown-launch');
 assert.equal(locate(walked(),50,'instrument',100).status,'before-link');
});
test('reverse directions swap end-specific slack; no geometry enters the calculation',()=>{
 const r=walked(true);assert.deepEqual(r.hops[0].measurements.spans[0],{fromStepId:'c',toStepId:'b',lengthM:50,startSlackM:5,endSlackM:0});
 assert.equal(locate(r,2).point.code,'ODC');
 assert.equal(locate(r,65).point.code,'MANHOLE');
 assert.equal(locate(r,100).kind,'span');
 const f=walked();f.hops[0].steps.forEach(s=>Object.assign(s,{lat:55,lon:123,x:1000,y:5000}));
 assert.equal(locate(f,200).point.code,'MANHOLE');
});
test('unknowns and stale revision stop before any later span, zero is explicit',()=>{
 const partial=structuredClone(doc);partial.spans[0].endSlackM=null;
 assert.equal(locate(walked(false,partial),100).status,'located');
 const missing=locate(walked(false,partial),200);assert.equal(missing.status,'unknown-length');assert.equal(missing.knownM,180);
 assert.equal(locate(walked(false,null),5).status,'unknown-length');
 assert.equal(locate(walked(false,doc,4),5).measurementStatus,'stale');
 assert.equal(locate(walked(),256).status,'beyond-trace');
});
test('patch-cord length included once and missing patch length blocks downstream distances',()=>{
 const d=walked();d.hops.unshift({kind:'patch-cord',code:'P',lengthM:2});
 assert.equal(locate(d,202).point.code,'MANHOLE');assert.equal(locate(d,1).kind,'patch-cord');
 d.hops[0].lengthM=null;assert.equal(locate(d,202).status,'unknown-length');
});
test('exact ordered occurrence pairs, complete rows and finite numeric metres only',()=>{
 assert.deepEqual(distanceInput(doc,steps),doc);assert.equal(mm(0.001),1);
 for(const value of [undefined,'180',NaN,Infinity,-1,0,0.0001,1000001]){
  const b=structuredClone(doc);b.spans[0].lengthM=value;assert.throws(()=>distanceInput(b,steps),{status:400});
 }
 for(const change of [b=>b.spans.reverse(),b=>b.spans.pop(),b=>b.spans[0].toStepId='c',b=>b.spans[0].startSlackM=-1,b=>b.spans[0].companyId='other',b=>b.routeRevision=0]){
  const b=structuredClone(doc);change(b);assert.throws(()=>distanceInput(b,steps),{status:400});
 }
 const b=structuredClone(doc);b.spans[0].lengthM=null;assert.equal(distanceInput(b,steps).spans[0].lengthM,null);
});
