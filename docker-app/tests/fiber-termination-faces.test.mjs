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
const admin={id:'face-admin',role:'admin'},viewer={id:'face-viewer',role:'viewer'};
function handler(pool,audits=[]){const deny=()=>Object.assign(new Error('Forbidden'),{status:403});const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});return(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);}
async function fixture(pool,call){
 await pool.query("INSERT INTO companies(id,name) VALUES('face-a','Termination faces fixture A'),('face-b','Termination faces fixture B')");
 const points=[];for(const code of ['ORIGIN','RACK','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'face-b':'face-a'),{code,name:code,kind:'rack',status:'planned',location:'',notes:''})).item);
 const cable=(await call('POST','/cables?companyId=face-a',{code:'F',name:'Face fixture cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
 const route=(await call('POST','/routes?companyId=face-a',{code:'R',name:'Face fixture route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,2).map(p=>({pointId:p.id})),cableIds:[cable.id]})).item;
 const path='/optical/'+points[1].id,panel=await call('POST',path+'/panels',{code:'ODF',name:'Face fixture panel',adapters:6,duplex:true});
 const step=(await pool.query('SELECT id::text FROM fiber_planner_route_steps WHERE route_id=$1 ORDER BY position DESC LIMIT 1',[route.id])).rows[0];
 const mapping={a:{cableId:cable.id,routeId:route.id,routeRevision:route.revision,stepId:step.id,endSide:'end',first:1,last:2},b:{panelId:panel.id,first:3,last:4}};
 await call('POST',path+'/links',mapping);
 return{path,points,cable,route,panel,mapping};
}
async function snapshot(pool){const r={};for(const table of ['cables','routes','route_steps','panels','optical_links','optical_ends'])r[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+" WHERE company_id='face-a' ORDER BY 1,2")).rows;return r;}

test('Additive face migration leaves legacy terminations and their old migration checksums unchanged',async()=>{
 const pool=embedded(),temp=await mkdtemp(join(tmpdir(),'fiber-face-upgrade-'));
 try{
  await mkdir(join(temp,'migrations'));
  for(const name of await readdir(join(moduleDir,'migrations')))if(name.endsWith('.sql')&&!name.startsWith('009-')&&!name.startsWith('011-')&&!name.startsWith('012-')&&!name.startsWith('013-')&&!name.startsWith('017-'))await copyFile(join(moduleDir,'migrations',name),join(temp,'migrations',name));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:temp}])).failed,[]);
  const call=handler(pool),f=await fixture(pool,call),before=await snapshot(pool),ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  const upgrade=await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]);assert.deepEqual(upgrade.failed,[]);assert.deepEqual(upgrade.applied,[{moduleId:'fiber-planner',version:'009-termination-faces'},{moduleId:'fiber-planner',version:'011-panel-sockets'},{moduleId:'fiber-planner',version:'012-patch-cords'},{moduleId:'fiber-planner',version:'013-adapter-continuity'},{moduleId:'fiber-planner',version:'017-company-handoffs'}]);
  assert.deepEqual(await snapshot(pool),before);assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version NOT IN ('009-termination-faces','011-panel-sockets','012-patch-cords','013-adapter-continuity','017-company-handoffs') ORDER BY module_id,version")).rows,ledger);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_termination_faces')).rows[0].n,0);
  const old=await call('GET',f.path);assert.equal(old.links.length,2);for(const l of old.links){assert.equal(l.panelFace,'unknown');assert.equal(l.faceRevision,0);}
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{applied:[],failed:[]});
 }finally{await pool.end();await rm(temp,{recursive:true,force:true});}
});

test('Explicit per-termination faces preserve topology and enforce scoped optimistic writes',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[],call=handler(pool,audits);
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);
  const f=await fixture(pool,call);await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('face-viewer','face-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('face-viewer','face-a')");
  const read=()=>call('GET',f.path),links=(await read()).links,target=links.find(l=>l.b.port===3),other=links.find(l=>l.b.port===4),url=f.path+'/connections/'+target.id;
  const trace=()=>call('GET',f.path+'/trace?panelId='+f.panel.id+'&port=3',null,viewer);
  await t.test('Unknown stays unknown until explicit review; recording rear changes no endpoints or neighbouring port',async()=>{
   const before=await snapshot(pool),initial=await trace();assert.equal(initial.origin.face,'unknown');
   assert.deepEqual(await call('PUT',url,{panelFace:'rear',faceRevision:0}),{status:200,id:target.id,panelFace:'rear',faceRevision:1});
   assert.deepEqual(await snapshot(pool),before);const current=(await read()).links;assert.deepEqual(current.find(l=>l.id===other.id),other);assert.equal(current.find(l=>l.id===target.id).panelFace,'rear');
   const now=await trace();assert.equal(now.origin.face,'rear');assert.deepEqual(now.directions[0].hops.slice(1),initial.directions[0].hops.slice(1));assert.equal(now.directions[0].reason,initial.directions[0].reason);
   const log=audits.find(a=>a[1]==='fiber-planner.optical.termination.face');assert.equal(log[4].before,'unknown');assert.equal(log[4].after,'rear');assert.equal(log[4].connection.b.port,3);
  });
  await t.test('Stale writes fail; returning to unknown retains a monotonic revision and trace reports the saved face',async()=>{
   await assert.rejects(call('PUT',url,{panelFace:'front',faceRevision:0}),{status:409});
   await call('PUT',url,{panelFace:'front',faceRevision:1});assert.equal((await trace()).origin.face,'front');
   const coreTrace=await call('GET','/optical/'+f.points[0].id+'/trace?cableId='+f.cable.id+'&endSide=start&core=1');assert.equal(coreTrace.directions[0].hops.at(-1).face,'front');
   await call('PUT',url,{panelFace:'unknown',faceRevision:2});assert.equal((await trace()).origin.face,'unknown');
   assert.equal((await read()).links.find(l=>l.id===target.id).faceRevision,3);await assert.rejects(call('PUT',url,{panelFace:'rear',faceRevision:0}),{status:409});
  });
  await t.test('Viewer, blocked module, wrong point/company and invalid payload cannot write face evidence',async()=>{
   const before=(await read()).links;
   await assert.rejects(call('PUT',url,{panelFace:'rear',faceRevision:3},viewer),{status:403});await assert.rejects(call('PUT',url,{panelFace:'rear',faceRevision:3},{...admin,blocked:true}),{status:403});
   for(const p of [f.points[0],f.points[2]])await assert.rejects(call('PUT','/optical/'+p.id+'/connections/'+target.id,{panelFace:'rear',faceRevision:3}),{status:404});
   for(const body of [{panelFace:'left',faceRevision:3},{panelFace:'rear'},{panelFace:'rear',faceRevision:-1},{panelFace:'front',faceRevision:3,panelId:f.panel.id}])await assert.rejects(call('PUT',url,body),{status:400});
   assert.deepEqual((await read()).links,before);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent PostgreSQL face reviews accept only one writer at the same revision',async()=>{
   const out=await Promise.allSettled(['front','rear'].map(panelFace=>call('PUT',url,{panelFace,faceRevision:3})));assert.equal(out.filter(r=>r.status==='fulfilled').length,1);assert.equal(out.find(r=>r.status==='rejected').reason.status,409);
   assert.equal((await read()).links.find(l=>l.id===target.id).faceRevision,4);assert.deepEqual((await read()).links.find(l=>l.id===other.id),other);
  });
  await t.test('Deleting a link removes only its face evidence; a replacement starts unknown with a new identity',async()=>{
   await call('DELETE',url);assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_termination_faces WHERE link_id=$1',[target.id])).rows[0].n,0);
   await call('POST',f.path+'/links',{a:{...f.mapping.a,last:1},b:{...f.mapping.b,last:3}});
   const replacement=(await read()).links.find(l=>l.b.port===3);assert.notEqual(replacement.id,target.id);assert.equal(replacement.panelFace,'unknown');assert.equal(replacement.faceRevision,0);
   await assert.rejects(call('PUT',url,{panelFace:'front',faceRevision:3}),{status:404});assert.deepEqual((await read()).links.find(l=>l.id===other.id),other);
  });
 }finally{await pool.end();}
});

