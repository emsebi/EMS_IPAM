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
import {opticalWalker} from '../../modules/fiber-planner/backend/optical-trace.mjs';
const moduleDir=fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url));
function embedded(){const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};return {query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
const admin={id:'adapter-admin',role:'admin'},viewer={id:'adapter-viewer',role:'viewer'};
function handler(pool,audits=[]){const deny=()=>Object.assign(new Error('Forbidden'),{status:403});const m=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});return(method,path,body,user=admin)=>m.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);}
const spec=(e,first,last)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',first],['last',last]]);
async function fixture(pool,call){
 await pool.query("INSERT INTO companies(id,name) VALUES('adapter-a','Continuity fixture'),('adapter-b','Other scope')");
 const points=[];for(const code of ['ORIGIN','RACK','DEST','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'adapter-b':'adapter-a'),{code,name:code,kind:'rack',status:'planned',location:'',notes:''})).item);
 const path='/optical/'+points[1].id,panels=[];for(const code of ['ODF2','ODF3'])panels.push(await call('POST',path+'/panels',{code,name:code,adapters:6,duplex:true}));
 const cables=[],routes=[];for(const [i,code] of ['F96','DROP'].entries()){
  const c=(await call('POST','/cables?companyId=adapter-a',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:i?[2]:Array(8).fill(12)})).item;cables.push(c);
  routes.push((await call('POST','/routes?companyId=adapter-a',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[c.id]})).item);
 }
 const ends=(await call('GET',path)).ends;
 for(const [i,core,port] of [[0,11,3],[1,1,5]])await call('POST',path+'/links',{a:spec(ends.find(e=>e.cableId===cables[i].id),core,core+1),b:{panelId:panels[i].id,first:port,last:port+1,panelFace:'rear'}});
 const cord=(code,aPort,bPort,aFace='front',bFace='front')=>({code,name:code,fiberType:'SM',lengthM:2,connectorA:'SC/UPC',connectorB:'SC/UPC',a:{panelId:panels[0].id,port:aPort,panelFace:aFace,panelRevision:1},b:{panelId:panels[1].id,port:bPort,panelFace:bFace,panelRevision:1}});
 for(const [code,a,b] of [['PC11',3,5],['PC12',4,6]])await call('POST',path+'/patch-cords',cord(code,a,b));
 const set=(i,port,connected,revision=0,user=admin,panelRevision=1)=>call('PUT',path+'/adapters/'+panels[i].id,{port,connected,revision,panelRevision},user);
 const trace=(i,port,face='rear',direction='internal',user=viewer)=>call('GET',path+'/trace?'+new URLSearchParams({panelId:panels[i].id,port,face,direction}),null,user);
 return{path,points,panels,cables,routes,cord,set,trace};
}
async function snapshot(pool,internal=true){const result={};for(const table of ['cables','routes','route_steps','panels','optical_links','optical_ends','termination_faces','panel_sockets','patch_cords',...(internal?['adapter_continuity']:[])])result[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+' ORDER BY 1,2')).rows;return result;}

test('Adapter migration preserves legacy connections, cords, reservations and migration checksums without inferring continuity',async()=>{
 const pool=embedded(),dir=await mkdtemp(join(tmpdir(),'fiber-adapter-upgrade-'));
 try{
  await mkdir(join(dir,'migrations'));for(const name of await readdir(join(moduleDir,'migrations')))if(name.endsWith('.sql')&&!name.startsWith('013-'))await copyFile(join(moduleDir,'migrations',name),join(dir,'migrations',name));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir}])).failed,[]);await fixture(pool,handler(pool));
  const before=await snapshot(pool,false),ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[{moduleId:'fiber-planner',version:'013-adapter-continuity'}]});
  assert.deepEqual(await snapshot(pool,false),before);assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version<>'013-adapter-continuity' ORDER BY module_id,version")).rows,ledger);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_adapter_continuity')).rows[0].n,0);assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[]});
 }finally{await pool.end();await rm(dir,{recursive:true,force:true});}
});

test('Recorded adapter edges traverse cable, cord and panel in both directions with independent duplex positions',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[],call=handler(pool,audits);
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);const f=await fixture(pool,call);
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('adapter-viewer','adapter-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('adapter-viewer','adapter-a')");
  const coreTrace=(point,cable,side,core)=>call('GET','/optical/'+point.id+'/trace?'+new URLSearchParams({cableId:cable.id,endSide:side,core}),null,viewer);
  await t.test('No implicit continuity from opposite attachments; unknown and disconnected remain distinct',async()=>{
   assert.deepEqual((await call('GET',f.path+'/adapters')).adapters,[]);
   const before=await f.trace(0,3);assert.deepEqual(before.directions[0].hops.map(h=>h.kind),['panel']);assert.equal(before.directions[0].reason,'panel');
   assert.deepEqual((await coreTrace(f.points[0],f.cables[0],'start',11)).directions[0].hops.map(h=>h.kind),['cable','panel']);
   await f.set(0,3,false);assert.equal((await f.trace(0,3)).directions[0].reason,'adapter-disconnected');
  });
  await t.test('Recorded upper path joins core11 to drop1; lower path is independent and reverse order is exact',async()=>{
   await f.set(0,3,true,1);await f.set(1,5,true);
   const r=(await coreTrace(f.points[0],f.cables[0],'start',11)).directions[0];assert.equal(r.reason,'unconnected');assert.deepEqual(r.hops.map(h=>h.kind),['cable','panel','adapter','panel','patch-cord','panel','adapter','panel','cable']);
   assert.deepEqual(r.hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),[['F96',11],['DROP',1]]);assert.deepEqual(r.hops.filter(h=>h.kind==='adapter').map(h=>[h.adapter,h.port,h.position,h.fromFace,h.toFace]),[[2,3,'upper','rear','front'],[3,5,'upper','front','rear']]);
   const reverse=(await coreTrace(f.points[2],f.cables[1],'end',1)).directions[0];assert.deepEqual(reverse.hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),[['DROP',1],['F96',11]]);assert.deepEqual(reverse.hops.filter(h=>h.kind==='cable').at(-1).steps.map(s=>s.code),['RACK','ORIGIN']);
   assert.deepEqual((await coreTrace(f.points[0],f.cables[0],'start',12)).directions[0].hops.map(h=>h.kind),['cable','panel']);
   await f.set(0,4,true);await f.set(1,6,true);assert.equal((await coreTrace(f.points[0],f.cables[0],'start',12)).directions[0].hops.at(-1).core,2);
   const external=await f.trace(0,3,'rear','external');assert.deepEqual(external.directions[0].hops.map(h=>h.kind),['panel','cable']);assert.equal(external.directions[0].hops[1].core,11);
   assert.equal((await f.trace(0,3)).directions[0].hops.at(-1).code,'DROP');
  });
  await t.test('Viewer reads never mutate; company/module boundaries and strict revision validation reject writes',async()=>{
   const before=await snapshot(pool),auditCount=audits.length;
   await call('GET',f.path+'/adapters',null,viewer);await f.trace(0,3);assert.deepEqual(await snapshot(pool),before);assert.equal(audits.length,auditCount);
   await assert.rejects(f.set(0,3,false,2,viewer),{status:403});await assert.rejects(f.set(0,3,false,2,{...admin,blocked:true}),{status:403});
   for(const p of [f.points[0],f.points[3]])await assert.rejects(call('PUT','/optical/'+p.id+'/adapters/'+f.panels[0].id,{port:3,connected:false,revision:2,panelRevision:1}),{status:404});
   await assert.rejects(call('GET','/optical/'+f.points[3].id+'/adapters',null,viewer),{status:404});
   await assert.rejects(call('GET',f.path+'/adapters',null,{id:'no-grant',role:'viewer'}),{status:404});
   for(const change of [{port:0},{port:13},{port:1.5},{connected:'true'},{revision:-1},{revision:1.2},{panelRevision:0},{extra:true}])await assert.rejects(call('PUT',f.path+'/adapters/'+f.panels[0].id,{port:3,connected:false,revision:2,panelRevision:1,...change}),{status:400});
   await assert.rejects(f.set(0,3,false,0),{status:409});await assert.rejects(f.set(0,3,false,2,admin,2),{status:409});
   for(const suffix of ['direction=internal','face=front&direction=invalid','face=front&direction=internal&direction=external'])await assert.rejects(call('GET',f.path+'/trace?panelId='+f.panels[0].id+'&port=3&'+suffix),{status:400});
   assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Disconnect/reconnect retains external IDs and claims, keeps monotonic revisions and audits the exact position',async()=>{
   const before=await snapshot(pool,false);await f.set(0,3,false,2);assert.equal((await f.trace(0,3)).directions[0].reason,'adapter-disconnected');assert.equal((await f.trace(0,4)).directions[0].hops.at(-1).core,2);
   await f.set(0,3,true,3);await assert.rejects(f.set(0,3,false,2),{status:409});assert.deepEqual(await snapshot(pool,false),before);
   const a=audits.filter(a=>a[1]==='fiber-planner.optical.adapter.continuity').at(-1)[4];assert.equal(a.port,3);assert.deepEqual(a.before,{connected:false,revision:3});assert.deepEqual(a.after,{connected:true,revision:4});
  });
  await t.test('Recorded loops terminate; empty sockets stop; unknown faces and stale routes never gain inferred continuation',async()=>{
   await f.set(0,9,true);await f.set(1,9,true);for(const face of ['front','rear'])await call('POST',f.path+'/patch-cords',f.cord('LOOP-'+face,9,9,face,face));
   const loop=await f.trace(0,9,'front','external');assert.equal(loop.directions[0].reason,'loop');assert.ok(loop.directions[0].hops.length<15);
   await f.set(0,10,true);assert.equal((await f.trace(0,10)).directions[0].reason,'unconnected');
   const rear=(await call('GET',f.path)).links.find(l=>l.kind==='termination'&&l.b.panelId===f.panels[0].id&&l.b.port===3);
   const cord=(await call('GET',f.path)).links.find(l=>l.patchCord?.code==='PC11');await call('DELETE',f.path+'/connections/'+cord.id);
   await call('PUT',f.path+'/connections/'+rear.id,{panelFace:'unknown',faceRevision:1});
   assert.equal((await f.trace(0,3,'front','internal')).directions[0].reason,'face-unknown');
   assert.deepEqual((await coreTrace(f.points[0],f.cables[0],'start',11)).directions[0].hops.map(h=>h.kind),['cable','panel']);
   await pool.query('UPDATE fiber_planner_routes SET revision=revision+1 WHERE id=$1',[f.routes[1].id]);const stale=await f.trace(0,4);assert.equal(stale.directions[0].reason,'route-changed');assert.equal(stale.directions[0].hops.filter(h=>h.kind==='cable').length,0);
  });
  await t.test('Empty panels with internal continuity require explicit disconnect before deletion',async()=>{
   const p=await call('POST',f.path+'/panels',{code:'EMPTY',name:'Empty',adapters:1,duplex:false}),url=f.path+'/adapters/'+p.id;
   await call('PUT',url,{port:1,connected:true,revision:0,panelRevision:1});await assert.rejects(call('DELETE',f.path+'/panels/'+p.id+'?revision=1'),{status:409});
   await call('PUT',url,{port:1,connected:false,revision:1,panelRevision:1});await call('DELETE',f.path+'/panels/'+p.id+'?revision=1');assert.equal((await call('GET',f.path+'/adapters')).adapters.some(a=>a.panelId===p.id),false);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent initial records and stale edits accept only one writer on PostgreSQL',async()=>{
   const writes=await Promise.allSettled([f.set(0,11,true),f.set(0,11,false)]);assert.equal(writes.filter(r=>r.status==='fulfilled').length,1);assert.equal(writes.find(r=>r.status==='rejected').reason.status,409);
   const row=(await call('GET',f.path+'/adapters')).adapters.find(a=>a.panelId===f.panels[0].id&&a.port===11);const next=await Promise.allSettled([f.set(0,11,!row.connected,1),f.set(0,11,!row.connected,1)]);assert.equal(next.filter(r=>r.status==='fulfilled').length,1);assert.equal(next.find(r=>r.status==='rejected').reason.status,409);
   const panel=await call('POST',f.path+'/panels',{code:'RACE-DELETE',name:'Race',adapters:1,duplex:false});
   const race=await Promise.allSettled([call('PUT',f.path+'/adapters/'+panel.id,{port:1,connected:true,revision:0,panelRevision:1}),call('DELETE',f.path+'/panels/'+panel.id+'?revision=1')]);
   assert.equal(race.filter(r=>r.status==='fulfilled').length,1);assert.ok([404,409].includes(race.find(r=>r.status==='rejected').reason.status));
   const present=(await call('GET',f.path)).panels.some(p=>p.id===panel.id),record=(await call('GET',f.path+'/adapters')).adapters.find(a=>a.panelId===panel.id);assert.equal(present,!!record);if(record)assert.equal(record.connected,true);

  });
 }finally{await pool.end();}
});

test('A long explicit trace is bounded even when every panel and adapter has a valid successor',async()=>{
 const panels=Array.from({length:110},(_,i)=>({id:String(i),pointId:'same',code:'P'+i,adapters:1,duplex:false})),links=panels.slice(1).map((p,i)=>({id:String(i),kind:'patch-cord',patchCord:{code:String(i)},a:{panelId:String(i),port:1,panelFace:'rear'},b:{panelId:p.id,port:1,panelFace:'front'}}));
 const walk=opticalWalker({ends:new Map(),panels,links,adapters:panels.map(p=>({panelId:p.id,port:1,connected:true,revision:1})),current:()=>true,cableHop:()=>{throw new Error('No cable');}});
 const r=await walk({panelId:'0',port:1,face:'front'},'internal');assert.equal(r.reason,'limit');assert.ok(r.hops.length<=400);
});
