import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
const admin={id:'panel-admin',role:'admin'},viewer={id:'panel-viewer',role:'viewer'};
function handler(pool,audits=[]){const deny=()=>Object.assign(new Error('Forbidden'),{status:403});const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});return(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);}

test('Panel revision migration preserves legacy panel fields and old migration checksums',async()=>{
 const pool=embedded(),temp=await mkdtemp(join(tmpdir(),'fiber-panel-upgrade-'));
 try{
  await mkdir(join(temp,'migrations'));
  for(const name of await readdir(join(moduleDir,'migrations')))if(name.endsWith('.sql')&&!name.startsWith('010-'))await copyFile(join(moduleDir,'migrations',name),join(temp,'migrations',name));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:temp}])).failed,[]);
  const point=randomUUID(),panel=randomUUID();
  await pool.query("INSERT INTO companies(id,name) VALUES('panel-legacy','Panel legacy upgrade fixture')");
  await pool.query("INSERT INTO fiber_planner_points(id,company_id,code,name,kind,status) VALUES($1,'panel-legacy','R','Legacy rack','rack','unknown')",[point]);
  await pool.query("INSERT INTO fiber_planner_panels(id,company_id,point_id,code,name,adapters,duplex) VALUES($1,'panel-legacy',$2,'OLD','Legacy panel',12,true)",[panel,point]);
  const before=(await pool.query('SELECT * FROM fiber_planner_panels')).rows,ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  const upgrade=await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]);assert.deepEqual(upgrade.failed,[]);assert.deepEqual(upgrade.applied,[{moduleId:'fiber-planner',version:'010-panel-revisions'}]);
  const after=(await pool.query('SELECT * FROM fiber_planner_panels')).rows;assert.equal(after[0].revision,1);assert.deepEqual(after.map(({revision,...p})=>p),before);
  assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version<>'010-panel-revisions' ORDER BY module_id,version")).rows,ledger);
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{applied:[],failed:[]});
 }finally{await pool.end();await rm(temp,{recursive:true,force:true});}
});

test('Panel management preserves connected ports, scopes writes and guards empty-panel deletion',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[],call=handler(pool,audits);
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);
  await pool.query("INSERT INTO companies(id,name) VALUES('pm-a','Panel management fixture A'),('pm-b','Panel management fixture B')");
  const points=[];for(const code of ['ORIGIN','RACK','EMPTY','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'pm-b':'pm-a'),{code,name:code,kind:'rack',status:'planned',location:'',notes:''})).item);
  const cable=(await call('POST','/cables?companyId=pm-a',{code:'F',name:'Panel management cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
  const route=(await call('POST','/routes?companyId=pm-a',{code:'R',name:'Panel management route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,2).map(p=>({pointId:p.id})),cableIds:[cable.id]})).item;
  const path='/optical/'+points[1].id,emptyPath='/optical/'+points[2].id;
  const panel=await call('POST',path+'/panels',{code:'ODF',name:'Original panel',adapters:12,duplex:true});
  await call('POST',path+'/panels',{code:'DUP',name:'Other panel',adapters:6,duplex:false});
  const spare=await call('POST',emptyPath+'/panels',{code:'SPARE',name:'Empty panel',adapters:6,duplex:false});
  const end=(await call('GET',path)).ends[0],spec=(first,last=first)=>({cableId:end.cableId,routeId:end.routeId,routeRevision:end.routeRevision,stepId:end.stepId,endSide:end.endSide,first,last});
  await call('POST',path+'/links',{a:spec(1,2),b:{panelId:panel.id,first:3,last:4}});
  const first=(await call('GET',path)).links.find(l=>l.b.port===3);await call('PUT',path+'/connections/'+first.id,{panelFace:'rear',faceRevision:0});
  const readPanel=async()=> (await call('GET',path)).panels.find(p=>p.id===panel.id),url=path+'/panels/'+panel.id;
  const topology=async()=>{const r={};for(const table of ['cables','routes','route_steps','optical_links','optical_ends','termination_faces'])r[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+" WHERE company_id='pm-a' ORDER BY 1,2")).rows;return r;};
  await t.test('Renaming an occupied panel preserves identity, layout, face evidence and both trace directions',async()=>{
   const before=await topology(),original=await readPanel();assert.equal(original.revision,1);
   assert.deepEqual(await call('PUT',url,{code:'ODF-NEW',name:'نام پنل جدید',revision:1}),{status:200,id:panel.id,revision:2});
   assert.deepEqual(await readPanel(),{...original,code:'ODF-NEW',name:'نام پنل جدید',revision:2});assert.deepEqual(await topology(),before);
   const panelTrace=await call('GET',path+'/trace?panelId='+panel.id+'&port=3');assert.equal(panelTrace.origin.code,'ODF-NEW');assert.equal(panelTrace.origin.name,'نام پنل جدید');assert.equal(panelTrace.origin.port,3);assert.equal(panelTrace.origin.face,'rear');
   const coreTrace=await call('GET','/optical/'+points[0].id+'/trace?cableId='+cable.id+'&endSide=start&core=1');assert.equal(coreTrace.directions[0].hops.at(-1).code,'ODF-NEW');assert.equal(coreTrace.directions[0].hops.at(-1).port,3);
   const event=audits.find(a=>a[1]==='fiber-planner.optical.panel.update');assert.deepEqual(event[4].before,original);assert.equal(event[4].after.name,'نام پنل جدید');
  });
  await t.test('Duplicate, stale, invalid and forbidden edits are atomic, including immutable layout and scope',async()=>{
   const before=await readPanel(),links=await topology(),count=audits.length;
   await assert.rejects(call('PUT',url,{code:'DUP',name:'Duplicate',revision:2}),{status:409});
   await assert.rejects(call('PUT',url,{code:'OLD',name:'Stale',revision:1}),{status:409});
   for(const body of [{code:'',name:'Missing code',revision:2},{code:'X'.repeat(65),name:'Long',revision:2},{code:'OK',name:'N'.repeat(121),revision:2},{code:'OK',name:'N'},{code:'OK',name:'N',revision:2,duplex:false},{code:'OK',name:'N',revision:2,pointId:points[0].id}])await assert.rejects(call('PUT',url,body),{status:400});
   for(const user of [viewer,{...admin,blocked:true}]){await assert.rejects(call('PUT',url,{code:'NO',name:'Denied',revision:2},user),{status:403});await assert.rejects(call('DELETE',url+'?revision=2',null,user),{status:403});}
   for(const p of [points[0],points[3]]){await assert.rejects(call('PUT','/optical/'+p.id+'/panels/'+panel.id,{code:'NO',name:'Wrong point',revision:2}),{status:404});await assert.rejects(call('DELETE','/optical/'+p.id+'/panels/'+panel.id+'?revision=2'),{status:404});}
   assert.deepEqual(await readPanel(),before);assert.deepEqual(await topology(),links);assert.equal(audits.length,count);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent PostgreSQL panel editors cannot overwrite the same revision',async()=>{
   const out=await Promise.allSettled(['First edit','Second edit'].map(name=>call('PUT',url,{code:'ODF-NEW',name,revision:2})));
   assert.equal(out.filter(r=>r.status==='fulfilled').length,1);assert.equal(out.find(r=>r.status==='rejected').reason.status,409);assert.equal((await readPanel()).revision,3);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent attachment and empty-panel delete cannot leave dangling or silently removed ends',async()=>{
   for(let i=0;i<2;i++){
    const temporary=await call('POST',path+'/panels',{code:'RACE'+i,name:'Race panel',adapters:2,duplex:false});
    const create=()=>call('POST',path+'/links',{a:spec(3+i),b:{panelId:temporary.id,first:1,last:1}}),remove=()=>call('DELETE',path+'/panels/'+temporary.id+'?revision=1');
    const out=await Promise.allSettled(i?[remove(),create()]:[create(),remove()]);assert.equal(out.filter(r=>r.status==='fulfilled').length,1);assert.ok([404,409].includes(out.find(r=>r.status==='rejected').reason.status));
    const data=await call('GET',path),attached=data.links.filter(l=>l.b.panelId===temporary.id),exists=data.panels.some(p=>p.id===temporary.id);assert.equal(attached.length,exists?1:0);
    if(exists){await call('DELETE',path+'/connections/'+attached[0].id);await call('DELETE',path+'/panels/'+temporary.id+'?revision=1');}
   }
  });
  await t.test('Occupied and stale-route panels cannot be deleted; empty deletion checks review revision and audits the exact identity',async()=>{
   const current=await readPanel(),before=await topology();await assert.rejects(call('DELETE',url+'?revision='+current.revision),{status:409});assert.deepEqual(await topology(),before);
   await pool.query('UPDATE fiber_planner_routes SET revision=revision+1 WHERE id=$1',[route.id]);assert.ok((await call('GET',path)).links.every(l=>l.stale));
   await assert.rejects(call('DELETE',url+'?revision='+current.revision),{status:409});assert.deepEqual(await readPanel(),current);
   const spareUrl=emptyPath+'/panels/'+spare.id;await assert.rejects(call('DELETE','/points/'+points[2].id,{revision:points[2].revision}),{status:409});
   for(const suffix of ['', '?revision=0','?revision=1&revision=1','?revision=1&force=true'])await assert.rejects(call('DELETE',spareUrl+suffix),{status:400});
   await call('PUT',spareUrl,{code:'SPARE',name:'Reviewed empty panel',revision:1});await assert.rejects(call('DELETE',spareUrl+'?revision=1'),{status:409});
   assert.deepEqual(await call('DELETE',spareUrl+'?revision=2'),{status:200,id:spare.id,deleted:1});assert.equal((await call('GET',emptyPath)).panels.length,0);
   const event=audits.find(a=>a[1]==='fiber-planner.optical.panel.delete'&&a[4].panel.id===spare.id);assert.equal(event[4].panel.name,'Reviewed empty panel');assert.equal(event[4].panel.revision,2);
   const replacement=await call('POST',emptyPath+'/panels',{code:'SPARE',name:'Replacement',adapters:6,duplex:false});assert.notEqual(replacement.id,spare.id);
   await assert.rejects(call('DELETE',spareUrl+'?revision=2'),{status:404});await assert.rejects(call('PUT',spareUrl,{code:'SPARE',name:'Old request',revision:2}),{status:404});
   await call('DELETE',emptyPath+'/panels/'+replacement.id+'?revision=1');assert.equal((await call('DELETE','/points/'+points[2].id,{revision:points[2].revision})).deleted,true);
   assert.equal((await call('GET',path)).links.length,2);
  });
 }finally{await pool.end();}
});
