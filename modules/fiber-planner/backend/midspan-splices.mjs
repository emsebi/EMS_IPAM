import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';

const columns=`s.id::text,s.point_id::text AS "pointId",s.cut_id::text AS "cutId",s.cut_side AS "cutSide",
 c.cable_id::text AS "cutCableId",c.route_id::text AS "cutRouteId",c.route_revision AS "cutRouteRevision",c.step_id::text AS "cutStepId",c.core AS "cutCore",f.code AS "cutCode",
 s.cable_id::text AS "cableId",s.end_side AS "endSide",s.route_id::text AS "routeId",s.route_revision AS "routeRevision",s.step_id::text AS "stepId",s.core,g.code`;
export async function readMidspanSplices(db,company,point,fail){
 const rows=(await db.query(`SELECT ${columns} FROM fiber_planner_midspan_splices s
 JOIN fiber_planner_midspan_cuts c ON c.id=s.cut_id AND c.company_id=s.company_id AND c.point_id=s.point_id
 JOIN fiber_planner_cables f ON f.id=c.cable_id AND f.company_id=s.company_id
 JOIN fiber_planner_cables g ON g.id=s.cable_id AND g.company_id=s.company_id
 WHERE s.company_id=$1`+(point?' AND s.point_id=$2':'')+' ORDER BY s.id LIMIT 20001',point?[company,point]:[company])).rows;
 if(rows.length>20000)throw fail('Too many intermediate connections to load safely',409);
 return rows.map(({cutId,cutSide,cutCableId,cutRouteId,cutRouteRevision,cutStepId,cutCore,cutCode,id,pointId,...b})=>({
  id,pointId,kind:'midspan-splice',
  a:{cutId,cutSide,cableId:cutCableId,routeId:cutRouteId,routeRevision:cutRouteRevision,stepId:cutStepId,core:cutCore,code:cutCode,pointId},
  b:{...b,pointId}
 }));
}
const only=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
export const sameEnd=(a,b)=>!!b&&a.cableId===b.cableId&&a.endSide===b.endSide&&a.routeId===b.routeId&&a.routeRevision===b.routeRevision&&a.stepId===b.stepId;
export async function midspanSpliceOperation(db,{method,body,id,pointId,cid,fail,here,mid}){
 const saved=await readMidspanSplices(db,cid,pointId,fail);
 if(method==='GET'&&!id)return {companyId:cid,payload:{splices:saved.map(l=>({...l,stale:!mid.cuts.some(c=>c.id===l.a.cutId&&!c.stale)||!here.some(e=>sameEnd(l.b,e))}))}};
 if(method==='DELETE'&&uuid(id)){
  const old=saved.find(l=>l.id===id);if(!old)throw fail('Intermediate splice not found',404);
  const r=await db.query('DELETE FROM fiber_planner_midspan_splices WHERE id=$1 AND company_id=$2 AND point_id=$3',[id,cid,pointId]);
  if(r.rowCount!==1)throw fail('Intermediate splice changed; reload',409);
  return {companyId:cid,payload:{deleted:id},operation:'midspan.splice.delete',auditDetails:{before:old}};
 }
 if(method!=='POST'||id)throw fail('Intermediate splice operation not found',404);
 if(!only(body,['pairs'])||!Array.isArray(body.pairs)||!body.pairs.length||body.pairs.length>288)throw fail('Choose 1–288 intermediate splice pairs');
 const reviewed=[],usedCuts=new Set(saved.map(l=>l.a.cutId+':'+l.a.cutSide)),usedEnds=new Set(saved.map(l=>JSON.stringify([l.b.cableId,l.b.endSide,l.b.core])));
 for(const pair of body.pairs){
  if(!only(pair,['cutId','cutSide','end'])||!uuid(pair.cutId)||!['before','after'].includes(pair.cutSide)||!only(pair.end,['cableId','endSide','routeId','routeRevision','stepId','core'])||
     ![pair.end.cableId,pair.end.routeId,pair.end.stepId].every(uuid)||!Number.isSafeInteger(pair.end.routeRevision)||!Number.isSafeInteger(pair.end.core))throw fail('Choose a cut side and exact recorded cable end');
  const cut=mid.cuts.find(c=>c.id===pair.cutId&&!c.stale),end=here.find(e=>sameEnd(pair.end,e));
  if(!cut||!end)throw fail('Intermediate cut or cable end needs route review; reload',409);
  if(cut.cableId===end.cableId||pair.end.core<1||pair.end.core>end.profile.total)throw fail('Choose a different cable and numbered core');
  const ck=cut.id+':'+pair.cutSide,ek=JSON.stringify([end.cableId,end.endSide,pair.end.core]);
  if(usedCuts.has(ck)||usedEnds.has(ek))throw fail('Occupied endpoint; nothing saved.',409);
  usedCuts.add(ck);usedEnds.add(ek);reviewed.push({cut,cutSide:pair.cutSide,end:{...end,core:pair.end.core}});
 }
 // Lock reviewed route rows and cut records; uniqueness arbiter also checks
 // ordinary optical attachments even if the snapshot predates another write.
 for(const routeId of [...new Set(reviewed.flatMap(p=>[p.cut.routeId,p.end.routeId]))].sort()){
  const r=(await db.query('SELECT revision FROM fiber_planner_routes WHERE id=$1 AND company_id=$2 FOR SHARE',[routeId,cid])).rows[0];
  if(!r||reviewed.some(p=>[p.cut,p.end].some(e=>e.routeId===routeId&&e.routeRevision!==r.revision)))throw fail('Route changed; reload before connecting',409);
 }
 const ids=[];
 for(const p of reviewed){
  const cut=(await db.query('SELECT id FROM fiber_planner_midspan_cuts WHERE id=$1 AND company_id=$2 AND point_id=$3 FOR SHARE',[p.cut.id,cid,pointId])).rows[0];
  if(!cut)throw fail('Cut changed; reload',409);
  const id=randomUUID(),e=p.end;
  await db.query('INSERT INTO fiber_planner_midspan_splices(id,company_id,point_id,cut_id,cut_side,cable_id,end_side,route_id,route_revision,step_id,core) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,cid,pointId,p.cut.id,p.cutSide,e.cableId,e.endSide,e.routeId,e.routeRevision,e.stepId,e.core]);
  ids.push(id);
 }
 return {companyId:cid,status:201,payload:{ids,count:ids.length,atomic:true},operation:'midspan.splice.create',auditDetails:{ids,count:ids.length}};
}
