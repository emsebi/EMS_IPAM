import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,readdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {connectionVersion,replacementReference} from '../../modules/fiber-planner/public/connection-replacement.mjs';
const moduleDir=fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url));
function embedded(){const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return{...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};return{query,connect:async()=>({query,release(){}}),end:()=>db.close()};}

test('Migration 015 adds duplex grouping without rewriting simplex identities, socket claims or prior ledger',async()=>{
 const pool=embedded(),dir=await mkdtemp(join(tmpdir(),'fiber-duplex-upgrade-'));
 try{
  await mkdir(join(dir,'migrations'));for(const name of await readdir(join(moduleDir,'migrations')))if(name.endsWith('.sql')&&!name.startsWith('015-'))await copyFile(join(moduleDir,'migrations',name),join(dir,'migrations',name));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir}])).failed,[]);
  const [point,panel1,panel2,link,group]=Array.from({length:5},()=>randomUUID());
  await pool.query("INSERT INTO companies(id,name) VALUES('duplex-upgrade','Synthetic upgrade')");
  await pool.query("INSERT INTO fiber_planner_points(id,company_id,code,name,kind,status) VALUES($1,'duplex-upgrade','R','Rack','rack','planned')",[point]);
  for(const [id,code] of [[panel1,'P1'],[panel2,'P2']])await pool.query("INSERT INTO fiber_planner_panels(id,company_id,point_id,code,name,adapters,duplex) VALUES($1,'duplex-upgrade',$2,$3,$3,2,true)",[id,point,code]);
  await pool.query("INSERT INTO fiber_planner_optical_links(id,group_id,company_id,point_id,kind) VALUES($1,$2,'duplex-upgrade',$3,'patch-cord')",[link,group,point]);
  await pool.query("INSERT INTO fiber_planner_patch_cords(link_id,company_id,code,name,fiber_type,length_m,connector_a,connector_b,face_a,face_b) VALUES($1,'duplex-upgrade','OLD','Original simplex','SM',NULL,'LC/UPC','LC/UPC','front','rear')",[link]);
  for(const [side,panel] of [['a',panel1],['b',panel2]])await pool.query("INSERT INTO fiber_planner_optical_ends(link_id,company_id,side,panel_id,port) VALUES($1,'duplex-upgrade',$2,$3,1)",[link,side,panel]);
  const snapshot=async()=>{const r={};for(const table of ['points','panels','optical_links','optical_ends','patch_cords','panel_sockets'])r[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+' ORDER BY 1,2')).rows;return r;};
  const before=await snapshot(),ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[{moduleId:'fiber-planner',version:'015-duplex-patch-cords'}]});assert.deepEqual(await snapshot(),before);
  assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version<>'015-duplex-patch-cords' ORDER BY module_id,version")).rows,ledger);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_duplex_cords')).rows[0].n,0);assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{applied:[],failed:[]});
 }finally{await pool.end();await rm(dir,{recursive:true,force:true});}
});

test('Visual patch A/B batch persists atomically with cable edits and protects scoped socket claims',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[];
 const admin={id:'patch-batch-admin',role:'admin'},viewer={id:'patch-batch-viewer',role:'viewer'},deny=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const snapshot=async()=>{const result={};for(const table of ['cables','routes','route_steps','panels','optical_links','optical_ends','termination_faces','panel_sockets','patch_cords','duplex_cords','duplex_lanes'])result[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+' ORDER BY 1,2')).rows;return result;};
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);
  await pool.query("INSERT INTO companies(id,name) VALUES('batch-a','Synthetic patch batch'),('batch-b','Independent scope')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('patch-batch-viewer','patch-batch-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('patch-batch-viewer','batch-a')");
  const points=[];for(const [companyId,code] of [['batch-a','START'],['batch-a','RACK'],['batch-a','OTHER'],['batch-b','FOREIGN']])points.push((await call('POST','/points?companyId='+companyId,{code,name:code,kind:'rack',status:'planned',location:'',notes:''})).item);
  const path='/optical/'+points[1].id,panels=[];for(const code of ['PP-A','PP-B'])panels.push(await call('POST',path+'/panels',{code,name:'Same panel name',adapters:12,duplex:true}));
  const cable=(await call('POST','/cables?companyId=batch-a',{code:'F72',name:'Synthetic cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(6).fill(12)})).item;
  await call('POST','/routes?companyId=batch-a',{code:'R72',name:'Route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,2).map(p=>({pointId:p.id})),cableIds:[cable.id]});
  const end=(await call('GET',path)).ends[0],source=n=>({...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]])),first:n,last:n});
  const socket=(id,port,panelFace='front')=>({panelId:id,panelFace,panelRevision:1,first:port,last:port});
  const termination=(core,port,face='rear')=>({a:source(core),b:socket(panels[0].id,port,face)});
  const cord=(code='PC-1',port=1)=>({a:socket(panels[0].id,port),b:socket(panels[1].id,port+1,'rear'),patchCord:{code,name:'Same cord name',fiberType:'SM',lengthM:2.5,connectorA:'SC/UPC',connectorB:'LC/APC'}});
  const batch=(connections,user=admin)=>call('POST',path+'/batches',{connections},user),read=()=>call('GET',path);
  await batch([termination(1,1)]);const old=(await read()).links[0];
  const edit={...termination(1,2),replace:{id:old.id,expected:connectionVersion(old)}};
  await t.test('One save persists explicit A/B plus a saved edit and another termination; reload and trace preserve identities',async()=>{
   const r=await batch([edit,cord(),termination(2,1)]);assert.equal(r.atomic,true);assert.equal(r.count,3);assert.equal(r.replaced[0].oldId,old.id);
   const data=await read(),patch=data.links.find(l=>l.kind==='patch-cord');assert.equal(data.links.length,3);assert.ok(!data.links.some(l=>l.id===old.id));assert.equal(data.links.find(l=>l.a.core===1).b.port,2);assert.equal(data.links.find(l=>l.a.core===2).b.port,1);
   assert.equal(patch.a.panelId,panels[0].id);assert.equal(patch.a.panelFace,'front');assert.equal(patch.b.panelId,panels[1].id);assert.equal(patch.b.panelFace,'rear');assert.equal(patch.patchCord.connectorA,'SC/UPC');assert.equal(patch.patchCord.connectorB,'LC/APC');assert.equal(patch.patchCord.lengthM,2.5);
   const before=await snapshot();for(const [from,to,connectors] of [[patch.a,patch.b,['SC/UPC','LC/APC']],[patch.b,patch.a,['LC/APC','SC/UPC']]]){
    const r=await call('GET',path+'/trace?'+new URLSearchParams({panelId:from.panelId,port:from.port,face:from.panelFace}),null,viewer),h=r.directions[0].hops;
    assert.deepEqual(h.map(h=>h.kind),['panel','patch-cord','panel']);assert.equal(h[2].panelId,to.panelId);assert.equal(h[2].port,to.port);assert.deepEqual([h[1].fromConnector,h[1].toConnector],connectors);assert.equal(r.directions[0].reason,'panel');
   }assert.deepEqual(await snapshot(),before);assert.ok(audits.some(a=>a[1]==='fiber-planner.optical.batch.edit'));
  });
  await t.test('Saved simplex retains code, rejects occupied destination and supports reverse trace after atomic replacement',async()=>{
   const original=(await read()).links.find(l=>l.patchCord?.code==='PC-1'),replace=replacementReference((await read()).links,original);
   const payload={...cord(),b:socket(panels[1].id,4,'rear'),patchCord:{...cord().patchCord,lengthM:3.5},replace};
   await batch([{a:source(6),b:socket(panels[1].id,4,'rear')}]);const b=(await read()).links.find(l=>l.a.core===6),before=await snapshot();
   await assert.rejects(batch([payload]),{status:409});assert.deepEqual(await snapshot(),before);
   await call('DELETE',path+'/connections/'+b.id);
   const r=await batch([payload]);assert.equal(r.count,1);assert.equal(r.replaced[0].oldId,original.id);
   const saved=(await read()).links.find(l=>l.patchCord?.code==='PC-1');assert.notEqual(saved.id,original.id);assert.equal(saved.b.port,4);assert.equal(saved.patchCord.lengthM,3.5);
   const trace=await call('GET',path+'/trace?'+new URLSearchParams({panelId:saved.b.panelId,port:saved.b.port,face:saved.b.panelFace}),null,viewer);
   assert.equal(trace.directions[0].hops.at(-1).port,saved.a.port);
   const prior=await snapshot();await assert.rejects(batch([payload]),{status:409});assert.deepEqual(await snapshot(),prior);
   // Restore the earlier test fixture port for subsequent conflict cases.
   await batch([{...cord(),replace:replacementReference((await read()).links,saved)}]);
  });
  await t.test('Conflict in either order, duplicate code, invalid shape and stale panel preserve the entire batch',async()=>{
   const data=await read(),original=data.links.find(l=>l.a.core===1),replacement={...termination(1,3),replace:{id:original.id,expected:connectionVersion(original)}};
   const before=await snapshot();
   for(const connections of [[replacement,cord('BLOCK')],[cord('NEW',4),termination(3,4,'front')],[termination(3,4,'front'),cord('NEW',4)],[cord('PC-1',4)],[cord(' DRAFT ',4),cord('DRAFT',6)]])await assert.rejects(batch(connections),{status:409});
   for(const change of [{a:{...cord('X',4).a,last:5}},{a:source(3)},{b:{...cord('X',4).b,panelFace:'unknown'}},{patchCord:{...cord().patchCord,code:'X',tube:1}},{replace:{id:original.id,expected:connectionVersion(original)}}])await assert.rejects(batch([{...cord('X',4),...change}]),{status:400});
   await assert.rejects(batch([{...cord('STALE',4),b:{...cord('STALE',4).b,panelRevision:2}}]),{status:409});
   assert.deepEqual(await snapshot(),before);
  });
  await t.test('A late unique-code conflict at another point rolls back a prior replacement and every socket claim',async()=>{
   const otherPath='/optical/'+points[2].id,otherPanels=[];for(const code of ['X','Y'])otherPanels.push(await call('POST',otherPath+'/panels',{code,name:code,adapters:1,duplex:false}));
   const hiddenCord=cord('OTHER-POINT',4);hiddenCord.a=socket(otherPanels[0].id,1);hiddenCord.b=socket(otherPanels[1].id,1);
   await call('POST',otherPath+'/batches',{connections:[hiddenCord]});const current=(await read()).links.find(l=>l.a.core===1),before=await snapshot();
   await assert.rejects(batch([{...termination(1,3),replace:{id:current.id,expected:connectionVersion(current)}},cord('OTHER-POINT',4)]),{status:409});assert.deepEqual(await snapshot(),before);
  });
  await t.test('Viewer, denied module, wrong point and foreign scope cannot write or reveal another company',async()=>{
   const before=await snapshot();await assert.rejects(batch([cord('VIEW',6)],viewer),{status:403});await assert.rejects(batch([cord('BLOCK',6)],{...admin,blocked:true}),{status:403});
   await assert.rejects(call('GET','/optical/'+points[3].id,null,viewer),{status:404});
   for(const point of [points[0],points[3]])await assert.rejects(call('POST','/optical/'+point.id+'/batches',{connections:[cord('FOREIGN',6)]}),{status:404});
   assert.deepEqual(await snapshot(),before);
  });
  await t.test('Duplex crossed lanes reject one occupied destination atomically, persist one identity and trace each lane independently',async()=>{
   const duplex={...cord('DUPLEX',13),b:socket(panels[1].id,13,'rear'),patchCord:{...cord('DUPLEX').patchCord,mapping:'crossed'}};
   await batch([{a:source(8),b:socket(panels[1].id,14,'rear')}]);const blocker=(await read()).links.find(l=>l.a.core===8),before=await snapshot();
   await assert.rejects(batch([duplex]),{status:409});assert.deepEqual(await snapshot(),before);
   await call('DELETE',path+'/connections/'+blocker.id);const prior=(await read()).links;
   const r=await batch([duplex]);assert.equal(r.count,2);assert.equal(r.atomic,true);
   const data=await read(),lanes=data.links.filter(l=>l.patchCord?.duplex?.code==='DUPLEX');assert.equal(lanes.length,2);assert.equal(new Set(lanes.map(l=>l.patchCord.duplex.id)).size,1);
   assert.deepEqual(lanes.map(l=>[l.a.port,l.b.port,l.patchCord.duplex.laneA,l.patchCord.duplex.laneB]).sort((a,b)=>a[0]-b[0]),[[13,14,'A','B'],[14,13,'B','A']]);
   for(const old of prior)assert.deepEqual(data.links.find(l=>l.id===old.id),old);
   for(const lane of lanes)for(const [from,to,forward] of [[lane.a,lane.b,true],[lane.b,lane.a,false]]){
    const r=await call('GET',path+'/trace?'+new URLSearchParams({panelId:from.panelId,port:from.port,face:from.panelFace}),null,viewer),h=r.directions[0].hops;
    assert.deepEqual(h.map(h=>h.kind),['panel','patch-cord','panel']);assert.equal(h[2].port,to.port);assert.equal(h[1].duplex.id,lane.patchCord.duplex.id);assert.equal(h[1].fromLane,forward?lane.patchCord.duplex.laneA:lane.patchCord.duplex.laneB);assert.equal(h[1].toLane,forward?lane.patchCord.duplex.laneB:lane.patchCord.duplex.laneA);assert.equal(r.directions[0].reason,'panel');
   }
   const unchanged=await snapshot();await assert.rejects(batch([cord('DUPLEX',17)]),{status:409});await assert.rejects(batch([{...duplex,a:socket(panels[0].id,17),b:socket(panels[1].id,17,'rear')}]),{status:409});assert.deepEqual(await snapshot(),unchanged);
   const replacement={...duplex,b:socket(panels[1].id,17,'rear'),patchCord:{...duplex.patchCord,mapping:'straight'},replace:replacementReference(data.links,lanes[1])};
   await batch([{a:source(9),b:socket(panels[1].id,18,'rear')}]);const obstruction=(await read()).links.find(l=>l.a.core===9),oldSnapshot=await snapshot();
   await assert.rejects(batch([replacement]),{status:409});assert.deepEqual(await snapshot(),oldSnapshot);
   await call('DELETE',path+'/connections/'+obstruction.id);
   const edited=await batch([replacement]);assert.equal(edited.count,2);assert.deepEqual(new Set(edited.replaced.map(x=>x.oldId)),new Set(lanes.map(l=>l.id)));
   const next=(await read()).links.filter(l=>l.patchCord?.duplex?.code==='DUPLEX');assert.deepEqual(next.map(l=>[l.a.port,l.b.port]).sort((a,b)=>a[0]-b[0]),[[13,17],[14,18]]);
   for(const l of next){const trace=await call('GET',path+'/trace?'+new URLSearchParams({panelId:l.b.panelId,port:l.b.port,face:l.b.panelFace}),null,viewer);assert.equal(trace.directions[0].hops.at(-1).port,l.a.port);}
   const newSnapshot=await snapshot();await assert.rejects(batch([replacement]),{status:409});assert.deepEqual(await snapshot(),newSnapshot);
   // Disconnecting one lane never disconnects the other or invents continuity.
   await call('DELETE',path+'/connections/'+next[0].id);let remaining=(await read()).links.find(l=>l.id===next[1].id);assert.equal(remaining.patchCord.duplex.connectedLanes,1);assert.deepEqual(remaining.a,next[1].a);assert.deepEqual(remaining.b,next[1].b);
   await call('DELETE',path+'/connections/'+next[1].id);assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_duplex_cords')).rows[0].n,0);assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_duplex_lanes')).rows[0].n,0);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent patch batch versus termination has one winner and no orphan rows',async()=>{
   const results=await Promise.allSettled([batch([cord('RACE',8),cord('RACE-SECOND',10)]),batch([termination(4,8,'front')])]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
   const data=await read(),claimed=data.links.filter(l=>[l.a,l.b].some(e=>e.panelId===panels[0].id&&e.port===8));assert.equal(claimed.length,1);
   assert.equal(data.links.filter(l=>l.patchCord?.code==='RACE-SECOND').length,claimed[0].kind==='patch-cord'?1:0);
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_patch_cords p LEFT JOIN fiber_planner_optical_links l ON l.id=p.link_id WHERE l.id IS NULL')).rows[0].n,0);
  });
 }finally{await pool.end();}
});
