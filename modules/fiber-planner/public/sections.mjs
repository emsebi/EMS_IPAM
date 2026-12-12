import {uuid} from './plant.mjs';
const fail=message=>{throw Object.assign(new Error(message),{status:400});};
const keys=(v,allowed)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))fail('Unsupported cable section field');};
export const sectionKey=s=>s.fromStepId+':'+s.toStepId;
export function routeSegments(steps){return steps.slice(1).map((b,i)=>({fromStepId:steps[i].id,toStepId:b.id}));}
export function sectionInput(body){
 keys(body,['revision','routeRevision','assignments']);
 if(!Number.isSafeInteger(body.revision)||body.revision<0||!Number.isSafeInteger(body.routeRevision)||body.routeRevision<1)fail('Section and route revisions are required');
 if(!Array.isArray(body.assignments)||body.assignments.length>200)fail('Select at most 200 cables');
 let total=0;const cables=new Set();
 const assignments=body.assignments.map(a=>{
  keys(a,['cableId','segments']);if(!uuid(a.cableId))fail('Invalid cable identity');
  const cableId=a.cableId.toLowerCase();if(cables.has(cableId))fail('Duplicate cable selection');cables.add(cableId);
  if(!Array.isArray(a.segments)||!a.segments.length||a.segments.length>499||(total+=a.segments.length)>4000)fail('Select 1 to 499 sections per cable, at most 4000 in total');
  const pairs=new Set();const segments=a.segments.map(s=>{
   keys(s,['fromStepId','toStepId']);if(!uuid(s.fromStepId)||!uuid(s.toStepId))fail('Invalid route visit identity');
   const pair={fromStepId:s.fromStepId.toLowerCase(),toStepId:s.toStepId.toLowerCase()},key=sectionKey(pair);
   if(pairs.has(key))fail('Duplicate cable section');pairs.add(key);return pair;
  });return {cableId,segments};
 });return {revision:body.revision,routeRevision:body.routeRevision,assignments};
}
export function cablesOnSegment(route,sections,pair){
 const assigned=sections&&!sections.stale?sections.assignments.filter(a=>a.segments.some(s=>sectionKey(s)===sectionKey(pair))):[];
 return [...route.cables,...assigned.map(a=>({id:a.cableId,code:a.code,name:a.name,routeColor:a.routeColor}))];
}
