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
 const ends=rows.map(({cutId,cutSide,cutCableId,cutRouteId,cutRouteRevision,cutStepId,cutCore,cutCode,id,pointId,...b})=>({
  id,pointId,kind:'midspan-splice',
  a:{cutId,cutSide,cableId:cutCableId,routeId:cutRouteId,routeRevision:cutRouteRevision,stepId:cutStepId,core:cutCore,code:cutCode,pointId},
  b:{...b,pointId}
 }));
 const cutCols=(alias,side)=>`${alias}.id::text AS "${side}CutId",s.${side}_side AS "${side}CutSide",${alias}.cable_id::text AS "${side}CableId",${alias}.route_id::text AS "${side}RouteId",${alias}.route_revision AS "${side}RouteRevision",${alias}.step_id::text AS "${side}StepId",${alias}.core AS "${side}Core",f${side}.code AS "${side}Code"`;
 const pairs=(await db.query(`SELECT s.id::text,s.point_id::text AS "pointId",${cutCols('a','a')},${cutCols('b','b')}
 FROM fiber_planner_midspan_cut_pairs s
 JOIN fiber_planner_midspan_cuts a ON a.id=s.a_cut AND a.company_id=s.company_id AND a.point_id=s.point_id
 JOIN fiber_planner_midspan_cuts b ON b.id=s.b_cut AND b.company_id=s.company_id AND b.point_id=s.point_id
 JOIN fiber_planner_cables fa ON fa.id=a.cable_id AND fa.company_id=s.company_id
 JOIN fiber_planner_cables fb ON fb.id=b.cable_id AND fb.company_id=s.company_id
 WHERE s.company_id=$1`+(point?' AND s.point_id=$2':'')+' ORDER BY s.id LIMIT 20001',point?[company,point]:[company])).rows;
 const terminals=(await db.query(`SELECT s.id::text,s.point_id::text AS "pointId",c.id::text AS "aCutId",s.cut_side AS "aCutSide",
  c.cable_id::text AS "aCableId",c.route_id::text AS "aRouteId",c.route_revision AS "aRouteRevision",
  c.step_id::text AS "aStepId",c.core AS "aCore",f.code AS "aCode",
  s.panel_id::text AS "panelId",s.port,s.face AS "panelFace",p.revision AS "panelRevision",p.code AS "panelCode"
  FROM fiber_planner_midspan_panel_links s JOIN fiber_planner_midspan_cuts c ON c.id=s.cut_id AND c.company_id=s.company_id AND c.point_id=s.point_id
  JOIN fiber_planner_cables f ON f.id=c.cable_id AND f.company_id=s.company_id
  JOIN fiber_planner_panels p ON p.id=s.panel_id AND p.company_id=s.company_id AND p.point_id=s.point_id
  WHERE s.company_id=$1`+(point?' AND s.point_id=$2':'')+' ORDER BY s.id LIMIT 20001',point?[company,point]:[company])).rows;
 if(ends.length+pairs.length+terminals.length>20000)throw fail('Too many intermediate connections to load safely',409);
 const cutEnd=(r,side)=>({...Object.fromEntries(['cutId','cutSide','cableId','routeId','routeRevision','stepId','core','code'].map(k=>[k,r[side+k[0].toUpperCase()+k.slice(1)]])),pointId:r.pointId});
 const result=[...ends,...pairs.map(r=>({id:r.id,pointId:r.pointId,kind:'midspan-cut-pair',a:cutEnd(r,'a'),b:cutEnd(r,'b')})),...terminals.map(r=>({id:r.id,pointId:r.pointId,kind:'midspan-panel',a:cutEnd(r,'a'),b:{panelId:r.panelId,port:r.port,panelFace:r.panelFace,panelRevision:r.panelRevision,code:r.panelCode,pointId:r.pointId}}))];
 const placements=(await db.query(`SELECT s.link_id::text AS "linkId",s.position,c.id::text,c.code,c.name FROM fiber_planner_midspan_splice_positions s
 JOIN fiber_planner_cassettes c ON c.id=s.cassette_id AND c.company_id=s.company_id AND c.point_id=s.point_id WHERE s.company_id=$1`+(point?' AND s.point_id=$2':''),point?[company,point]:[company])).rows;
 const byLink=new Map(placements.map(({linkId,...placement})=>[linkId,placement]));
 for(const link of result)if(link.kind!=='midspan-panel'&&byLink.has(link.id))link.cassette=byLink.get(link.id);
 return result;
}
const only=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
export const sameEnd=(a,b)=>!!b&&a.cableId===b.cableId&&a.endSide===b.endSide&&a.routeId===b.routeId&&a.routeRevision===b.routeRevision&&a.stepId===b.stepId;
export async function midspanSpliceOperation(db,{method,body,id,pointId,cid,fail,here,mid}){
 const saved=await readMidspanSplices(db,cid,pointId,fail);
 if(method==='GET'&&!id)return {companyId:cid,payload:{splices:saved.map(l=>({...l,stale:!mid.cuts.some(c=>c.id===l.a.cutId&&!c.stale)||!(l.b.cutId?mid.cuts.some(c=>c.id===l.b.cutId&&!c.stale):l.b.panelId?true:here.some(e=>sameEnd(l.b,e)))}))}};
 if(method==='DELETE'&&uuid(id)){
  const old=saved.find(l=>l.id===id);if(!old)throw fail('Intermediate splice not found',404);
  const r=await db.query('DELETE FROM '+(old.b.cutId?'fiber_planner_midspan_cut_pairs':old.b.panelId?'fiber_planner_midspan_panel_links':'fiber_planner_midspan_splices')+' WHERE id=$1 AND company_id=$2 AND point_id=$3',[id,cid,pointId]);
  if(r.rowCount!==1)throw fail('Intermediate splice changed; reload',409);
  return {companyId:cid,payload:{deleted:id},operation:'midspan.splice.delete',auditDetails:{before:old}};
 }
 if(method!=='POST'||id)throw fail('Intermediate splice operation not found',404);
 if(!only(body,['pairs'])||!Array.isArray(body.pairs)||!body.pairs.length||body.pairs.length>288)throw fail('Choose 1–288 intermediate splice pairs');
 const ck=(id,side)=>id+':'+side,ek=e=>JSON.stringify([e.cableId,e.endSide,e.core]);
 const reviewed=[],usedCuts=new Set(saved.flatMap(l=>[l.a,l.b].filter(e=>e.cutId).map(e=>ck(e.cutId,e.cutSide)))),usedEnds=new Set(saved.filter(l=>!l.b.cutId&&!l.b.panelId).map(l=>ek(l.b))),usedSockets=new Set();
 for(const pair of body.pairs){
  if(!only(pair,['cutId','cutSide','end'])||!uuid(pair.cutId)||!['before','after'].includes(pair.cutSide))throw fail('Choose an exact recorded cut side');
  const cut=mid.cuts.find(c=>c.id===pair.cutId&&!c.stale);
  if(!cut)throw fail('Intermediate cut needs route review; reload',409);
  const aKey=ck(cut.id,pair.cutSide);if(usedCuts.has(aKey))throw fail('Occupied endpoint; nothing saved.',409);
  usedCuts.add(aKey);
  let end;
  if(pair.end?.cutId){
   if(!only(pair.end,['cutId','cutSide'])||!uuid(pair.end.cutId)||!['before','after'].includes(pair.end.cutSide))throw fail('Choose a second exact cut side');
   const peer=mid.cuts.find(c=>c.id===pair.end.cutId&&!c.stale);
   if(!peer)throw fail('Destination cut needs route review; reload',409);
   if(peer.cableId===cut.cableId)throw fail('Choose a different cable');
   const bKey=ck(peer.id,pair.end.cutSide);if(usedCuts.has(bKey))throw fail('Occupied endpoint; nothing saved.',409);
   usedCuts.add(bKey);end={...peer,cutId:peer.id,cutSide:pair.end.cutSide};
  }else if(pair.end?.panelId){
   const b=pair.end;
   if(!only(b,['panelId','port','panelFace','panelRevision'])||!uuid(b.panelId)||!Number.isSafeInteger(b.port)||b.port<1||
      !Number.isSafeInteger(b.panelRevision)||!['front','rear'].includes(b.panelFace))throw fail('Choose an exact numbered panel socket and face');
   const p=(await db.query('SELECT id::text,revision,adapters,duplex FROM fiber_planner_panels WHERE id=$1 AND company_id=$2 AND point_id=$3 FOR SHARE',[b.panelId,cid,pointId])).rows[0];
   if(!p||p.revision!==b.panelRevision||b.port>p.adapters*(p.duplex?2:1))throw fail('Panel needs review; reload and select a valid socket',409);
   const k=JSON.stringify([b.panelId,b.port,b.panelFace]);
   if(usedSockets.has(k)||(await db.query('SELECT 1 FROM fiber_planner_handoff_socket_claims WHERE panel_id=$1 AND port=$2 AND face=$3',[b.panelId,b.port,b.panelFace])).rows.length)throw fail('Occupied endpoint; nothing saved.',409);
   usedSockets.add(k);end={...b};
  }else{
   if(!only(pair.end,['cableId','endSide','routeId','routeRevision','stepId','core'])||
      ![pair.end.cableId,pair.end.routeId,pair.end.stepId].every(uuid)||!Number.isSafeInteger(pair.end.routeRevision)||!Number.isSafeInteger(pair.end.core))throw fail('Choose an exact recorded cable end');
   const peer=here.find(e=>sameEnd(pair.end,e));
   if(!peer)throw fail('Cable end needs route review; reload',409);
   if(cut.cableId===peer.cableId||pair.end.core<1||pair.end.core>peer.profile.total)throw fail('Choose a different cable and numbered core');
   end={...peer,core:pair.end.core};
   const bKey=ek(end);if(usedEnds.has(bKey))throw fail('Occupied endpoint; nothing saved.',409);
   usedEnds.add(bKey);
  }
  reviewed.push({cut,cutSide:pair.cutSide,end});
 }
 // Lock reviewed route rows and cut records; uniqueness arbiter also checks
 // ordinary optical attachments even if the snapshot predates another write.
 for(const routeId of [...new Set(reviewed.flatMap(p=>[p.cut.routeId,p.end.routeId].filter(Boolean)))].sort()){
  const r=(await db.query('SELECT revision FROM fiber_planner_routes WHERE id=$1 AND company_id=$2 FOR SHARE',[routeId,cid])).rows[0];
  if(!r||reviewed.some(p=>[p.cut,p.end].some(e=>e.routeId===routeId&&e.routeRevision!==r.revision)))throw fail('Route changed; reload before connecting',409);
 }
 const ids=[];
 for(const cutId of [...new Set(reviewed.flatMap(p=>[p.cut.id,p.end.cutId].filter(Boolean)))].sort()){
  const cut=(await db.query('SELECT id FROM fiber_planner_midspan_cuts WHERE id=$1 AND company_id=$2 AND point_id=$3 FOR SHARE',[cutId,cid,pointId])).rows[0];
  if(!cut)throw fail('Cut changed; reload',409);
 }
 for(const p of reviewed){
  const id=randomUUID(),e=p.end;
  if(e.cutId)await db.query('INSERT INTO fiber_planner_midspan_cut_pairs(id,company_id,point_id,a_cut,a_side,b_cut,b_side) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,cid,pointId,p.cut.id,p.cutSide,e.cutId,e.cutSide]);
  else if(e.panelId)await db.query('INSERT INTO fiber_planner_midspan_panel_links(id,company_id,point_id,cut_id,cut_side,panel_id,port,face) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,cid,pointId,p.cut.id,p.cutSide,e.panelId,e.port,e.panelFace]);
  else await db.query('INSERT INTO fiber_planner_midspan_splices(id,company_id,point_id,cut_id,cut_side,cable_id,end_side,route_id,route_revision,step_id,core) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,cid,pointId,p.cut.id,p.cutSide,e.cableId,e.endSide,e.routeId,e.routeRevision,e.stepId,e.core]);
  ids.push(id);
 }
 return {companyId:cid,status:201,payload:{ids,count:ids.length,atomic:true},operation:'midspan.splice.create',auditDetails:{ids,count:ids.length}};
}
