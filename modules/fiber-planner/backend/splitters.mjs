import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';
import {sameEnd} from './midspan-splices.mjs';
const only=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const key=e=>JSON.stringify([e.cableId,e.endSide,e.core]);
export async function readSplitters(db,cid,pointId,fail){
 const params=pointId?[cid,pointId]:[cid],where=' WHERE company_id=$1'+(pointId?' AND point_id=$2':'');
 const splitters=(await db.query('SELECT id::text,point_id::text AS "pointId",code,name,outputs,revision FROM fiber_planner_splitters'+where+' ORDER BY code,id LIMIT 2001',params)).rows;
 const attachments=(await db.query('SELECT id::text,point_id::text AS "pointId",splitter_id::text AS "splitterId",port,cable_id::text AS "cableId",end_side AS "endSide",route_id::text AS "routeId",route_revision AS "routeRevision",step_id::text AS "stepId",core FROM fiber_planner_splitter_attachments'+where+' ORDER BY splitter_id,port LIMIT 20001',params)).rows;
 if(splitters.length>2000||attachments.length>20000)throw fail('Too many splitter records to load safely',409);
 return {splitters,attachments};
}
export async function splitterOperation(db,{method,action,id,body,url,cid,pointId,here,fail}){
 const {splitters,attachments}=await readSplitters(db,cid,pointId,fail);
 const result=(payload,operation,status=200)=>({companyId:cid,payload,operation,status});
 if(action==='splitters'){
  if(method==='GET'&&!id)return result({splitters,attachments:attachments.map(a=>({...a,stale:!here.some(e=>sameEnd(a,e))}))});
  if(method==='POST'&&!id){
   if(!only(body,['code','name','outputs'])||!['code','name'].every(k=>typeof body[k]==='string'&&body[k].trim()&&body[k].trim().length<=(k==='code'?64:120))||![2,4,8,16,32].includes(body.outputs))throw fail('Choose code, name and a supported splitter ratio');
   const id=randomUUID();await db.query('INSERT INTO fiber_planner_splitters(id,company_id,point_id,code,name,outputs) VALUES($1,$2,$3,$4,$5,$6)',[id,cid,pointId,body.code.trim(),body.name.trim(),body.outputs]);return result({id},'splitter.create',201);
  }
  if(method==='DELETE'&&uuid(id)){
   const old=splitters.find(s=>s.id===id);if(!old)throw fail('Splitter not found',404);
   if(Number(url.searchParams.get('revision'))!==old.revision||attachments.some(a=>a.splitterId===id))throw fail('Splitter changed or has attached cores; refresh and detach explicitly',409);
   await db.query('DELETE FROM fiber_planner_splitters WHERE id=$1 AND company_id=$2 AND point_id=$3',[id,cid,pointId]);return result({deleted:id},'splitter.delete');
  }
 }
 if(action==='splitter-attachments'&&method==='DELETE'&&uuid(id)){
  const old=attachments.find(a=>a.id===id);if(!old)throw fail('Splitter attachment not found',404);
  await db.query('DELETE FROM fiber_planner_splitter_attachments WHERE id=$1 AND company_id=$2 AND point_id=$3',[id,cid,pointId]);
  await db.query('UPDATE fiber_planner_splitters SET revision=revision+1 WHERE id=$1',[old.splitterId]);return result({deleted:id},'splitter.detach');
 }
 if(action==='splitter-attachments'&&method==='POST'&&!id){
  if(!only(body,['splitterId','revision','connections'])||!uuid(body.splitterId)||!Number.isSafeInteger(body.revision)||!Array.isArray(body.connections)||!body.connections.length||body.connections.length>33)throw fail('Choose 1–33 numbered ports and cable cores');
  const splitter=splitters.find(s=>s.id===body.splitterId);if(!splitter)throw fail('Splitter not found',404);
  if(splitter.revision!==body.revision)throw fail('Splitter changed; reload before saving',409);
  const known=new Set(attachments.filter(a=>a.splitterId===splitter.id).map(a=>a.port)),used=new Set(attachments.map(key)),reviewed=[];
  for(const a of body.connections){
   if(!only(a,['port','cableId','endSide','core','routeId','routeRevision','stepId'])||!Number.isSafeInteger(a.port)||a.port<0||a.port>splitter.outputs||!Number.isSafeInteger(a.core)||!uuid(a.cableId)||!uuid(a.routeId)||!uuid(a.stepId))throw fail('Choose a numbered port and exact core');
   const e=here.find(e=>sameEnd(a,e));if(!e||a.core<1||a.core>e.profile.total)throw fail('Cable end changed or is not at this point',409);
   if(known.has(a.port)||used.has(key(a)))throw fail('Occupied port or core; nothing saved.',409);
   known.add(a.port);used.add(key(a));reviewed.push(a);
  }
  for(const routeId of [...new Set(reviewed.map(a=>a.routeId))].sort()){
   const row=(await db.query('SELECT revision FROM fiber_planner_routes WHERE id=$1 AND company_id=$2 FOR SHARE',[routeId,cid])).rows[0];if(!row||reviewed.some(a=>a.routeId===routeId&&a.routeRevision!==row.revision))throw fail('Route changed; reload',409);
  }
  const ids=[];for(const a of reviewed){const id=randomUUID();await db.query('INSERT INTO fiber_planner_splitter_attachments(id,company_id,point_id,splitter_id,port,cable_id,end_side,route_id,route_revision,step_id,core) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,cid,pointId,splitter.id,a.port,a.cableId,a.endSide,a.routeId,a.routeRevision,a.stepId,a.core]);ids.push(id);}
  await db.query('UPDATE fiber_planner_splitters SET revision=revision+1 WHERE id=$1',[splitter.id]);return result({ids,count:ids.length,atomic:true},'splitter.attach',201);
 }
 throw fail('Splitter operation not found',404);
}
