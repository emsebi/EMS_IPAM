import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';

const sql=`SELECT h.id::text,h.code,h.revision,h.allow_a AS "allowA",h.allow_b AS "allowB",
 h.a_company AS "companyA",h.b_company AS "companyB",
 h.a_panel::text AS "panelA",h.b_panel::text AS "panelB",h.a_port AS "portA",h.b_port AS "portB",
 h.a_face AS "faceA",h.b_face AS "faceB",a.point_id::text AS "pointA",b.point_id::text AS "pointB"
 FROM fiber_planner_handoffs h JOIN fiber_planner_panels a ON a.id=h.a_panel AND a.company_id=h.a_company
 JOIN fiber_planner_panels b ON b.id=h.b_panel AND b.company_id=h.b_company`;
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const key=(panel,port,face)=>JSON.stringify([panel,port,face]);
const endpoint=(h,side)=>({companyId:h['company'+side],panelId:h['panel'+side],pointId:h['point'+side],port:h['port'+side],face:h['face'+side]});
const grants=(h,allowed)=>h.allowA&&h.allowB&&allowed.has(h.companyA)&&allowed.has(h.companyB);

// No other-company data is ever serialized by the list endpoint. The only
// permitted crossover is the exact pair with two active approvals and scopes.
export async function allowedHandoffCompanies(db,scope,args){
 return new Set((await db.query('SELECT c.id FROM companies c WHERE '+scope,args)).rows.map(r=>r.id));
}
export async function companyHandoffs(db,cid){
 return (await db.query(sql+' WHERE h.a_company=$1 OR h.b_company=$1 ORDER BY h.id LIMIT 2001',[cid])).rows;
}
export function localHandoffs(rows,cid,pointId,allowed,editable=false){
 return rows.flatMap(h=>{
  const side=h.companyA===cid?'A':'B',other=side==='A'?'B':'A',local=endpoint(h,side);
  if(local.companyId!==cid||local.pointId!==pointId)return [];
  return [{id:h.id,code:h.code,revision:h.revision,panelId:local.panelId,port:local.port,face:local.face,
   ...(editable?{allowLocal:h['allow'+side],allowPeer:h['allow'+other]}:{}),
   canContinue:grants(h,allowed)}];
 });
}
export async function handoffGraph(db,cid,allowed,fail){
 const bySocket=new Map(),companies=new Set([cid]),pending=[cid];
 while(pending.length){
  const company=pending.shift(),rows=await companyHandoffs(db,company);
  if(rows.length>2000)throw fail('Too many handoff records to trace safely',409);
  for(const h of rows){
   const side=h.companyA===company?'A':'B',other=side==='A'?'B':'A',local=endpoint(h,side),peer=endpoint(h,other);
   const cross=grants(h,allowed);
   bySocket.set(key(local.panelId,local.port,local.face),{code:h.code,peer:cross?peer:null});
   if(cross&&!companies.has(peer.companyId)){
    if(companies.size>=8)throw fail('Too many companies in this handoff trace; narrow the route',409);
    companies.add(peer.companyId);pending.push(peer.companyId);
   }
  }
 }
 return {companies,find:e=>e.panelId&&['front','rear'].includes(e.face)?bySocket.get(key(e.panelId,e.port,e.face)):null};
}
export async function handoffOperation(db,{method,body,url,id,pointId,cid,args,scope,fail,editable}){
 const allowed=await allowedHandoffCompanies(db,scope,args);
 if(method==='GET'&&!id){
  const rows=await companyHandoffs(db,cid);if(rows.length>2000)throw fail('Too many handoff records',409);
  return {companyId:cid,payload:{items:localHandoffs(rows,cid,pointId,allowed,editable)}};
 }
 const fields=(o,keys)=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.includes(k)))throw fail('Invalid handoff fields');};
 const panel=async(e,expectedPoint,expectedCompany)=>{
  fields(e,['panelId','port','face','panelRevision']);
  if(!uuid(e.panelId)||!int(e.port,1,576)||!['front','rear'].includes(e.face)||!int(e.panelRevision,1,2147483647))throw fail('Choose a numbered socket and reviewed panel');
  const p=(await db.query('SELECT p.id::text,p.point_id::text AS "pointId",p.company_id AS "companyId",p.revision,p.adapters,p.duplex FROM fiber_planner_panels p JOIN companies c ON c.id=p.company_id WHERE '+scope+' AND p.id=$3 FOR SHARE OF p',[...args,e.panelId])).rows[0];
  if(!p||p.pointId!==expectedPoint||(expectedCompany&&p.companyId!==expectedCompany))throw fail('Panel not found',404);
  if(p.revision!==e.panelRevision||e.port>p.adapters*(p.duplex?2:1))throw fail('Panel changed or socket invalid. Reload.',409);
  return {...e,...p};
 };
 if(method==='POST'&&!id){
  fields(body,['code','local','peer','peerPointId']);
  if(typeof body.code!=='string'||!/^H-[0-9]{1,6}\/P[0-9]{1,6}$/.test(body.code)||!uuid(body.peerPointId))throw fail('Use a neutral boundary code, e.g. H-01/P01');
  const a=await panel(body.local,pointId,cid),b=await panel(body.peer,body.peerPointId);
  if(a.companyId===b.companyId)throw fail('Handoff requires two different companies');
  const handoffId=randomUUID();
  await db.query('INSERT INTO fiber_planner_handoffs(id,code,a_company,a_panel,a_port,a_face,b_company,b_panel,b_port,b_face) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
   [handoffId,body.code,a.companyId,a.id,a.port,a.face,b.companyId,b.id,b.port,b.face]);
  return {companyId:cid,status:201,payload:{id:handoffId,code:body.code,revision:1},operation:'handoff.create',auditDetails:{code:body.code}};
 }
 if(!uuid(id))throw fail('Handoff not found',404);
 const h=(await db.query(sql+' WHERE h.id=$1 AND ((h.a_company=$2 AND a.point_id=$3) OR (h.b_company=$2 AND b.point_id=$3)) FOR UPDATE OF h',[id,cid,pointId])).rows[0];
 if(!h||!allowed.has(h.companyA)||!allowed.has(h.companyB))throw fail('Handoff not found',404);
 if(method==='PUT'){
  fields(body,['allowLocal','allowPeer','revision']);
  if(typeof body.allowLocal!=='boolean'||typeof body.allowPeer!=='boolean'||!int(body.revision,1,2147483646))throw fail('Review both approvals and revision');
  if(h.revision!==body.revision)throw fail('Handoff changed. Reload.',409);
  const localA=h.companyA===cid;
  await db.query('UPDATE fiber_planner_handoffs SET allow_a=$1,allow_b=$2,revision=revision+1 WHERE id=$3',[localA?body.allowLocal:body.allowPeer,localA?body.allowPeer:body.allowLocal,id]);
  return {companyId:cid,payload:{id,revision:h.revision+1},operation:'handoff.approvals',auditDetails:{code:h.code}};
 }
 if(method==='DELETE'){
  const revision=Number(url.searchParams.get('revision'));
  if(!int(revision,1,2147483647)||revision!==h.revision)throw fail('Handoff changed. Reload.',409);
  await db.query('DELETE FROM fiber_planner_handoffs WHERE id=$1',[id]);
  return {companyId:cid,payload:{id,deleted:1},operation:'handoff.unlink',auditDetails:{code:h.code}};
 }
 throw fail('Handoff operation not found',404);
}
