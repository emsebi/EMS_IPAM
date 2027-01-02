import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,readdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
const moduleDir=fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url));
function embedded(){const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};return{query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
const admin={id:'socket-admin',role:'admin'},viewer={id:'socket-viewer',role:'viewer'};
function handler(pool,audits=[]){const deny=()=>Object.assign(new Error('Forbidden'),{status:403});const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});return(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);}
async function fixture(pool,call,legacy=false){
 await pool.query("INSERT INTO companies(id,name) VALUES('socket-a','Socket fixture A'),('socket-b','Socket fixture B')");
 const points=[];for(const code of ['ORIGIN','RACK','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'socket-b':'socket-a'),{code,name:code,kind:'rack',status:'planned',location:'',notes:''})).item);
 const cable=(await call('POST','/cables?companyId=socket-a',{code:'F',name:'Socket fixture cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
 await call('POST','/routes?companyId=socket-a',{code:'R',name:'Socket fixture route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,2).map(p=>({pointId:p.id})),cableIds:[cable.id]});
 const path='/optical/'+points[1].id,panel=await call('POST',path+'/panels',{code:'ODF3',name:'Socket fixture panel',adapters:6,duplex:true});
 const end=legacy?(await pool.query(`SELECT f.id::text AS "cableId",r.id::text AS "routeId",r.revision AS "routeRevision",s.id::text AS "stepId",'end' AS "endSide" FROM fiber_planner_cables f JOIN fiber_planner_route_cables l ON l.cable_id=f.id JOIN fiber_planner_routes r ON r.id=l.route_id JOIN fiber_planner_route_steps s ON s.route_id=r.id WHERE f.id=$1 AND s.point_id=$2`,[cable.id,points[1].id])).rows[0]:(await call('GET',path)).ends[0];
 const mapping=(first,port,panelFace,last=first,lastPort=port)=>({a:Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]]),['first',first],['last',last]]),b:{panelId:panel.id,first:port,last:lastPort,...(panelFace===undefined?{}:{panelFace})}});
 return{path,points,cable,panel,mapping};
}
async function snapshot(pool,claims=true){const r={};for(const table of ['cables','routes','route_steps','panels','optical_links','optical_ends','termination_faces',...(claims?['panel_sockets']:[])])r[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+" WHERE company_id='socket-a' ORDER BY 1,2,3")).rows;return r;}

test('Socket migration preserves old rows/checksums and reserves explicit or unknown legacy faces correctly',async()=>{
 const pool=embedded(),temp=await mkdtemp(join(tmpdir(),'fiber-sockets-upgrade-'));
 try{
  await mkdir(join(temp,'migrations'));
  for(const name of await readdir(join(moduleDir,'migrations')))if(name.endsWith('.sql')&&!name.startsWith('011-')&&!name.startsWith('012-')&&!name.startsWith('013-')&&!name.startsWith('017-'))await copyFile(join(moduleDir,'migrations',name),join(temp,'migrations',name));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:temp}])).failed,[]);
  const call=handler(pool),f=await fixture(pool,call,true);
  await call('POST',f.path+'/links',f.mapping(1,1));await call('POST',f.path+'/links',f.mapping(2,2));await call('POST',f.path+'/links',f.mapping(3,3));
  const links=(await pool.query('SELECT link_id::text AS id,port FROM fiber_planner_optical_ends WHERE panel_id=$1',[f.panel.id])).rows,at=n=>links.find(l=>l.port===n);
  await call('PUT',f.path+'/connections/'+at(2).id,{panelFace:'front',faceRevision:0});await call('PUT',f.path+'/connections/'+at(3).id,{panelFace:'rear',faceRevision:0});
  const before=await snapshot(pool,false),ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  const upgrade=await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]);assert.deepEqual(upgrade,{failed:[],applied:[{moduleId:'fiber-planner',version:'011-panel-sockets'},{moduleId:'fiber-planner',version:'012-patch-cords'},{moduleId:'fiber-planner',version:'013-adapter-continuity'},{moduleId:'fiber-planner',version:'017-company-handoffs'}]});
  assert.deepEqual(await snapshot(pool,false),before);assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version NOT IN ('011-panel-sockets','012-patch-cords','013-adapter-continuity','017-company-handoffs') ORDER BY module_id,version")).rows,ledger);
  assert.deepEqual((await pool.query('SELECT port,face FROM fiber_planner_panel_sockets ORDER BY port,face')).rows,[{port:1,face:'front'},{port:1,face:'rear'},{port:2,face:'front'},{port:3,face:'rear'}]);
  assert.deepEqual((await pool.query('SELECT panel_id,port,face,local_link AS link_id FROM fiber_planner_handoff_socket_claims ORDER BY port,face')).rows,(await pool.query('SELECT panel_id,port,face,link_id FROM fiber_planner_panel_sockets ORDER BY port,face')).rows);
  await assert.rejects(call('POST',f.path+'/links',f.mapping(4,1,'front')),{status:409});await assert.rejects(call('POST',f.path+'/links',f.mapping(4,1,'rear')),{status:409});
  await call('POST',f.path+'/links',f.mapping(4,2,'rear'));assert.equal((await call('GET',f.path)).links.length,4);
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{applied:[],failed:[]});
 }finally{await pool.end();await rm(temp,{recursive:true,force:true});}
});

test('Independent panel sockets enforce atomic occupancy, scoped writes and explicit face traces',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[],call=handler(pool,audits);
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);
  const f=await fixture(pool,call),read=()=>call('GET',f.path),trace=(face,user=admin)=>call('GET',f.path+'/trace?panelId='+f.panel.id+'&port=3'+(face===undefined?'':'&face='+face),null,user);
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('socket-viewer','socket-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('socket-viewer','socket-a')");
  let front,rear;
  await t.test('Two opposite sockets of one duplex position persist independently; same face and unknown conflict atomically',async()=>{
   await call('POST',f.path+'/links',f.mapping(1,3,'rear'));await call('POST',f.path+'/links',f.mapping(2,3,'front'));
   const links=(await read()).links;assert.equal(links.length,2);front=links.find(l=>l.panelFace==='front');rear=links.find(l=>l.panelFace==='rear');assert.equal(front.b.port,rear.b.port);assert.equal(front.faceRevision,1);
   const before=await snapshot(pool);
   for(const face of ['front','rear','unknown',undefined])await assert.rejects(call('POST',f.path+'/links',f.mapping(3,3,face)),{status:409});
   // Port 2 would succeed, then port 3 conflicts. No partial links, faces or claims may survive.
   await assert.rejects(call('POST',f.path+'/links',f.mapping(3,2,'front',4,3)),{status:409});assert.deepEqual(await snapshot(pool),before);
   await assert.rejects(call('PUT',f.path+'/connections/'+rear.id,{panelFace:'front',faceRevision:1}),{status:409});
   await assert.rejects(call('PUT',f.path+'/connections/'+rear.id,{panelFace:'unknown',faceRevision:1}),{status:409});assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Each face traces only its cable; ambiguous legacy URL rejects and reads never modify records or audit',async()=>{
   const before=await snapshot(pool),auditCount=audits.length;
   for(const [face,core] of [['rear',1],['front',2]]){const r=await trace(face,viewer);assert.equal(r.origin.face,face);assert.equal(r.origin.port,3);assert.equal(r.origin.adapter,2);assert.equal(r.origin.position,'upper');assert.deepEqual(r.directions[0].hops.map(h=>h.kind),['panel','cable']);assert.equal(r.directions[0].hops[1].core,core);assert.equal(r.directions[0].reason,'unconnected');}
   await assert.rejects(trace(),{status:409});for(const face of ['unknown','left',''])await assert.rejects(trace(face),{status:400});
   const empty=await call('GET',f.path+'/trace?panelId='+f.panel.id+'&port=4&face=front');assert.equal(empty.directions[0].hops.length,1);
   assert.deepEqual(await snapshot(pool),before);assert.equal(audits.length,auditCount);
  });
  await t.test('Viewer/module/company/point restrictions and invalid faces leave reservations unchanged',async()=>{
   const before=await snapshot(pool),payload=f.mapping(3,4,'front');
   await assert.rejects(call('POST',f.path+'/links',payload,viewer),{status:403});await assert.rejects(call('POST',f.path+'/links',payload,{...admin,blocked:true}),{status:403});
   await assert.rejects(call('PUT',f.path+'/connections/'+front.id,{panelFace:'rear',faceRevision:1},viewer),{status:403});
   await assert.rejects(call('GET','/optical/'+f.points[2].id+'/trace?panelId='+f.panel.id+'&port=3&face=front',null,viewer),{status:404});
   await assert.rejects(call('POST','/optical/'+f.points[0].id+'/links',payload),{status:409});
   for(const panelFace of [null,'left',1])await assert.rejects(call('POST',f.path+'/links',f.mapping(3,4,panelFace)),{status:400});
   await assert.rejects(call('POST',f.path+'/links',{...payload,a:{...payload.a,panelFace:'front'}}),{status:400});assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Removing one face preserves the opposite; unknown claims both until an explicit reviewed reassignment',async()=>{
   await call('DELETE',f.path+'/connections/'+front.id);assert.deepEqual((await read()).links,[rear]);
   assert.equal((await trace('front')).directions[0].hops.length,1);assert.equal((await trace('rear')).directions[0].hops[1].core,1);
   await call('PUT',f.path+'/connections/'+rear.id,{panelFace:'unknown',faceRevision:1});
   for(const face of ['front','rear']){const r=await trace(face);assert.equal(r.origin.face,'unknown');assert.equal(r.directions[0].hops[1].core,1);await assert.rejects(call('POST',f.path+'/links',f.mapping(2,3,face)),{status:409});}
   await call('PUT',f.path+'/connections/'+rear.id,{panelFace:'rear',faceRevision:2});await call('POST',f.path+'/links',f.mapping(2,3,'front'));
   const replacement=(await read()).links.find(l=>l.panelFace==='front');assert.notEqual(replacement.id,front.id);assert.equal(replacement.faceRevision,1);
   await assert.rejects(call('DELETE',f.path+'/connections/'+front.id),{status:404});
   await call('DELETE',f.path+'/links/'+rear.groupId);assert.deepEqual((await read()).links,[replacement]);
   assert.deepEqual((await pool.query('SELECT face,link_id::text FROM fiber_planner_panel_sockets WHERE panel_id=$1',[f.panel.id])).rows,[{face:'front',link_id:replacement.id}]);
   await assert.rejects(call('DELETE',f.path+'/panels/'+f.panel.id+'?revision=1'),{status:409});
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent same-face and unknown/explicit PostgreSQL writers accept exactly one complete operation',async()=>{
   for(const [port,faces] of [[5,['rear','rear']],[6,['unknown','front']]]){
    const out=await Promise.allSettled(faces.map((face,i)=>call('POST',f.path+'/links',f.mapping(i+4,port,face))));assert.equal(out.filter(r=>r.status==='fulfilled').length,1);assert.equal(out.find(r=>r.status==='rejected').reason.status,409);
    const links=(await read()).links.filter(l=>l.b.port===port);assert.equal(links.length,1);
    const claims=(await pool.query('SELECT face FROM fiber_planner_panel_sockets WHERE panel_id=$1 AND port=$2 ORDER BY face',[f.panel.id,port])).rows.map(r=>r.face);assert.deepEqual(claims,links[0].panelFace==='unknown'?['front','rear']:[links[0].panelFace]);
    await call('DELETE',f.path+'/connections/'+links[0].id);
   }
  });
 }finally{await pool.end();}
});

