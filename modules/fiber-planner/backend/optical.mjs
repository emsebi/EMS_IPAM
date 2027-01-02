import {readSplitters,splitterOperation} from './splitters.mjs';
import {midspanSpliceOperation,readMidspanSplices} from './midspan-splices.mjs';
import {readMidspan,midspanOperation,augmentCutIndex,cutCablePath} from './midspan.mjs';
import {cassetteOperation} from './cassettes.mjs';
import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';
import {buildLayout} from '../public/engine.mjs';
import {panelFaces,socketFaces,endpointKeys} from '../public/panel-sockets.mjs';
import {previewPatchCord,reviewPatchMapping} from '../public/patch-cord.mjs';
import {reviewSavedReplacements,replacementIds} from '../public/connection-replacement.mjs';
import {traceMeasurements} from './distances.mjs';
import {opticalWalker,panelHop} from './optical-trace.mjs';
import {allowedHandoffCompanies,companyHandoffs,localHandoffs,handoffGraph,handoffOperation} from './handoffs.mjs';

// A route is eligible only when it is the one complete physical route for that cable.
// Partial assignments or multiple routes require a future explicit span model.
const endpointSql=`SELECT f.id::text AS "cableId",f.code,f.name,f.profile,f.route_color AS "routeColor",
 r.id::text AS "routeId",r.revision AS "routeRevision",s.id::text AS "stepId",s.point_id::text AS "pointId",
 CASE WHEN s.position=0 THEN 'start' ELSE 'end' END AS "endSide"
 FROM fiber_planner_cables f JOIN fiber_planner_route_cables l ON l.cable_id=f.id AND l.company_id=f.company_id
 JOIN fiber_planner_routes r ON r.id=l.route_id AND r.company_id=l.company_id
 JOIN fiber_planner_route_steps s ON s.route_id=r.id AND s.company_id=r.company_id
 WHERE f.company_id=$1 AND f.fiber_type IN ('SM','MM')
 AND (s.position=0 OR s.position=(SELECT max(t.position) FROM fiber_planner_route_steps t WHERE t.route_id=r.id))
 AND (SELECT count(*) FROM fiber_planner_route_cables x WHERE x.cable_id=f.id)=1
 AND NOT EXISTS(SELECT 1 FROM fiber_planner_route_cable_sections x WHERE x.cable_id=f.id)`;
const linkSql=`SELECT l.id::text,l.group_id::text AS "groupId",l.point_id::text AS "pointId",l.kind,
 COALESCE(f.face,'unknown') AS "panelFace",COALESCE(f.revision,0) AS "faceRevision",
 e.side,e.cable_id::text AS "cableId",e.route_id::text AS "routeId",e.step_id::text AS "stepId",
 e.route_revision AS "routeRevision",e.end_side AS "endSide",e.core,e.panel_id::text AS "panelId",e.port
 FROM fiber_planner_optical_links l JOIN fiber_planner_optical_ends e ON e.link_id=l.id
 LEFT JOIN fiber_planner_termination_faces f ON f.link_id=l.id AND f.company_id=l.company_id
 WHERE l.company_id=$1`;
function endpointKey(e){return JSON.stringify([e.cableId,e.endSide]);}
function sameEnd(a,b){return !!b&&a.routeId===b.routeId&&a.routeRevision===b.routeRevision&&a.stepId===b.stepId;}
function pack(rows){const links=new Map();for(const r of rows){let l=links.get(r.id);if(!l){l={id:r.id,groupId:r.groupId,pointId:r.pointId,kind:r.kind,panelFace:r.panelFace,faceRevision:r.faceRevision};links.set(r.id,l);}l[r.side]={cableId:r.cableId,routeId:r.routeId,routeRevision:r.routeRevision,stepId:r.stepId,endSide:r.endSide,core:r.core,panelId:r.panelId,port:r.port};}return [...links.values()];}
export function createOpticalHandler({pool,json,readBody,audit,broadcast},{scope,fail}){
 const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
 const text=(v,max)=>typeof v==='string'&&v.trim()&&v.trim().length<=max?v.trim():null;
 const checked=(b,allowed)=>{if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!allowed.includes(k)))throw fail('Invalid optical fields');};
 const panelSql='SELECT id::text,point_id::text AS "pointId",code,name,adapters,duplex,revision FROM fiber_planner_panels WHERE company_id=$1';
 async function txn(fn){const db=await pool.connect();try{await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');const result=await fn(db);await db.query('COMMIT');return result;}catch(e){await db.query('ROLLBACK');if(['23505','23503','23001','40001','40P01'].includes(e.code))throw fail('Occupied endpoint, changed record or duplicate code; refresh before retrying.',409);throw e;}finally{db.release();}}
 async function readEnds(db,company){const result=await db.query(endpointSql+' ORDER BY f.code,s.position LIMIT 20001',[company]);if(result.rows.length>20000)throw fail('Too many cable ends to load safely',409);return result.rows;}
 async function withCords(db,company,links){
  const cords=links.filter(l=>l.kind==='patch-cord');if(!cords.length)return links;
  const rows=(await db.query(`SELECT link_id::text AS "linkId",code,name,fiber_type AS "fiberType",length_m::double precision AS "lengthM",connector_a AS "connectorA",connector_b AS "connectorB",face_a AS "faceA",face_b AS "faceB" FROM fiber_planner_patch_cords WHERE company_id=$1 AND link_id=ANY($2::uuid[])`,[company,cords.map(l=>l.id)])).rows;
  for(const l of cords){const row=rows.find(r=>r.linkId===l.id);if(!row)throw fail('Patch cord details unavailable. Reload connections.',409);const {linkId,faceA,faceB,...details}=row;l.patchCord={id:linkId,...details};l.a.panelFace=faceA;l.b.panelFace=faceB;}
  const lanes=(await db.query(`SELECT l.link_id::text AS "linkId",d.id::text,d.code,l.lane_a AS "laneA",l.lane_b AS "laneB",(SELECT count(*)::int FROM fiber_planner_duplex_lanes x WHERE x.duplex_id=d.id) AS "connectedLanes"
    FROM fiber_planner_duplex_lanes l JOIN fiber_planner_duplex_cords d ON d.id=l.duplex_id AND d.company_id=l.company_id WHERE l.company_id=$1 AND l.link_id=ANY($2::uuid[])`,[company,cords.map(l=>l.id)])).rows;
  for(const l of cords){const lane=lanes.find(r=>r.linkId===l.id);if(lane){const {linkId,...details}=lane;l.patchCord.duplex=details;}}
  return links;
 }
 async function readLinks(db,company,point){const r=await db.query(linkSql+(point?' AND l.point_id=$2':'')+' ORDER BY l.id,e.side LIMIT 40001',point?[company,point]:[company]);if(r.rows.length>40000)throw fail('Too many connections to load safely',409);return withCords(db,company,pack(r.rows));}
 async function readAdapters(db,company,point){
  const rows=(await db.query(`SELECT a.panel_id::text AS "panelId",a.port,a.connected,a.revision FROM fiber_planner_adapter_continuity a JOIN fiber_planner_panels p ON p.id=a.panel_id AND p.company_id=a.company_id WHERE a.company_id=$1`+(point?' AND p.point_id=$2':'')+' ORDER BY a.panel_id,a.port LIMIT 20001',point?[company,point]:[company])).rows;
  if(rows.length>20000)throw fail('Too many adapter records to load safely',409);return rows;
 }
 function current(e,all){return !e.cableId||sameEnd(e,all.get(endpointKey(e)));}
 function resolve(e,ends,panels,at){
  checked(e,['cableId','endSide','routeId','routeRevision','stepId','panelId','panelFace','panelRevision','first','last']);
  let result,max;
  if(e.panelId){if(e.cableId||!uuid(e.panelId))throw fail('Choose one endpoint');const p=panels.find(x=>x.id===e.panelId&&x.pointId===at);if(!p)throw fail('Panel not found',404);const face=e.panelFace===undefined?'unknown':e.panelFace;if(!panelFaces.includes(face))throw fail('Choose unknown, front or rear');result={panelId:p.id,panelFace:face};max=p.adapters*(p.duplex?2:1);}
  else{if(e.panelFace!==undefined)throw fail('Only a panel endpoint has a face');const x=ends.get(endpointKey(e));if(!x||x.pointId!==at)throw fail('Cable end is not at this point or its route is ambiguous',409);if(!sameEnd(e,x))throw fail('Cable route changed. Reload before connecting.',409);
   result={cableId:x.cableId,routeId:x.routeId,routeRevision:x.routeRevision,stepId:x.stepId,endSide:x.endSide};max=x.profile.total;}
  if(!int(e.first,1,max)||!int(e.last,1,max)||Math.abs(e.last-e.first)>=288)throw fail('Invalid core or port range (maximum 288 per operation)');
  const n=Math.abs(e.last-e.first)+1,dir=e.last>=e.first?1:-1;return Array.from({length:n},(_,i)=>({...result,[result.cableId?'core':'port']:e.first+i*dir}));
 }
 return async(req,res,url,user,args)=>{
  const match=url.pathname.match(/^\/api\/fiber-planner\/optical\/([^/]+)(?:\/(panels|links|batches|connections|patch-cords|adapters|cassettes|cassette-positions|midspan-cassette-positions|handoffs|midspan|midspan-splices|splitters|splitter-attachments|trace)(?:\/([^/]+))?)?$/);
  if(!match||!uuid(match[1]))throw fail('Point not found',404);
  const [,pointId,action,groupId]=match,method=req.method,body=['POST','PUT'].includes(method)?await readBody(req):null;
  const result=await txn(async db=>{
   const p=(await db.query('SELECT p.id::text,p.company_id AS "companyId",p.kind FROM fiber_planner_points p JOIN companies c ON c.id=p.company_id WHERE '+scope+' AND p.id=$3 FOR SHARE OF p',[...args,pointId])).rows[0];if(!p)throw fail('Point not found',404);
   const cid=p.companyId;
   // Serialize all optical writes in a company, then validate the exact route revision.
   if(method!=='GET')await db.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[cid]);
   if(action==='midspan')return midspanOperation(db,{method,body,id:groupId,pointId,cid,fail});
   if(action==='handoffs')return handoffOperation(db,{method,body,url,id:groupId,pointId,cid,args,scope,fail,editable:user.role==='admin'});
   if(['cassettes','cassette-positions','midspan-cassette-positions'].includes(action))return cassetteOperation(db,{method,action,id:groupId,body,url,companyId:cid,pointId,fail});
   const allRows=await readEnds(db,cid),all=new Map(allRows.map(e=>[endpointKey(e),e])),here=allRows.filter(e=>e.pointId===pointId);
   if(['splitters','splitter-attachments'].includes(action))return splitterOperation(db,{method,action,id:groupId,body,url,cid,pointId,here,fail});
   if(action==='midspan-splices')return midspanSpliceOperation(db,{method,body,id:groupId,pointId,cid,fail,here,mid:await readMidspan(db,cid,pointId,fail)});
   const panels=(await db.query(panelSql+(action==='trace'?'':' AND point_id=$2')+' ORDER BY code,id',action==='trace'?[cid]:[cid,pointId])).rows;
   if(method==='GET'&&!action){const rows=await companyHandoffs(db,cid);if(rows.length>2000)throw fail('Too many handoff records',409);return {companyId:cid,payload:{companyId:cid,ends:here,panels,canEdit:user.role==='admin',handoffs:localHandoffs(rows,cid,pointId,await allowedHandoffCompanies(db,scope,args),user.role==='admin'),links:(await readLinks(db,cid,pointId)).map(l=>({...l,stale:!current(l.a,all)||!current(l.b,all)}))}};}
   if(method==='GET'&&action==='adapters'&&!groupId)return {companyId:cid,payload:{adapters:await readAdapters(db,cid,pointId)}};
   if(method==='PUT'&&action==='adapters'&&uuid(groupId)){
    checked(body,['port','connected','revision','panelRevision']);
    const panel=(await db.query(panelSql+' AND point_id=$2 AND id=$3 FOR SHARE',[cid,pointId,groupId])).rows[0];
    if(!panel)throw fail('Panel not found',404);
    if(!int(body.port,1,panel.adapters*(panel.duplex?2:1))||typeof body.connected!=='boolean'||!int(body.revision,0,2147483646)||!int(body.panelRevision,1,2147483647))throw fail('Choose a numbered panel position, continuity and reviewed revisions');
    if(panel.revision!==body.panelRevision)throw fail('Panel changed. Reload connections and review again.',409);
    const before=(await db.query('SELECT connected,revision FROM fiber_planner_adapter_continuity WHERE panel_id=$1 AND port=$2 FOR UPDATE',[panel.id,body.port])).rows[0]||{connected:null,revision:0};
    if(before.revision!==body.revision)throw fail('Adapter continuity changed. Reload connections and review again.',409);
    if(before.connected===body.connected)throw fail('Adapter continuity is unchanged');
    const revision=before.revision+1;
    await db.query(`INSERT INTO fiber_planner_adapter_continuity(panel_id,company_id,port,connected,revision) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(panel_id,port) DO UPDATE SET connected=EXCLUDED.connected,revision=EXCLUDED.revision`,[panel.id,cid,body.port,body.connected,revision]);
    return {companyId:cid,payload:{panelId:panel.id,port:body.port,connected:body.connected,revision},operation:'adapter.continuity',auditDetails:{panelId:panel.id,port:body.port,before,after:{connected:body.connected,revision}}};
   }
   if(method==='POST'&&action==='panels'&&!groupId){checked(body,['code','name','adapters','duplex']);const code=text(body.code,64),name=text(body.name,120);if(!code||!name||!int(body.adapters,1,288)||typeof body.duplex!=='boolean')throw fail('Invalid panel details');const id=randomUUID();await db.query('INSERT INTO fiber_planner_panels(id,company_id,point_id,code,name,adapters,duplex) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,cid,pointId,code,name,body.adapters,body.duplex]);return {companyId:cid,payload:{id},status:201,operation:'panel.create'};}
   if(['PUT','DELETE'].includes(method)&&action==='panels'&&uuid(groupId)){
    const panel=(await db.query(panelSql+' AND point_id=$2 AND id=$3 FOR UPDATE',[cid,pointId,groupId])).rows[0];
    if(!panel)throw fail('Panel not found',404);
    let revision;
    if(method==='PUT'){checked(body,['code','name','revision']);revision=body.revision;}
    else{const q=url.searchParams;if([...q.keys()].some(k=>k!=='revision')||q.getAll('revision').length!==1)throw fail('Panel revision is required');revision=Number(q.get('revision'));}
    if(!int(revision,1,method==='PUT'?2147483646:2147483647))throw fail('Panel revision is required');
    if(panel.revision!==revision)throw fail('Panel changed. Reload connections before editing or deleting.',409);
    if(method==='PUT'){
     const code=text(body.code,64),name=text(body.name,120);if(!code||!name)throw fail('Enter a panel code and name');
     const updated=await db.query('UPDATE fiber_planner_panels SET code=$1,name=$2,revision=revision+1 WHERE id=$3 AND company_id=$4 AND revision=$5',[code,name,panel.id,cid,revision]);
     if(updated.rowCount!==1)throw fail('Panel changed. Reload connections before editing.',409);
     const after={...panel,code,name,revision:revision+1};
     return {companyId:cid,payload:{id:panel.id,revision:after.revision},operation:'panel.update',auditDetails:{before:panel,after}};
    }
    // Never delete attached ends, even when their route evidence is stale.
    // The FK also rejects a concurrent attachment committed after our snapshot.
    if((await db.query('SELECT 1 FROM fiber_planner_handoff_socket_claims WHERE panel_id=$1 AND handoff_id IS NOT NULL LIMIT 1',[panel.id])).rows.length)throw fail('Panel has a recorded handoff. Unlink it before deleting the panel.',409);
    if((await db.query('SELECT 1 FROM fiber_planner_midspan_panel_links WHERE panel_id=$1 LIMIT 1',[panel.id])).rows.length)throw fail('Panel has recorded intermediate terminations. Disconnect them before deleting the panel.',409);
    if((await db.query('SELECT 1 FROM fiber_planner_optical_ends WHERE panel_id=$1 LIMIT 1',[panel.id])).rows.length)throw fail('Panel has recorded connections. Review and disconnect them before deleting the panel.',409);
    if((await db.query('SELECT 1 FROM fiber_planner_adapter_continuity WHERE panel_id=$1 AND connected LIMIT 1',[panel.id])).rows.length)throw fail('Panel has recorded internal continuity. Review and disconnect it before deleting the panel.',409);
    // Only reviewed disconnected rows may be removed; the restrictive FK also
    // protects a connection created after this transaction's snapshot.
    await db.query('DELETE FROM fiber_planner_adapter_continuity WHERE panel_id=$1 AND NOT connected',[panel.id]);
    const deleted=await db.query('DELETE FROM fiber_planner_panels WHERE id=$1 AND company_id=$2 AND revision=$3',[panel.id,cid,revision]);
    if(deleted.rowCount!==1)throw fail('Panel changed. Reload connections before deleting.',409);
    return {companyId:cid,payload:{id:panel.id,deleted:1},operation:'panel.delete',auditDetails:{panel}};
   }
   if(method==='POST'&&action==='patch-cords'&&!groupId){
    let reviewed;
    try{reviewed=previewPatchCord({panels,links:await readLinks(db,cid,pointId)},body);}
    catch(e){throw fail('Patch cord: '+e.message+'. Reload connections and preview again.',['occupied','duplicate','revision'].includes(e.message)?409:e.message==='endpoint'?404:400);}
    const b=reviewed.payload;
    if((await db.query('SELECT 1 FROM fiber_planner_duplex_cords WHERE company_id=$1 AND code=$2',[cid,b.code.trim()])).rows.length)throw fail('Duplicate patch cord code',409);
    for(const id of [...new Set([b.a.panelId,b.b.panelId])].sort()){
     const locked=(await db.query('SELECT revision FROM fiber_planner_panels WHERE id=$1 AND company_id=$2 FOR SHARE',[id,cid])).rows[0];
     if(!locked||[b.a,b.b].some(e=>e.panelId===id&&e.panelRevision!==locked.revision))throw fail('Panel changed. Reload connections and preview again.',409);
    }
    const id=randomUUID(),group=randomUUID();
    await db.query("INSERT INTO fiber_planner_optical_links(id,group_id,company_id,point_id,kind) VALUES($1,$2,$3,$4,'patch-cord')",[id,group,cid,pointId]);
    await db.query('INSERT INTO fiber_planner_patch_cords(link_id,company_id,code,name,fiber_type,length_m,connector_a,connector_b,face_a,face_b) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,cid,b.code.trim(),b.name.trim(),b.fiberType,b.lengthM,b.connectorA,b.connectorB,b.a.panelFace,b.b.panelFace]);
    for(const [side,e] of [['a',b.a],['b',b.b]])await db.query('INSERT INTO fiber_planner_optical_ends(link_id,company_id,side,panel_id,port) VALUES($1,$2,$3,$4,$5)',[id,cid,side,e.panelId,e.port]);
    return{companyId:cid,payload:{id,groupId:group},status:201,operation:'patch-cord.create',auditDetails:{id,...b}};
   }
   if(method==='POST'&&['links','batches'].includes(action)&&!groupId){
    const batch=action==='batches';checked(body,batch?['connections']:['a','b']);
    const mappings=batch?body.connections:[body];
    if(!Array.isArray(mappings)||!mappings.length||mappings.length>288)throw fail('Choose 1–288 connections');
    for(const mapping of mappings){checked(mapping,batch?['a','b','replace','patchCord']:['a','b']);if(mapping.replace!==undefined&&(!uuid(mapping.replace?.id)||(mapping.replace.peer!==undefined&&!uuid(mapping.replace.peer?.id))))throw fail('Invalid saved connection reference');}
    const saved=batch?await readLinks(db,cid,pointId):[];let replacements;
    try{replacements=reviewSavedReplacements(saved,mappings);}catch(e){throw fail('Pair '+e.row+': '+e.message+'. Refresh and review the saved connection; nothing was saved.',['saved-changed','saved-duplicate','saved-duplex'].includes(e.message)?409:400);}
    const replacedDuplexIds=[...new Set([...replacements.values()].map(l=>l.patchCord?.duplex?.id).filter(Boolean))];
    const available=saved.filter(l=>!replacements.has(l.id)),prepared=[],used=new Set(available.flatMap(l=>[...endpointKeys(l.a,l.a.panelFace??l.panelFace),...endpointKeys(l.b,l.b.panelFace??l.panelFace)]));let count=0;
    // Validate the entire reviewed queue before inserting. Database uniqueness,
    // route/panel locks and the surrounding transaction also protect races.
    for(const [index,mapping] of mappings.entries()){
     try{
      const patch=mapping.patchCord!==undefined;let patchReview;
      if(patch){
       try{patchReview=reviewPatchMapping({panels,links:available},mapping);}
       catch(e){throw fail('Patch cord: '+e.message,['occupied','duplicate','revision'].includes(e.message)?409:e.message==='endpoint'?404:400);}
       if((await db.query('SELECT 1 FROM fiber_planner_duplex_cords WHERE company_id=$1 AND code=$2 AND NOT(id=ANY($3::uuid[]))',[cid,mapping.patchCord.code.trim(),replacedDuplexIds])).rows.length)throw fail('Duplicate patch cord code',409);
      }
      const a=patch?patchReview.rows.map(r=>r.a):resolve(mapping.a,all,panels,pointId),b=patch?patchReview.rows.map(r=>r.b):resolve(mapping.b,all,panels,pointId);
      if((!patch&&!a[0].cableId)||a.length!==b.length)throw fail('Choose a cable and equal-size ranges');
      if(a[0].cableId&&b[0].cableId===a[0].cableId)throw fail('Choose a different cable');
      count+=a.length;if(count>288)throw fail('Maximum 288 connections per save');
      for(const e of [a[0],b[0]].filter(e=>e.cableId).sort((a,b)=>a.routeId.localeCompare(b.routeId))){
       const r=(await db.query('SELECT revision FROM fiber_planner_routes WHERE id=$1 FOR SHARE',[e.routeId])).rows[0];if(!r||r.revision!==e.routeRevision)throw fail('Route changed. Reload before connecting.',409);
      }
      for(const e of [mapping.a,mapping.b].filter(e=>e.panelId&&(batch||e.panelRevision!==undefined)).sort((a,b)=>a.panelId.localeCompare(b.panelId))){
       if(!int(e.panelRevision,1,2147483647))throw fail('Panel revision is required');
       const p=(await db.query('SELECT revision FROM fiber_planner_panels WHERE id=$1 AND company_id=$2 FOR SHARE',[e.panelId,cid])).rows[0];
       if(!p||p.revision!==e.panelRevision)throw fail('Panel changed. Reload before connecting.',409);
      }
      for(const e of [...a,...b]){const keys=endpointKeys(e);if(keys.some(k=>used.has(k)))throw fail('Endpoint occupied or repeated in this save. No connections were saved.',409);keys.forEach(k=>used.add(k));}
      prepared.push({a,b,replace:mapping.replace,patchCord:mapping.patchCord,lanes:patchReview?.rows});
      for(let i=0;i<a.length;i++)available.push({a:a[i],b:b[i],patchCord:mapping.patchCord});
     }catch(e){if(batch&&e.status)e.message='Pair '+(index+1)+': '+e.message;throw e;}
    }
    // Release only reviewed old endpoints inside this transaction. A later
    // insert/constraint failure restores ALL old links, ends and placements.
    for(const [id,old] of replacements){
     // Cord rows also claim unique company codes. Remove all reviewed old
     // lanes together before creating new identities; rollback restores them.
     if(old.kind==='patch-cord'){
      const deleted=await db.query('DELETE FROM fiber_planner_optical_links WHERE id=$1 AND company_id=$2 AND point_id=$3',[id,cid,pointId]);
      if(deleted.rowCount!==1)throw fail('Saved cord changed. Reload before editing.',409);
     }else await db.query('DELETE FROM fiber_planner_optical_ends WHERE link_id=$1 AND company_id=$2',[id,cid]);
    }
    const group=randomUUID(),changes=[];
    for(const {a,b,replace,patchCord,lanes} of prepared){const kind=patchCord?'patch-cord':b[0].panelId?'termination':'splice',duplexId=patchCord?.mapping?randomUUID():null;
     if(duplexId)await db.query('INSERT INTO fiber_planner_duplex_cords(id,company_id,point_id,code) VALUES($1,$2,$3,$4)',[duplexId,cid,pointId,patchCord.code.trim()]);
     for(let i=0;i<a.length;i++){const id=randomUUID();await db.query('INSERT INTO fiber_planner_optical_links(id,group_id,company_id,point_id,kind) VALUES($1,$2,$3,$4,$5)',[id,group,cid,pointId,kind]);
      if(kind==='termination'&&b[i].panelFace!=='unknown')await db.query('INSERT INTO fiber_planner_termination_faces(link_id,company_id,face,revision) VALUES($1,$2,$3,1)',[id,cid,b[i].panelFace]);
      if(patchCord)await db.query('INSERT INTO fiber_planner_patch_cords(link_id,company_id,code,name,fiber_type,length_m,connector_a,connector_b,face_a,face_b) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,cid,patchCord.code.trim()+(duplexId?'/'+lanes[i].laneA:''),patchCord.name.trim(),patchCord.fiberType,patchCord.lengthM,patchCord.connectorA,patchCord.connectorB,a[i].panelFace,b[i].panelFace]);
      for(const [side,e] of [['a',a[i]],['b',b[i]]])await db.query('INSERT INTO fiber_planner_optical_ends(link_id,company_id,side,cable_id,route_id,step_id,route_revision,end_side,core,panel_id,port) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,cid,side,e.cableId||null,e.routeId||null,e.stepId||null,e.routeRevision||null,e.endSide||null,e.core||null,e.panelId||null,e.port||null]);
      if(duplexId)await db.query('INSERT INTO fiber_planner_duplex_lanes(duplex_id,company_id,lane_a,lane_b,link_id) VALUES($1,$2,$3,$4,$5)',[duplexId,cid,lanes[i].laneA,lanes[i].laneB,id]);
      if(replace){
       const oldId=replacementIds(replace)[i];
       if(!patchCord){
       // Preserve placement only for a splice-to-splice edit. An explicitly
       // reviewed conversion releases the old splice slot by cascading its
       // deleted link; a new splice starts without an assigned cassette slot.
       if(kind==='splice'&&replacements.get(oldId).kind==='splice')
        await db.query('UPDATE fiber_planner_splice_positions SET link_id=$1 WHERE link_id=$2 AND company_id=$3',[id,oldId,cid]);
       await db.query('DELETE FROM fiber_planner_optical_links WHERE id=$1 AND company_id=$2 AND point_id=$3',[oldId,cid,pointId]);
       }
       changes.push({before:replacements.get(oldId),kindChanged:replacements.get(oldId).kind!==kind,after:{id,a:a[i],b:b[i],kind,...(patchCord?{patchCord, laneA:lanes[i].laneA,laneB:lanes[i].laneB}: {})}});
      }
     }
    }
    return {companyId:cid,payload:{id:group,count,...(batch?{atomic:true,replaced:changes.map(c=>({oldId:c.before.id,id:c.after.id}))}:{})},status:201,operation:changes.length?'batch.edit':batch?'batch.create':'links.create',auditDetails:batch?{groupId:group,count,...(changes.length?{changes}:{})}:undefined};
   }
   if(method==='PUT'&&action==='connections'&&uuid(groupId)){
    checked(body,['panelFace','faceRevision']);
    if(!['unknown','front','rear'].includes(body.panelFace)||!int(body.faceRevision,0,2147483646))throw fail('Choose a valid termination face and revision');
    const connection=pack((await db.query(linkSql+' AND l.point_id=$2 AND l.id=$3 ORDER BY e.side',[cid,pointId,groupId])).rows)[0];
    if(!connection)throw fail('Connection not found',404);
    if(connection.kind!=='termination')throw fail('Only a panel termination has a front/rear face');
    if(connection.faceRevision!==body.faceRevision)throw fail('Termination face changed. Reload connections before editing.',409);
    const revision=connection.faceRevision+1;
    await db.query(`INSERT INTO fiber_planner_termination_faces(link_id,company_id,face,revision) VALUES($1,$2,$3,$4)
      ON CONFLICT(link_id) DO UPDATE SET face=EXCLUDED.face,revision=EXCLUDED.revision`,[groupId,cid,body.panelFace,revision]);
    return {companyId:cid,payload:{id:groupId,panelFace:body.panelFace,faceRevision:revision},operation:'termination.face',auditDetails:{connection,before:connection.panelFace,after:body.panelFace,faceRevision:revision}};
   }
   if(method==='DELETE'&&action==='connections'&&uuid(groupId)){
    // Link IDs are immutable: a stale request cannot remove a replacement link
    // or the other connections originally created in the same group.
    const rows=(await db.query(linkSql+' AND l.point_id=$2 AND l.id=$3 ORDER BY e.side',[cid,pointId,groupId])).rows;
    const connection=(await withCords(db,cid,pack(rows)))[0];if(!connection)throw fail('Connection not found. Reload before retrying.',404);
    const deleted=await db.query('DELETE FROM fiber_planner_optical_links WHERE company_id=$1 AND point_id=$2 AND id=$3',[cid,pointId,groupId]);
    if(deleted.rowCount!==1)throw fail('Connection changed. Reload before retrying.',409);
    return {companyId:cid,payload:{id:groupId,deleted:1},operation:'connection.delete',auditDetails:{connection}};
   }
   if(method==='DELETE'&&action==='links'&&uuid(groupId)){const deleted=await db.query('DELETE FROM fiber_planner_optical_links WHERE company_id=$1 AND point_id=$2 AND group_id=$3',[cid,pointId,groupId]);if(!deleted.rowCount)throw fail('Connection group not found',404);return {companyId:cid,payload:{deleted:deleted.rowCount},operation:'links.delete'};}
   if(method==='GET'&&action==='trace'&&!groupId){
    const q=url.searchParams,panelStart=q.has('panelId'),cutStart=q.has('cutId');
    const keys=panelStart?['panelId','port','face','direction']:cutStart?['cutId','cutSide']:['cableId','endSide','core'];
    if([...q.keys()].some(k=>!keys.includes(k)||q.getAll(k).length!==1))throw fail('Choose one trace origin');
    if(q.has('face')&&!['front','rear'].includes(q.get('face')))throw fail('Choose front or rear for the trace');
    const direction=q.get('direction')||'external';
    if(q.has('direction')&&!['external','internal'].includes(q.get('direction')))throw fail('Choose external attachment or internal adapter');
    if(direction==='internal'&&!q.has('face'))throw fail('Choose front or rear for internal tracing');
    const panel=panelStart&&panels.find(x=>x.id===q.get('panelId')&&x.pointId===pointId);
    if(panelStart&&!panel)throw fail('Panel not found',404);
    let cutOrigin=null;
    if(cutStart){
     if(!uuid(q.get('cutId'))||!['before','after'].includes(q.get('cutSide')))throw fail('Choose an exact intermediate cut side');
     const cut=(await readMidspan(db,cid,pointId,fail)).cuts.find(c=>c.id===q.get('cutId'));
     if(!cut)throw fail('Recorded cut not found',404);if(cut.stale)throw fail('Intermediate cut requires route review',409);
     cutOrigin={...cut,cutId:cut.id,cutSide:q.get('cutSide')};
    }
    const start=panelStart||cutStart?null:here.find(e=>e.cableId===q.get('cableId')&&e.endSide===q.get('endSide'));
    const n=Number(q.get(panelStart?'port':'core'));
    if(!cutStart&&!int(n,1,panelStart?panel.adapters*(panel.duplex?2:1):start?.profile.total))throw fail('Choose a valid cable core or panel port');
    const graph=await handoffGraph(db,cid,await allowedHandoffCompanies(db,scope,args),fail);
    const cuts=new Map(),links=[],adapters=[],midspanSplices=[],splitters=[],splitterAttachments=[],tracePanels=[...panels],endCompanies=new Map(allRows.map(e=>[e.cableId,cid]));
    for(const company of graph.companies){
     if(company!==cid){
      for(const e of await readEnds(db,company)){all.set(endpointKey(e),e);endCompanies.set(e.cableId,company);}
      tracePanels.push(...(await db.query(panelSql+' ORDER BY code,id',[company])).rows);
     }
     await augmentCutIndex(db,company,cuts,fail);midspanSplices.push(...await readMidspanSplices(db,company,null,fail));
     const split=await readSplitters(db,company,null,fail);splitters.push(...split.splitters);splitterAttachments.push(...split.attachments);
     const companyLinks=await readLinks(db,company);
     const placements=(await db.query(`SELECT s.link_id::text AS "linkId",s.position,c.id::text,c.code,c.name FROM fiber_planner_splice_positions s JOIN fiber_planner_cassettes c ON c.id=s.cassette_id AND c.company_id=s.company_id AND c.point_id=s.point_id WHERE s.company_id=$1`,[company])).rows;
     const byLink=new Map(placements.map(p=>[p.linkId,p]));for(const l of companyLinks){const p=byLink.get(l.id);if(p)l.cassette={id:p.id,code:p.code,name:p.name,position:p.position};}
     links.push(...companyLinks);adapters.push(...await readAdapters(db,company));
    }
    const walk=opticalWalker({ends:all,panels:tracePanels,links,adapters,current:e=>current(e,all),handoffAt:graph.find,midspanSplices,splitters,splitterAttachments,currentCut:e=>{
     const route=all.get(endpointKey({cableId:e.cableId,endSide:'start'}));
     return !!route&&route.routeId===e.routeId&&route.routeRevision===e.routeRevision&&cuts.get(JSON.stringify([e.cableId,e.core]))?.some(c=>c.id===e.cutId&&c.stepId===e.stepId&&c.pointId===e.pointId);
    },cableHop:async(end,core,origin)=>{
     const t=buildLayout({cableId:end.cableId,...end.profile}).find(t=>t.cores.some(c=>c.number===core)),c=t?.cores.find(c=>c.number===core);
     const steps=(await db.query('SELECT s.id::text AS "stepId",s.point_id::text AS "pointId",p.code,p.name FROM fiber_planner_route_steps s JOIN fiber_planner_points p ON p.id=s.point_id WHERE s.route_id=$1 ORDER BY s.position',[end.routeId])).rows;if(end.endSide==='end')steps.reverse();
     const path=cutCablePath(cuts,end,core,steps,origin);
     return {kind:'cable',cableId:end.cableId,code:end.code,name:end.name,routeId:end.routeId,routeRevision:end.routeRevision,core,tube:t?.number,tubeColor:t?.color,coreColor:c?.color,...path,measurements:await traceMeasurements(db,endCompanies.get(end.cableId),end,path.steps)};
    }});
    // Only maps belonging to this authorized optical company can be offered.
    // Shared placement is navigation, never an optical connection.
    const traceMaps=async(payload)=>{
     const ids=[...new Set([pointId,...payload.directions.flatMap(d=>d.hops.filter(h=>h.kind==='cable').flatMap(h=>h.steps.map(s=>s.pointId)))])];
     const maps=(await db.query(`SELECT m.id::text AS id,m.code,m.name,array_agg(DISTINCT p.point_id::text ORDER BY p.point_id::text) AS "pointIds"
      FROM fiber_planner_maps m JOIN fiber_planner_placements p ON p.map_id=m.id AND p.company_id=m.company_id
      WHERE m.company_id=$1 AND p.point_id=ANY($2::uuid[]) GROUP BY m.id,m.code,m.name ORDER BY m.code,m.id LIMIT 251`,[cid,ids])).rows;
     // Only current, authorized trace point identities are queried. No unrelated
     // geographic coordinates, company list, or external provider lookup.
     const geoPositions=(await db.query(`SELECT p.id::text AS id,p.code,p.name,g.latitude,g.longitude
      FROM fiber_planner_geo_points g JOIN fiber_planner_points p ON p.id=g.point_id AND p.company_id=g.company_id
      WHERE g.company_id=$1 AND g.point_id=ANY($2::uuid[]) ORDER BY p.id`,[cid,ids])).rows;
     return {...payload,companyId:cid,containsSplitter:payload.directions.some(d=>d.hops.some(h=>h.kind==='splitter')),containsHandoff:payload.directions.some(d=>d.hops.some(h=>h.kind==='handoff')),mapChoices:maps.slice(0,250),mapsTruncated:maps.length>250,geoPositions};
    };
    if(panelStart){
     const matches=(e,l)=>e.panelId===panel.id&&e.port===n&&(!q.has('face')||socketFaces(e.panelFace??l.panelFace).includes(q.get('face')));
     const candidates=[...links,...midspanSplices].filter(l=>[l.a,l.b].some(e=>matches(e,l)));
     if(candidates.length>1)throw fail('Both faces have connections. Choose front or rear to trace.',409);
     const link=candidates[0],local=link&&[link.a,link.b].find(e=>matches(e,link));
     if(link?.kind==='patch-cord'&&!q.has('face')&&[link.a,link.b].every(e=>e.panelId===panel.id&&e.port===n))throw fail('Both faces have connections. Choose front or rear to trace.',409);
     const origin=panelHop(panel,n,direction==='internal'?q.get('face'):local?.panelFace||link?.panelFace||q.get('face')||'unknown');
     const paths=await walk.paths({panelId:panel.id,port:n,face:origin.face},direction,[origin]);
     return {companyId:cid,payload:await traceMaps({origin,direction,directions:paths})};
    }
    if(cutOrigin)return {companyId:cid,payload:await traceMaps({directions:[...await walk.paths(cutOrigin,'cable'),...await walk.paths(cutOrigin,'external')]})};
    return {companyId:cid,payload:await traceMaps({directions:[...await walk.paths({...start,core:n},'cable'),...await walk.paths({...start,core:n},'external')]})};
   }
   throw fail('Optical operation not found',404);
  });
  if(result.operation)await audit(user,'fiber-planner.optical.'+result.operation,'fiber_planner_point',pointId,{companyId:result.companyId,...(result.operation?.startsWith('handoff.')?{detail:result.auditDetails||{}}:result.auditDetails||{})});
  if(result.operation?.startsWith('handoff.'))broadcast?.({type:'fiber-handoff'});
  res.setHeader?.('Cache-Control','no-store');
  return json(res,result.status||200,result.payload);
 };
}
