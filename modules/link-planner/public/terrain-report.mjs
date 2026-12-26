import {normalizeInput} from './model.mjs';

export const MAX_TERRAIN_REPORT_BYTES=128*1024;
export const terrainPathKey=plan=>[plan.a.latitude,plan.a.longitude,plan.b.latitude,plan.b.longitude].map(v=>Number(v).toFixed(6)).join(',');
const fail=code=>{throw Object.assign(new Error(code),{code});};
const label=value=>typeof value==='string'&&value.trim().length>0&&value.length<=300;

// Read only the original samples and provenance, never precomputed clearance,
// RF budgets, markup, URLs or a new plan. All calculations run again locally.
export function readTerrainReport(text){
 if(typeof text!=='string'||new TextEncoder().encode(text).length>MAX_TERRAIN_REPORT_BYTES)fail('size');
 let data;try{data=JSON.parse(text.replace(/^\uFEFF/,''));}catch{fail('json');}
 if(data?.format!=='EMS-IPAM-Link-Planner-Report/2')fail('format');
 let plan;
 try{
   if(!['a','b'].every(side=>['latitude','longitude'].every(key=>typeof data.config?.[side]?.[key]==='number')))fail('coordinates');
   plan=normalizeInput(data.config);
 }catch{fail('coordinates');}
 const t=data.terrain;
 if(!Array.isArray(t?.samples)||t.samples.length<3||t.samples.length>100||
   t.samples.some(n=>n!==null&&(typeof n!=='number'||!Number.isFinite(n)||n< -12000||n>12000)))fail('samples');
 if(!label(t.source)||!label(t.dataset))fail('source');
 if(typeof t.retrievedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(t.retrievedAt)||
   !Number.isFinite(Date.parse(t.retrievedAt))||new Date(t.retrievedAt).toISOString().replace('.000Z','Z')!==t.retrievedAt.replace('.000Z','Z'))fail('date');
 return {a:plan.a,b:plan.b,key:terrainPathKey(plan),profile:{ok:true,
   source:t.source.trim(),dataset:t.dataset.trim(),retrievedAt:t.retrievedAt,
   elevations:[...t.samples],sampleCount:t.samples.length,missing:t.samples.filter(n=>n===null).length,
   loadedFrom:'report-file'}};
}
