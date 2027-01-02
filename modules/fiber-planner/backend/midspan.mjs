import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';

// Only an intermediate occurrence on a single complete optical cable route.
// Repeated occurrences are different step IDs, not interchangeable points.
const candidatesSql=`SELECT f.id::text AS "cableId",f.code,f.name,f.profile,
 r.id::text AS "routeId",r.revision AS "routeRevision",s.id::text AS "stepId",s.point_id::text AS "pointId",s.position,
 p0.code AS "previousCode",p1.code AS "nextCode"
 FROM fiber_planner_cables f JOIN fiber_planner_route_cables l ON l.cable_id=f.id AND l.company_id=f.company_id
 JOIN fiber_planner_routes r ON r.id=l.route_id AND r.company_id=l.company_id
 JOIN fiber_planner_route_steps s ON s.route_id=r.id AND s.company_id=r.company_id
 JOIN fiber_planner_route_steps s0 ON s0.route_id=r.id AND s0.position=s.position-1
 JOIN fiber_planner_route_steps s1 ON s1.route_id=r.id AND s1.position=s.position+1
 JOIN fiber_planner_points p0 ON p0.id=s0.point_id AND p0.company_id=f.company_id
 JOIN fiber_planner_points p1 ON p1.id=s1.point_id AND p1.company_id=f.company_id
 WHERE f.company_id=$1 AND s.point_id=$2 AND f.fiber_type IN ('SM','MM')
 AND (SELECT count(*) FROM fiber_planner_route_cables x WHERE x.cable_id=f.id)=1
 AND NOT EXISTS(SELECT 1 FROM fiber_planner_route_cable_sections x WHERE x.cable_id=f.id)`;
const columns=`id::text,point_id::text AS "pointId",cable_id::text AS "cableId",route_id::text AS "routeId",
 step_id::text AS "stepId",route_revision AS "routeRevision",core`;
const same=(a,b)=>a.cableId===b.cableId&&a.routeId===b.routeId&&a.routeRevision===b.routeRevision&&a.stepId===b.stepId&&a.pointId===b.pointId;
const key=(cableId,core)=>JSON.stringify([cableId,core]);

export async function readMidspan(db,company,point,fail){
 const candidates=(await db.query(candidatesSql+' ORDER BY f.code,s.position LIMIT 20001',[company,point])).rows;
 const cuts=(await db.query(`SELECT ${columns},(SELECT code FROM fiber_planner_cables WHERE id=cable_id) AS code
 FROM fiber_planner_midspan_cuts WHERE company_id=$1 AND point_id=$2 ORDER BY cable_id,step_id,core LIMIT 20001`,[company,point])).rows;
 if(candidates.length>20000||cuts.length>20000)throw fail('Too many intermediate cable records',409);
 return {candidates,cuts:cuts.map(c=>({...c,stale:!candidates.some(e=>same(c,e)&&c.core<=e.profile.total)}))};
}
export async function midspanOperation(db,{method,body,id,pointId,cid,fail}){
 if(method==='GET'&&!id)return {companyId:cid,payload:await readMidspan(db,cid,pointId,fail)};
 if(method==='POST'&&!id){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['cableId','routeId','routeRevision','stepId','first','last'].includes(k))||
   ![body.cableId,body.routeId,body.stepId].every(uuid)||!Number.isSafeInteger(body.routeRevision)||
   !Number.isSafeInteger(body.first)||!Number.isSafeInteger(body.last)||body.first<1||body.last<body.first||body.last-body.first>=288)throw fail('Choose an intermediate cable occurrence and a numbered core range (maximum 288)');
  const c=(await db.query(candidatesSql+' AND f.id=$3 AND r.id=$4 AND s.id=$5 FOR SHARE OF r,f,s',[cid,pointId,body.cableId,body.routeId,body.stepId])).rows[0];
  if(!c||!same(c,{...body,pointId}))throw fail('Cable route changed or is not passing through this point. Reload before recording a cut.',409);
  if(body.last>c.profile.total)throw fail('Core outside recorded cable profile');
  const ids=[];
  for(let core=body.first;core<=body.last;core++){
   const id=randomUUID();await db.query('INSERT INTO fiber_planner_midspan_cuts(id,company_id,point_id,cable_id,route_id,step_id,route_revision,core) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,cid,pointId,c.cableId,c.routeId,c.stepId,c.routeRevision,core]);ids.push(id);
  }
  return {companyId:cid,status:201,payload:{ids,count:ids.length,atomic:true},operation:'midspan.cut',auditDetails:{ids,cableId:c.cableId,stepId:c.stepId,first:body.first,last:body.last}};
 }
 if(method==='DELETE'&&uuid(id)){
  const attached=(await db.query('SELECT 1 FROM fiber_planner_cut_attachment_claims x JOIN fiber_planner_midspan_cuts c ON c.id=x.cut_id WHERE x.cut_id=$1 AND c.point_id=$2 AND c.company_id=$3 LIMIT 1',[id,pointId,cid])).rows[0];
  if(attached)throw fail('Unlink the intermediate splice before restoring continuity',409);
  const row=(await db.query('DELETE FROM fiber_planner_midspan_cuts WHERE company_id=$1 AND point_id=$2 AND id=$3 RETURNING '+columns,[cid,pointId,id])).rows[0];
  if(!row)throw fail('Recorded cut not found',404);
  // An explicit restoration is a documentation edit, never a device command.
  return {companyId:cid,payload:{restored:id},operation:'midspan.restore',auditDetails:{id,cableId:row.cableId,stepId:row.stepId,core:row.core}};
 }
 throw fail('Intermediate cable operation not found',404);
}
export async function augmentCutIndex(db,company,index,fail){
 const rows=(await db.query('SELECT '+columns+' FROM fiber_planner_midspan_cuts WHERE company_id=$1 LIMIT 20001',[company])).rows;
 if(rows.length>20000)throw fail('Too many recorded cuts to trace safely',409);
 for(const cut of rows){const k=key(cut.cableId,cut.core);if(!index.has(k))index.set(k,[]);index.get(k).push(cut);}
}
// Fail closed for a stale revision or unrecognized occurrence, even if a
// different, current cut would otherwise be encountered first.
export function cutCablePath(index,end,core,steps,origin=null){
 const cuts=index.get(key(end.cableId,core))||[];let nearest=steps.length,arrival=null,start=0;
 for(const cut of cuts){
  const i=steps.findIndex(s=>s.stepId===cut.stepId&&s.pointId===cut.pointId);
  if(cut.routeId!==end.routeId||cut.routeRevision!==end.routeRevision||i<=0||i>=steps.length-1)return {steps:[],stopReason:'midspan-stale'};
  if(origin?.cutId===cut.id)start=i;
 }
 if(origin&&!start)return {steps:[],stopReason:'midspan-stale'};
 for(const cut of cuts){
  const i=steps.findIndex(s=>s.stepId===cut.stepId);
  if(i>start&&i<nearest){nearest=i;arrival={...cut,cutId:cut.id,cutSide:end.endSide==='start'?'before':'after'};}
 }
 return arrival?{steps:steps.slice(start,nearest+1),stopReason:'midspan-cut',arrival}:{steps:steps.slice(start)};
}
