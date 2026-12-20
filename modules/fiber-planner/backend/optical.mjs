import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';
import {buildLayout} from '../public/engine.mjs';
import {panelFaces,socketFaces} from '../public/panel-sockets.mjs';
import {previewPatchCord} from '../public/patch-cord.mjs';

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
function coreKey(e){return JSON.stringify([e.cableId,e.endSide,e.core]);}
function sameEnd(a,b){return !!b&&a.routeId===b.routeId&&a.routeRevision===b.routeRevision&&a.stepId===b.stepId;}
function pack(rows){const links=new Map();for(const r of rows){let l=links.get(r.id);if(!l){l={id:r.id,groupId:r.groupId,pointId:r.pointId,kind:r.kind,panelFace:r.panelFace,faceRevision:r.faceRevision};links.set(r.id,l);}l[r.side]={cableId:r.cableId,routeId:r.routeId,routeRevision:r.routeRevision,stepId:r.stepId,endSide:r.endSide,core:r.core,panelId:r.panelId,port:r.port};}return [...links.values()];}
export function createOpticalHandler({pool,json,readBody,audit},{scope,fail}){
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
  return links;
 }
 async function readLinks(db,company,point){const r=await db.query(linkSql+(point?' AND l.point_id=$2':'')+' ORDER BY l.id,e.side LIMIT 40001',point?[company,point]:[company]);if(r.rows.length>40000)throw fail('Too many connections to load safely',409);return withCords(db,company,pack(r.rows));}
 function current(e,all){return !e.cableId||sameEnd(e,all.get(endpointKey(e)));}
 function resolve(e,ends,panels,at){
  checked(e,['cableId','endSide','routeId','routeRevision','stepId','panelId','panelFace','first','last']);
  let result,max;
  if(e.panelId){if(e.cableId||!uuid(e.panelId))throw fail('Choose one endpoint');const p=panels.find(x=>x.id===e.panelId&&x.pointId===at);if(!p)throw fail('Panel not found',404);const face=e.panelFace===undefined?'unknown':e.panelFace;if(!panelFaces.includes(face))throw fail('Choose unknown, front or rear');result={panelId:p.id,panelFace:face};max=p.adapters*(p.duplex?2:1);}
  else{if(e.panelFace!==undefined)throw fail('Only a panel endpoint has a face');const x=ends.get(endpointKey(e));if(!x||x.pointId!==at)throw fail('Cable end is not at this point or its route is ambiguous',409);if(!sameEnd(e,x))throw fail('Cable route changed. Reload before connecting.',409);
   result={cableId:x.cableId,routeId:x.routeId,routeRevision:x.routeRevision,stepId:x.stepId,endSide:x.endSide};max=x.profile.total;}
  if(!int(e.first,1,max)||!int(e.last,1,max)||Math.abs(e.last-e.first)>=288)throw fail('Invalid core or port range (maximum 288 per operation)');
  const n=Math.abs(e.last-e.first)+1,dir=e.last>=e.first?1:-1;return Array.from({length:n},(_,i)=>({...result,[result.cableId?'core':'port']:e.first+i*dir}));
 }
 return async(req,res,url,user,args)=>{
  const match=url.pathname.match(/^\/api\/fiber-planner\/optical\/([^/]+)(?:\/(panels|links|connections|patch-cords|trace)(?:\/([^/]+))?)?$/);
  if(!match||!uuid(match[1]))throw fail('Point not found',404);
  const [,pointId,action,groupId]=match,method=req.method,body=['POST','PUT'].includes(method)?await readBody(req):null;
  const result=await txn(async db=>{
   const p=(await db.query('SELECT p.id::text,p.company_id AS "companyId",p.kind FROM fiber_planner_points p JOIN companies c ON c.id=p.company_id WHERE '+scope+' AND p.id=$3 FOR SHARE OF p',[...args,pointId])).rows[0];if(!p)throw fail('Point not found',404);
   const cid=p.companyId;
   // Serialize all optical writes in a company, then validate the exact route revision.
   if(method!=='GET')await db.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[cid]);
   const allRows=await readEnds(db,cid),all=new Map(allRows.map(e=>[endpointKey(e),e])),here=allRows.filter(e=>e.pointId===pointId);
   const panels=(await db.query(panelSql+(action==='trace'?'':' AND point_id=$2')+' ORDER BY code,id',action==='trace'?[cid]:[cid,pointId])).rows;
   if(method==='GET'&&!action)return {companyId:cid,payload:{ends:here,panels,canEdit:user.role==='admin',links:(await readLinks(db,cid,pointId)).map(l=>({...l,stale:!current(l.a,all)||!current(l.b,all)}))}};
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
    if((await db.query('SELECT 1 FROM fiber_planner_optical_ends WHERE panel_id=$1 LIMIT 1',[panel.id])).rows.length)throw fail('Panel has recorded connections. Review and disconnect them before deleting the panel.',409);
    const deleted=await db.query('DELETE FROM fiber_planner_panels WHERE id=$1 AND company_id=$2 AND revision=$3',[panel.id,cid,revision]);
    if(deleted.rowCount!==1)throw fail('Panel changed. Reload connections before deleting.',409);
    return {companyId:cid,payload:{id:panel.id,deleted:1},operation:'panel.delete',auditDetails:{panel}};
   }
   if(method==='POST'&&action==='patch-cords'&&!groupId){
    let reviewed;
    try{reviewed=previewPatchCord({panels,links:await readLinks(db,cid,pointId)},body);}
    catch(e){throw fail('Patch cord: '+e.message+'. Reload connections and preview again.',['occupied','duplicate','revision'].includes(e.message)?409:e.message==='endpoint'?404:400);}
    const b=reviewed.payload;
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
   if(method==='POST'&&action==='links'&&!groupId){
    checked(body,['a','b']);const a=resolve(body.a,all,panels,pointId),b=resolve(body.b,all,panels,pointId);
    if(!a[0].cableId||a.length!==b.length)throw fail('Choose a cable and equal-size ranges');
    if(b[0].cableId===a[0].cableId)throw fail('Choose a different cable');
    // Lock all referenced routes; reject revisions that changed before locking.
    for(const e of [a[0],b[0]].filter(e=>e.cableId).sort((a,b)=>a.routeId.localeCompare(b.routeId))){
     const r=(await db.query('SELECT revision FROM fiber_planner_routes WHERE id=$1 FOR SHARE',[e.routeId])).rows[0];if(!r||r.revision!==e.routeRevision)throw fail('Route changed. Reload before connecting.',409);
    }
    const group=randomUUID(),kind=b[0].panelId?'termination':'splice';
    for(let i=0;i<a.length;i++){const id=randomUUID();await db.query('INSERT INTO fiber_planner_optical_links(id,group_id,company_id,point_id,kind) VALUES($1,$2,$3,$4,$5)',[id,group,cid,pointId,kind]);
     if(kind==='termination'&&b[i].panelFace!=='unknown')await db.query('INSERT INTO fiber_planner_termination_faces(link_id,company_id,face,revision) VALUES($1,$2,$3,1)',[id,cid,b[i].panelFace]);
     for(const [side,e] of [['a',a[i]],['b',b[i]]])await db.query('INSERT INTO fiber_planner_optical_ends(link_id,company_id,side,cable_id,route_id,step_id,route_revision,end_side,core,panel_id,port) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,cid,side,e.cableId||null,e.routeId||null,e.stepId||null,e.routeRevision||null,e.endSide||null,e.core||null,e.panelId||null,e.port||null]);}
    return {companyId:cid,payload:{id:group,count:a.length},status:201,operation:'links.create'};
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
    const q=url.searchParams,panelStart=q.has('panelId');
    const keys=panelStart?['panelId','port','face']:['cableId','endSide','core'];
    if([...q.keys()].some(k=>!keys.includes(k)||q.getAll(k).length!==1))throw fail('Choose one trace origin');
    if(q.has('face')&&!['front','rear'].includes(q.get('face')))throw fail('Choose front or rear for the trace');
    const panel=panelStart&&panels.find(x=>x.id===q.get('panelId')&&x.pointId===pointId);
    if(panelStart&&!panel)throw fail('Panel not found',404);
    const start=panelStart?null:here.find(e=>e.cableId===q.get('cableId')&&e.endSide===q.get('endSide'));
    const n=Number(q.get(panelStart?'port':'core'));
    if(!int(n,1,panelStart?panel.adapters*(panel.duplex?2:1):start?.profile.total))throw fail('Choose a valid cable core or panel port');
    const links=await readLinks(db,cid),byCore=new Map();for(const l of links)for(const e of [l.a,l.b])if(e.cableId)byCore.set(coreKey(e),l);
    const panelById=new Map(panels.map(p=>[p.id,p]));
    const panelHop=(p,port,face='unknown')=>({kind:'panel',face,panelId:p.id,pointId:p.pointId,code:p.code,name:p.name,port,adapter:p.duplex?Math.ceil(port/2):port,position:p.duplex?(port%2?'upper':'lower'):'single'});
    async function walk(initial,followLocal){
     let e={...initial};const visited=new Set(),hops=[];let reason='unconnected';
     for(let i=0;i<200;i++){
      const key=coreKey(e);if(visited.has(key)){reason='loop';break;}visited.add(key);
      if(!followLocal){
       const end=all.get(endpointKey(e)),other=end&&all.get(endpointKey({...e,endSide:e.endSide==='start'?'end':'start'}));if(!end||!other){reason='route-unavailable';break;}
       const t=buildLayout({cableId:end.cableId,...end.profile}).find(t=>t.cores.some(c=>c.number===e.core)),c=t?.cores.find(c=>c.number===e.core);
       const steps=(await db.query('SELECT s.point_id::text AS "pointId",p.code,p.name FROM fiber_planner_route_steps s JOIN fiber_planner_points p ON p.id=s.point_id WHERE s.route_id=$1 ORDER BY s.position',[end.routeId])).rows;if(e.endSide==='end')steps.reverse();
       hops.push({kind:'cable',cableId:end.cableId,code:end.code,name:end.name,routeId:end.routeId,core:e.core,tube:t?.number,tubeColor:t?.color,coreColor:c?.color,steps});e={...other,core:e.core};
       const oppositeKey=coreKey(e);if(visited.has(oppositeKey)){reason='loop';break;}visited.add(oppositeKey);
      }
      const l=byCore.get(coreKey(e));if(!l){reason='unconnected';break;}if(!current(l.a,all)||!current(l.b,all)){reason='route-changed';break;}
      const other=coreKey(l.a)===coreKey(e)?l.b:l.a;
      if(other.panelId){const p=panelById.get(other.panelId);if(!p){reason='panel-unavailable';break;}hops.push(panelHop(p,other.port,l.panelFace));reason='panel';break;}
      hops.push({kind:'splice',pointId:l.pointId,fromCore:e.core,toCore:other.core});e=other;followLocal=false;reason='limit';
     }return {hops,reason};
    }
    if(panelStart){
     const matches=(e,l)=>e.panelId===panel.id&&e.port===n&&(!q.has('face')||socketFaces(e.panelFace??l.panelFace).includes(q.get('face')));
     const candidates=links.filter(l=>[l.a,l.b].some(e=>matches(e,l)));
     if(candidates.length>1)throw fail('Both faces have connections. Choose front or rear to trace.',409);
     const link=candidates[0],local=link&&[link.a,link.b].find(e=>matches(e,link));
     if(link?.kind==='patch-cord'&&!q.has('face')&&[link.a,link.b].every(e=>e.panelId===panel.id&&e.port===n))throw fail('Both faces have connections. Choose front or rear to trace.',409);
     const origin=panelHop(panel,n,local?.panelFace||link?.panelFace||q.get('face')||'unknown');
     let path={hops:[],reason:'unconnected'};
     // Follow only the recorded external attachment; no adapter pass-through.
     if(link){
      if(link.kind==='patch-cord'){
       const other=local===link.a?link.b:link.a,p=panelById.get(other.panelId),forward=local===link.a;
       if(!p)path.reason='panel-unavailable';
       else path={hops:[{kind:'patch-cord',...link.patchCord,fromConnector:forward?link.patchCord.connectorA:link.patchCord.connectorB,toConnector:forward?link.patchCord.connectorB:link.patchCord.connectorA},panelHop(p,other.port,other.panelFace)],reason:'panel'};
      }
      else if(!current(link.a,all)||!current(link.b,all))path.reason='route-changed';
      else path=await walk(link.a.cableId?link.a:link.b,false);
     }
     return {companyId:cid,payload:{origin,directions:[{...path,hops:[origin,...path.hops]}]}};
    }
    return {companyId:cid,payload:{directions:[await walk({...start,core:n},false),await walk({...start,core:n},true)]}};
   }
   throw fail('Optical operation not found',404);
  });
  if(result.operation)await audit(user,'fiber-planner.optical.'+result.operation,'fiber_planner_point',pointId,{companyId:result.companyId,...(result.auditDetails||{})});
  return json(res,result.status||200,result.payload);
 };
}
