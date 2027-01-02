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
const admin={id:'cassette-admin',role:'admin'},viewer={id:'cassette-viewer',role:'viewer'};
function handler(pool,audits=[]){const deny=()=>Object.assign(new Error('Forbidden'),{status:403});const m=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});return(method,path,body,user=admin)=>m.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);}
async function fixture(pool,call){
 await pool.query("INSERT INTO companies(id,name) VALUES('cassette-a','Cassette fixture'),('cassette-b','Other scope')");
 const points=[];for(const code of ['ORIGIN','JOINT','DEST','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'cassette-b':'cassette-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
 const path='/optical/'+points[1].id,cables=[],routes=[];
 for(const [i,code] of ['FEED','DROP'].entries()){
  const c=(await call('POST','/cables?companyId=cassette-a',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[6]})).item;cables.push(c);
  routes.push((await call('POST','/routes?companyId=cassette-a',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[c.id]})).item);
 }
 const ends=(await call('GET',path)).ends,spec=e=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',1],['last',4]]);
 await call('POST',path+'/links',{a:spec(ends.find(e=>e.cableId===cables[0].id)),b:spec(ends.find(e=>e.cableId===cables[1].id))});
 const links=(await call('GET',path)).links.sort((a,b)=>a.a.core-b.a.core);
 const trace=()=>call('GET',path+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'end',core:1}));
 const assign=(link,cassette,position,revision=0,cassetteRevision=1,user=admin)=>call('PUT',path+'/cassette-positions/'+link.id,{cassetteId:cassette?.id??null,position,revision,cassetteRevision:cassette?cassetteRevision:null},user);
 return{path,points,cables,routes,links,trace,assign};
}
async function snapshot(pool){const r={};for(const table of ['cables','routes','route_steps','route_cables','optical_links','optical_ends'])r[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+' ORDER BY 1,2')).rows;return r;}

test('Cassette migration adds empty placement tables without changing old graph, rows or migration hashes',async()=>{
 const pool=embedded(),dir=await mkdtemp(join(tmpdir(),'fiber-cassette-upgrade-'));
 try{
  await mkdir(join(dir,'migrations'));for(const n of await readdir(join(moduleDir,'migrations')))if(n.endsWith('.sql')&&!n.startsWith('014-')&&!n.startsWith('023-'))await copyFile(join(moduleDir,'migrations',n),join(dir,'migrations',n));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir}])).failed,[]);await fixture(pool,handler(pool));
  const before=await snapshot(pool),ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[{moduleId:'fiber-planner',version:'014-splice-cassettes'},{moduleId:'fiber-planner',version:'023-midspan-cassette-positions'}]});
  assert.deepEqual(await snapshot(pool),before);assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version NOT IN ('014-splice-cassettes','023-midspan-cassette-positions') ORDER BY module_id,version")).rows,ledger);
  for(const name of ['cassettes','splice_positions'])assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_'+name)).rows[0].n,0);
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[]});
 }finally{await pool.end();await rm(dir,{recursive:true,force:true});}
});

test('Migration 023 backfills existing occupied slots without touching legacy splice positions',async()=>{
 const pool=embedded(),dir=await mkdtemp(join(tmpdir(),'fiber-mid-cassette-upgrade-'));
 try{
  await mkdir(join(dir,'migrations'));for(const n of await readdir(join(moduleDir,'migrations')))if(n.endsWith('.sql')&&!n.startsWith('023-'))await copyFile(join(moduleDir,'migrations',n),join(dir,'migrations',n));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir}])).failed,[]);
  const f=await fixture(pool,handler(pool)),cassette=await handler(pool)('POST',f.path+'/cassettes',{code:'C-OLD',name:'Old cassette',capacity:4});
  await pool.query('INSERT INTO fiber_planner_splice_positions(link_id,company_id,point_id,cassette_id,position,revision) VALUES($1,$2,$3,$4,2,1)',[f.links[0].id,'cassette-a',f.points[1].id,cassette.id]);
  const rows=(await pool.query('SELECT * FROM fiber_planner_splice_positions')).rows,graph=await snapshot(pool);
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[{moduleId:'fiber-planner',version:'023-midspan-cassette-positions'}]});
  assert.deepEqual((await pool.query('SELECT * FROM fiber_planner_splice_positions')).rows,rows);assert.deepEqual(await snapshot(pool),graph);
  assert.deepEqual((await pool.query('SELECT cassette_id::text,c.position,legacy_link_id::text,midspan_link_id FROM fiber_planner_cassette_slot_claims c')).rows,[{cassette_id:cassette.id,position:2,legacy_link_id:f.links[0].id,midspan_link_id:null}]);
 }finally{await pool.end();await rm(dir,{recursive:true,force:true});}
});

test('Scoped cassette positions preserve explicit splice graph, revisions and trace in both directions',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[],call=handler(pool,audits);
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);const f=await fixture(pool,call);
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('cassette-viewer','cassette-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('cassette-viewer','cassette-a')");
  const before=await snapshot(pool),originalTrace=await f.trace();
  const a=await call('POST',f.path+'/cassettes',{code:'C-01',name:'کاست یک',capacity:4}),b=await call('POST',f.path+'/cassettes',{code:'C-02',name:'کاست دو',capacity:4});
  await t.test('Empty cassettes create no optical path; assign, reload and rename keep immutable graph IDs',async()=>{
   assert.deepEqual(await f.trace(),originalTrace);await f.assign(f.links[0],a,1);
   const loaded=await call('GET',f.path+'/cassettes',null,viewer);assert.deepEqual(loaded.positions,[{linkId:f.links[0].id,cassetteId:a.id,position:1,revision:1}]);
   const trace=await f.trace(),hop=trace.directions.flatMap(d=>d.hops).find(h=>h.kind==='splice');assert.deepEqual(hop.cassette,{id:a.id,code:'C-01',name:'کاست یک',position:1});
   const reverse=await call('GET',f.path+'/trace?'+new URLSearchParams({cableId:f.cables[1].id,endSide:'start',core:1}));assert.deepEqual(reverse.directions.flatMap(d=>d.hops).find(h=>h.kind==='splice').cassette,hop.cassette);
   await call('PUT',f.path+'/cassettes/'+a.id,{code:'C-RENAMED',name:'نام جدید',revision:1});assert.equal((await f.trace()).directions.flatMap(d=>d.hops).find(h=>h.kind==='splice').cassette.code,'C-RENAMED');assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Occupied slot, stale review, invalid position, changed capacity and assigned delete are rejected',async()=>{
   await assert.rejects(f.assign(f.links[1],a,1,0,2),{status:409});await assert.rejects(f.assign(f.links[0],a,2,0,2),{status:409});await assert.rejects(f.assign(f.links[0],a,2,1,1),{status:409});
   for(const position of [0,5,1.5])await assert.rejects(f.assign(f.links[1],a,position,0,2),{status:400});
   await assert.rejects(call('PUT',f.path+'/cassettes/'+a.id,{code:'X',name:'X',revision:2,capacity:1}),{status:400});
   await assert.rejects(call('DELETE',f.path+'/cassettes/'+a.id+'?revision=2'),{status:409});await assert.rejects(call('DELETE',f.path+'/cassettes/'+b.id+'?revision=2'),{status:409});
   assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Company/module/viewer scope and physical point are enforced on reads and forged writes',async()=>{
   await assert.rejects(f.assign(f.links[0],b,1,1,1,viewer),{status:403});await assert.rejects(f.assign(f.links[0],b,1,1,1,{...admin,blocked:true}),{status:403});
   for(const point of [f.points[0],f.points[3]]){
    await assert.rejects(call('PUT','/optical/'+point.id+'/cassette-positions/'+f.links[0].id,{cassetteId:b.id,position:1,revision:1,cassetteRevision:1}),{status:404});
    await assert.rejects(call('PUT','/optical/'+point.id+'/cassettes/'+a.id,{code:'X',name:'X',revision:2}),{status:404});
   }
   await assert.rejects(call('GET','/optical/'+f.points[3].id+'/cassettes',null,viewer),{status:404});
   const foreign=await call('POST','/optical/'+f.points[3].id+'/cassettes',{code:'OTHER',name:'Other',capacity:4});await assert.rejects(f.assign(f.links[0],foreign,1,1),{status:404});
   await assert.rejects(pool.query('INSERT INTO fiber_planner_splice_positions(link_id,company_id,point_id,cassette_id,position,revision) VALUES($1,$2,$3,$4,1,1)',[f.links[1].id,'cassette-a',f.points[1].id,foreign.id]),e=>e.code==='23514');
  });
  await t.test('Move and release keep monotonic revisions and preserve trace; no implicit adjacency',async()=>{
   await f.assign(f.links[0],b,4,1);await f.assign(f.links[0],null,null,2);await assert.rejects(f.assign(f.links[0],a,1,1,2),{status:409});
   assert.deepEqual(await f.trace(),originalTrace);assert.deepEqual(await snapshot(pool),before);
   await f.assign(f.links[0],a,2,3,2);assert.equal((await call('GET',f.path+'/cassettes')).positions.find(p=>p.linkId===f.links[0].id).revision,4);
   const log=audits.filter(a=>a[1]==='fiber-planner.optical.cassette.placement').at(-1)[4];assert.equal(log.after.position,2);assert.equal(log.before.revision,3);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Real PostgreSQL accepts only one concurrent slot owner or placement revision',async()=>{
   const r=await Promise.allSettled([f.assign(f.links[1],b,1),f.assign(f.links[2],b,1)]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.find(x=>x.status==='rejected').reason.status,409);
   const moves=await Promise.allSettled([f.assign(f.links[0],a,3,4,2),f.assign(f.links[0],a,4,4,2)]);assert.equal(moves.filter(x=>x.status==='fulfilled').length,1);assert.equal(moves.find(x=>x.status==='rejected').reason.status,409);
  });
  await t.test('Deleting one splice removes its placement and stops trace, while cassette and cables remain',async()=>{
   await call('DELETE',f.path+'/connections/'+f.links[0].id);const s=await call('GET',f.path+'/cassettes');assert.ok(s.cassettes.some(c=>c.id===a.id));assert.ok(!s.positions.some(p=>p.linkId===f.links[0].id));
   const r=await f.trace();assert.ok(r.directions.every(d=>!d.hops.some(h=>h.kind==='splice')));assert.ok(r.directions.every(d=>d.reason==='unconnected'));
   const after=await snapshot(pool);for(const table of ['cables','routes','route_steps','route_cables'])assert.deepEqual(after[table],before[table]);
   await call('DELETE',f.path+'/cassettes/'+a.id+'?revision=2');
  });
 }finally{await pool.end();}
});
