import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {buildLayout} from '../../modules/fiber-planner/engine.mjs';
const cable=code=>({code,name:'Marked cable',fiberType:'MM',routeColor:'#317abc',notes:'Documented notes',tubes:[24,24],coreMarkers:[{default:'black ring',black:'white ring'}]});
const denied=()=>Object.assign(new Error('Forbidden'),{status:403});
test('Cable copy and guarded deletion preserve references and independent identity',async t=>{
 let pool,db;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fl-admin',role:'admin'},reader={id:'fl-reader',role:'viewer'},space={id:'fl-space',role:'viewer'},none={id:'fl-none',role:'viewer'},audits=[];
 const context={pool,json:(_res,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},
  requireModuleAccess:async u=>{if(!u||(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount))throw denied();},audit:async(...a)=>audits.push(a)};
 let module=createModule(context);
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const path=c=>'/cables/'+c.id,copy=(c,code)=>({revision:c.revision,code,name:'Copy '+code});
 const snapshot=async()=>Object.fromEntries(await Promise.all(['fiber_planner_cables','fiber_planner_routes','fiber_planner_route_steps','fiber_planner_route_cables','fiber_planner_route_cable_sections'].map(async table=>[table,(await pool.query('SELECT * FROM '+table+' ORDER BY 1')).rows])));
 let source,cloned,foreign,whole,partial,routeMeta,seeded=false;
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('fl-a','Lifecycle A',NULL),('fl-b','Private B','fl-a')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fl-reader','fl-a'),('fl-none','fl-a')");
  await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('fl-space-a','fl-a','LAN','192.0.2.0/24')");
  await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('fl-space','fl-space-a')");
  await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('fl-reader','fiber-planner'),('fl-space','fiber-planner')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  seeded=true;
  source=(await call('POST','/cables?companyId=fl-a',cable('SOURCE'))).item;
  foreign=(await call('POST','/cables?companyId=fl-b',cable('SOURCE'))).item;
  const points=[];for(const code of ['A','B'])points.push((await call('POST','/points?companyId=fl-a',{code,name:code,kind:'manhole',status:'planned',location:'Synthetic',notes:''})).item);
  const route=code=>({code,name:code,notes:'',allowRepeatedPoints:false,steps:points.map(p=>({pointId:p.id})),cableIds:[]});
  whole=(await call('POST','/routes?companyId=fl-a',{...route('WHOLE'),cableIds:[source.id]})).item;
  partial=(await call('POST','/routes?companyId=fl-a',route('PARTIAL'))).item;
  const segments=[{fromStepId:partial.steps[0].id,toStepId:partial.steps[1].id}];
  await call('PUT','/routes/'+partial.id+'/cable-sections',{revision:0,routeRevision:partial.revision,assignments:[{cableId:source.id,segments}]});
  routeMeta=r=>({code:r.code,name:r.name,notes:r.notes,revision:r.revision,allowRepeatedPoints:r.allowRepeatedPoints,steps:r.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:r.cables.map(c=>c.id)});
  await t.test('preview lists whole and partial route usage; stale sections still protect identity',async()=>{
   const preview=await call('GET',path(source)+'/delete-preview');assert.equal(preview.canDelete,false);assert.equal(preview.hasMore,false);
   assert.deepEqual(preview.references.map(r=>[r.code,r.kind]),[['PARTIAL','sections'],['WHOLE','whole']]);
   partial=(await call('PUT','/routes/'+partial.id,{...routeMeta(partial),steps:routeMeta(partial).steps.reverse()})).item;
   assert.equal((await call('GET','/routes/'+partial.id+'/cable-sections')).item.stale,true);
   const before=await snapshot();await assert.rejects(call('DELETE',path(source),{revision:source.revision}),{status:409});assert.deepEqual(await snapshot(),before);
  });
  await t.test('copy retains explicit profile and details but gets independent cable/core IDs and no references',async()=>{
   const before=await snapshot();cloned=(await call('POST',path(source)+'/copy',copy(source,'COPY'))).item;
   assert.notEqual(cloned.id,source.id);assert.equal(cloned.revision,1);assert.equal(cloned.companyId,source.companyId);
   for(const k of ['profile','notes','fiberType','routeColor'])assert.deepEqual(cloned[k],source[k]);
   const ids=c=>buildLayout({cableId:c.id,...c.profile}).flatMap(t=>t.cores.map(c=>c.id));const original=new Set(ids(source));
   assert.equal(ids(cloned).some(id=>original.has(id)),false);assert.equal(ids(cloned).length,48);
   const preview=await call('GET',path(cloned)+'/delete-preview');assert.equal(preview.canDelete,true);assert.deepEqual(preview.references,[]);
   const after=await snapshot();assert.deepEqual(after.fiber_planner_cables.filter(c=>c.id!==cloned.id),before.fiber_planner_cables);
   for(const key of Object.keys(before).filter(k=>k!=='fiber_planner_cables'))assert.deepEqual(after[key],before[key]);
   assert.equal(audits.at(-1)[1],'fiber-planner.cable.copy');assert.equal(audits.at(-1)[4].detail.sourceId,source.id);
   module=createModule(context);assert.deepEqual((await call('GET',path(cloned))).item,cloned);
  });
  await t.test('duplicate, malformed, stale and cross-company override copies write nothing',async()=>{
   const before=await snapshot(),count=audits.length;
   await assert.rejects(call('POST',path(source)+'/copy',copy(source,'COPY')),{status:409});
   for(const bad of [{revision:0},{code:''},{name:'x'.repeat(121)},{companyId:'fl-b'},{profile:{total:1}},{tubes:[1]}])await assert.rejects(call('POST',path(source)+'/copy',{...copy(source,'BAD'),...bad}),{status:400});
   await assert.rejects(call('POST',path(source)+'/copy',{...copy(source,'STALE'),revision:source.revision+1}),{status:409});
   for(const method of ['GET','PUT','DELETE'])await assert.rejects(call(method,path(source)+'/copy',copy(source,'BAD')),{status:405});
   assert.deepEqual(await snapshot(),before);assert.equal(audits.length,count);
  });
  await t.test('module/company scope applies to reference preview and every mutation',async()=>{
   assert.equal((await call('GET',path(source)+'/delete-preview',null,reader)).references.length,2);
   for(const u of [reader,space])await assert.rejects(call('GET',path(foreign)+'/delete-preview',null,u),{status:404});
   await assert.rejects(call('GET',path(source)+'/delete-preview',null,space),{status:404});
   await assert.rejects(call('GET',path(source)+'/delete-preview',null,none),{status:403});
   for(const u of [reader,space,none,null]){
    await assert.rejects(call('POST',path(source)+'/copy',copy(source,'DENIED'),u),{status:403});
    await assert.rejects(call('DELETE',path(source),{revision:source.revision},u),{status:403});
   }
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='fl-b'");
   await assert.rejects(call('POST',path(foreign)+'/copy',copy(foreign,'PRIVATE')),{status:404});
   await assert.rejects(call('DELETE',path(foreign),{revision:1}),{status:404});
  });
  await t.test('a route attached after preview blocks deletion without orphaning or silently unlinking',async()=>{
   assert.equal((await call('GET',path(cloned)+'/delete-preview')).canDelete,true);
   whole=(await call('PUT','/routes/'+whole.id,{...routeMeta(whole),cableIds:[source.id,cloned.id]})).item;
   const before=await snapshot();await assert.rejects(call('DELETE',path(cloned),{revision:1}),{status:409});assert.deepEqual(await snapshot(),before);
   whole=(await call('PUT','/routes/'+whole.id,{...routeMeta(whole),cableIds:[source.id]})).item;
  });
  await t.test('storage interruption rolls back copy and delete and emits no success audit',async()=>{
   const original=pool.connect.bind(pool),before=await snapshot(),count=audits.length;
   for(const [operation,method,url,body] of [['INSERT INTO fiber_planner_cables','POST',path(source)+'/copy',copy(source,'FAULT')],['DELETE FROM fiber_planner_cables','DELETE',path(cloned),{revision:1}]]){
    pool.connect=async()=>{const client=await original();return {query:async(sql,params)=>{const result=await client.query(sql,params);if(sql.includes(operation))throw Error('Synthetic storage interruption');return result;},release:()=>client.release()};};
    try{await assert.rejects(call(method,url,body),/Synthetic storage interruption/);}finally{pool.connect=original;}
    assert.deepEqual(await snapshot(),before);assert.equal(audits.length,count);
   }
  });
  await t.test('stale deletion is rejected; confirmed unused deletion preserves other assets and audit',async()=>{
   await assert.rejects(call('DELETE',path(cloned),{revision:2}),{status:409});
   await assert.rejects(call('DELETE',path(cloned),{revision:1,force:true}),{status:400});
   const before=await snapshot();assert.equal((await call('DELETE',path(cloned),{revision:1})).deleted,true);
   const after=await snapshot();assert.deepEqual(after.fiber_planner_cables,before.fiber_planner_cables.filter(c=>c.id!==cloned.id));
   for(const key of Object.keys(before).filter(k=>k!=='fiber_planner_cables'))assert.deepEqual(after[key],before[key]);
   assert.equal(audits.at(-1)[1],'fiber-planner.cable.delete');assert.equal(audits.at(-1)[2],'fiber_planner_cable');
   await assert.rejects(call('GET',path(cloned)),{status:404});await assert.rejects(call('DELETE',path(cloned),{revision:1}),{status:404});
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('PostgreSQL concurrent reference insertion wins safely against deletion',async()=>{
   const target=(await call('POST',path(source)+'/copy',copy(source,'RACE'))).item;
   const client=await pool.connect();let deleting;
   try{
    await client.query('BEGIN');await client.query('INSERT INTO fiber_planner_route_cables(route_id,company_id,cable_id) VALUES($1,$2,$3)',[whole.id,target.companyId,target.id]);
    deleting=assert.rejects(call('DELETE',path(target),{revision:1}),{status:409});
    await client.query('COMMIT');await deleting;
    assert.equal((await call('GET',path(target)+'/delete-preview')).canDelete,false);
   }finally{await client.query('ROLLBACK');client.release();}
  });
 }finally{
  try{
   // The CI files share one PostgreSQL database. Remove only this fixture's
   // records, so later suites see their own company counts regardless of order.
   if(seeded){
    const ids=['fl-a','fl-b'];
    for(const table of ['fiber_planner_route_cable_sections','fiber_planner_route_section_versions','fiber_planner_route_cables','fiber_planner_route_steps','fiber_planner_routes','fiber_planner_points','fiber_planner_cables'])await pool.query('DELETE FROM '+table+' WHERE company_id=ANY($1::text[])',[ids]);
    await pool.query('DELETE FROM users WHERE id=ANY($1::text[])',[[admin.id,reader.id,space.id,none.id]]);
    await pool.query('DELETE FROM address_spaces WHERE company_id=ANY($1::text[])',[ids]);
    await pool.query('DELETE FROM routing_domains WHERE company_id=ANY($1::text[])',[ids]);
    await pool.query('DELETE FROM companies WHERE id=ANY($1::text[])',[ids]);
   }
  }finally{await pool.end();}
 }
});
