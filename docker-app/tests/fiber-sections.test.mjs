import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
const denied=()=>Object.assign(new Error('Forbidden'),{status:403});
const point=(code,kind='manhole')=>({code,name:'Point '+code,kind,status:'planned',location:'Synthetic campus',notes:''});
const cable=code=>({code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12,12]});
const route=(code,points,cableIds=[])=>({code,name:'Route '+code,notes:'Documented route only',steps:points.map(p=>({pointId:p.id})),cableIds,allowRepeatedPoints:false});
const update=item=>({code:item.code,name:item.name,notes:item.notes,revision:item.revision,allowRepeatedPoints:item.allowRepeatedPoints,
 steps:item.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:item.cables.map(c=>c.id)});
test('Partial cable sections persist independently with scope, concurrency and stale guards',async t=>{
 let pool,db;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fs-admin',role:'admin'},reader={id:'fs-reader',role:'viewer'},space={id:'fs-space',role:'viewer'},none={id:'fs-none',role:'viewer'},audits=[];
 const context={pool,json:(_res,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},
  requireModuleAccess:async u=>{if(!u||(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount))throw denied();},audit:async(...a)=>audits.push(a)};
 let module=createModule(context);
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 let a,b,c,foreign,f1,f2,r1,r2,doc;
 const path=()=>'/routes/'+r1.id+'/cable-sections';
 const pair=(i,j=i+1)=>({fromStepId:r1.steps[i].id,toStepId:r1.steps[j].id});
 const payload=(assignments=doc.assignments)=>({revision:doc.revision,routeRevision:r1.revision,assignments:assignments.map(a=>({cableId:a.cableId,segments:a.segments}))});
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('fs-a','Section fixture A',NULL),('fs-b','Section fixture B','fs-a')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fs-reader','fs-a'),('fs-none','fs-a')");
  await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('fs-space-a','fs-a','LAN','192.0.2.0/24')");
  await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('fs-space','fs-space-a')");
  await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('fs-reader','fiber-planner'),('fs-space','fiber-planner')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];
  assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  await t.test('two cables share one section and repeated point visits stay distinct across reload',async()=>{
   const points=[];for(const code of ['A','B','C'])points.push((await call('POST','/points?companyId=fs-a',point(code))).item);[a,b,c]=points;
   f1=(await call('POST','/cables?companyId=fs-a',cable('C-A'))).item;f2=(await call('POST','/cables?companyId=fs-a',cable('C-B'))).item;
   foreign=(await call('POST','/cables?companyId=fs-b',cable('C-A'))).item;
   r1=(await call('POST','/routes?companyId=fs-a',{...route('R-A',[a,b,a,c]),allowRepeatedPoints:true})).item;
   doc=(await call('GET',path())).item;assert.equal(doc.revision,0);
   const before=structuredClone(r1);
   doc=(await call('PUT',path(),payload([{cableId:f1.id,segments:[pair(0),pair(2)]},{cableId:f2.id,segments:[pair(2)]}]))).item;
   assert.equal(doc.stale,false);assert.equal(doc.assignments.length,2);assert.equal(doc.assignments[0].segments.length,2);
   module=createModule(context);assert.deepEqual((await call('GET',path())).item,doc);assert.deepEqual((await call('GET','/routes/'+r1.id)).item,before);
   assert.deepEqual((await call('GET','/cables/'+f1.id)).item,f1);assert.deepEqual((await call('GET','/cables/'+f2.id)).item,f2);
  });
  await t.test('invalid, foreign, duplicate, nonadjacent and stale requests never write or audit',async()=>{
   const one={cableId:f1.id,segments:[pair(0)]};
   for(const body of [payload([{...one,cableId:foreign.id}]),payload([one,one]),payload([{...one,segments:[pair(0),pair(0)]}]),payload([{...one,segments:[]}]),payload([{...one,segments:[pair(0,2)]}]),payload([{...one,segments:[{...pair(0),toStepId:a.id}]}]),{...payload(),revision:0},{...payload(),routeRevision:100},{...payload(),companyId:'fs-b'}]){
    const count=audits.length;await assert.rejects(call('PUT',path(),body));assert.deepEqual((await call('GET',path())).item,doc);assert.equal(audits.length,count);
   }
   await assert.rejects(pool.query('INSERT INTO fiber_planner_route_cable_sections(route_id,company_id,cable_id,segments) VALUES($1,$2,$3,$4::jsonb)',[r1.id,'fs-a',foreign.id,JSON.stringify([pair(0)])]),{code:'23503'});
  });
  await t.test('failed second assignment rolls back deletion, insertion and revision',async()=>{
   let wrote=false;const broken=createModule({...context,pool:{query:pool.query.bind(pool),connect:async()=>{const client=await pool.connect();return {query:async(...args)=>{if(wrote&&args[0].startsWith('INSERT INTO fiber_planner_route_cable_sections'))throw new Error('Synthetic section write failure');const r=await client.query(...args);if(args[0].startsWith('INSERT INTO fiber_planner_route_cable_sections'))wrote=true;return r;},release:()=>client.release()};}}});
   const before=audits.length;await assert.rejects(broken.handle({method:'PUT',body:payload()},{},new URL('http://fixture/api/fiber-planner'+path()),admin),/Synthetic section write failure/);assert.deepEqual((await call('GET',path())).item,doc);assert.equal(audits.length,before);
  });
  await t.test('whole-route assignment cannot override partial assignment in either direction',async()=>{
   await assert.rejects(call('PUT','/routes/'+r1.id,{...update(r1),cableIds:[f1.id]}),{status:409});
   r2=(await call('POST','/routes?companyId=fs-a',route('R-B',[a,b],[f1.id]))).item;
   await assert.rejects(call('PUT','/routes/'+r2.id+'/cable-sections',{revision:0,routeRevision:1,assignments:[{cableId:f1.id,segments:[{fromStepId:r2.steps[0].id,toStepId:r2.steps[1].id}]}]}),{status:409});
   assert.deepEqual((await call('GET','/routes/'+r1.id)).item,r1);assert.deepEqual((await call('GET',path())).item,doc);
  });
  await t.test('route reorder keeps old assignment evidence but makes it stale until explicit review',async()=>{
   const before=doc.assignments;
   r1=(await call('PUT','/routes/'+r1.id,{...update(r1),steps:update(r1).steps.reverse()})).item;
   doc=(await call('GET',path())).item;assert.equal(doc.stale,true);assert.deepEqual(doc.assignments,before);
   await assert.rejects(call('PUT',path(),payload()),{status:409});
   doc=(await call('PUT',path(),payload([{cableId:f1.id,segments:[pair(0)]}]))).item;assert.equal(doc.stale,false);
   assert.deepEqual((await call('GET','/cables/'+f1.id)).item,f1);
  });
  await t.test('viewer, Space-only, missing module, revoked and archived company boundaries',async()=>{
   assert.equal((await call('GET',path(),null,reader)).canEdit,false);await assert.rejects(call('PUT',path(),payload(),reader),{status:403});
   await assert.rejects(call('GET',path(),null,space),{status:404});await assert.rejects(call('GET',path(),null,none),{status:403});
   await pool.query("DELETE FROM user_company_access WHERE user_id='fs-reader'");await assert.rejects(call('GET',path(),null,reader),{status:404});
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='fs-a'");await assert.rejects(call('GET',path()),{status:404});await pool.query("UPDATE companies SET deleted_at=NULL WHERE id='fs-a'");
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('two writers on the same initial revision have one winner and one conflict',async()=>{
   const body=payload([{cableId:f2.id,segments:[pair(1)]}]);const results=await Promise.allSettled([call('PUT',path(),body),call('PUT',path(),body)]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);doc=(await call('GET',path())).item;
  });
  await t.test('used route deletion is guarded; explicit clear preserves the cable before deleting only the route',async()=>{
   await assert.rejects(call('DELETE','/routes/'+r1.id,{revision:r1.revision}),{status:409});
   doc=(await call('PUT',path(),payload([]))).item;assert.equal(doc.assignments.length,0);
   await call('DELETE','/routes/'+r1.id,{revision:r1.revision});assert.equal((await pool.query('SELECT 1 FROM fiber_planner_route_section_versions WHERE route_id=$1',[r1.id])).rowCount,0);
   assert.deepEqual((await call('GET','/cables/'+f1.id)).item,f1);assert.equal((await call('GET','/routes/'+r2.id)).item.id,r2.id);
  });
 }finally{await pool.end();}
});
