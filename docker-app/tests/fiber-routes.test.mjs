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
test('Shared point identity, reusable route transactions and scope protection',async t=>{
 let pool,db;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fr-admin',role:'admin'},reader={id:'fr-reader',role:'viewer'},space={id:'fr-space',role:'viewer'},none={id:'fr-none',role:'viewer'},audits=[];
 const context={pool,json:(_res,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},
  requireModuleAccess:async u=>{if(!u||(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount))throw denied();},audit:async(...a)=>audits.push(a)};
 let module=createModule(context);
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 let a,b,c,foreign,f1,f2,r1,r2;
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('fr-a','Route fixture A',NULL),('fr-b','Route fixture B','fr-a')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fr-reader','fr-a'),('fr-none','fr-a')");
  await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('fr-space-a','fr-a','LAN','192.0.2.0/24')");
  await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('fr-space','fr-space-a')");
  await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('fr-reader','fiber-planner'),('fr-space','fiber-planner')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];
  assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  await t.test('canonical points and same-company uniqueness, literal and type search',async()=>{
   a=(await call('POST','/points?companyId=fr-a',point('P-A'))).item;b=(await call('POST','/points?companyId=fr-a',point('P-B','closure'))).item;c=(await call('POST','/points?companyId=fr-a',point('P-C'))).item;
   foreign=(await call('POST','/points?companyId=fr-b',point('P-A'))).item;assert.notEqual(a.id,foreign.id);
   await assert.rejects(call('POST','/points?companyId=fr-a',point('P-A')),{status:409});
   assert.deepEqual((await call('GET','/points?companyId=fr-a&kind=closure')).items.map(p=>p.id),[b.id]);
   assert.equal((await call('GET','/points?companyId=fr-a&q=%25')).items.length,0);
   f1=(await call('POST','/cables?companyId=fr-a',cable('C-A'))).item;f2=(await call('POST','/cables?companyId=fr-a',cable('C-B'))).item;
  });
  await t.test('one route holds two existing cables and another route reuses the same physical point',async()=>{
   r1=(await call('POST','/routes?companyId=fr-a',route('R-A',[a,b,c],[f1.id,f2.id]))).item;
   r2=(await call('POST','/routes?companyId=fr-a',route('R-B',[b,c]))).item;
   assert.deepEqual(r1.steps.map(s=>s.pointId),[a.id,b.id,c.id]);assert.equal(r1.cables.length,2);
   assert.equal((await call('GET','/points/'+b.id)).item.routes.length,2);
   await call('PUT','/points/'+b.id,{...point('P-B','closure'),name:'Shared rename',revision:b.revision});
   for(const r of [r1,r2])assert.equal((await call('GET','/routes/'+r.id)).item.steps.find(s=>s.pointId===b.id).name,'Shared rename');
   assert.equal((await call('GET','/points?companyId=fr-a')).items.length,3);
  });
  await t.test('reordering preserves occurrence IDs, cable identities and profiles; stale write is atomic',async()=>{
   const before=(await pool.query('SELECT * FROM fiber_planner_cables WHERE company_id=$1 ORDER BY id',['fr-a'])).rows;
   const body=update(r1);body.steps.reverse();r1=(await call('PUT','/routes/'+r1.id,body)).item;
   assert.deepEqual(r1.steps.map(s=>s.id),body.steps.map(s=>s.id));assert.deepEqual(r1.steps.map(s=>s.pointId),[c.id,b.id,a.id]);
   await assert.rejects(call('PUT','/routes/'+r1.id,{...body,name:'Stale',steps:body.steps.slice(1)}),{status:409});
   assert.deepEqual((await call('GET','/routes/'+r1.id)).item,r1);
   assert.deepEqual((await pool.query('SELECT * FROM fiber_planner_cables WHERE company_id=$1 ORDER BY id',['fr-a'])).rows,before);
  });
  await t.test('invalid/cross-company references and reused occurrence IDs cannot partially rewrite a route',async()=>{
   const foreignCable=(await call('POST','/cables?companyId=fr-b',cable('C-A'))).item;
   for(const change of [
    {steps:[{pointId:a.id},{pointId:foreign.id}]},{cableIds:[foreignCable.id]},
    {steps:[{id:r1.steps[0].id,pointId:a.id},{pointId:b.id}]},
    {steps:[{id:r2.steps[0].id,pointId:b.id},{pointId:c.id}]},
    {code:r2.code},{companyId:'fr-b'},
    {steps:[{pointId:a.id}]},{steps:[{pointId:a.id},{pointId:a.id}]},
    {steps:[r1.steps[0],r1.steps[0]].map(s=>({id:s.id,pointId:s.pointId})),allowRepeatedPoints:true}
   ]){
    const auditCount=audits.length;await assert.rejects(call('PUT','/routes/'+r1.id,{...update(r1),...change}));
    assert.deepEqual((await call('GET','/routes/'+r1.id)).item,r1);assert.equal(audits.length,auditCount);
   }
   // The database also enforces company identity if an application check is bypassed.
   await assert.rejects(pool.query('INSERT INTO fiber_planner_route_steps(id,route_id,company_id,position,point_id) VALUES($1,$2,$3,20,$4)',[crypto.randomUUID(),r1.id,'fr-a',foreign.id]),{code:'23503'});
  });
  await t.test('intentional repeated visits get distinct stable IDs; deletion never removes shared points or cables',async()=>{
   const repeated=(await call('POST','/routes?companyId=fr-a',{...route('R-LOOP',[a,b,a]),allowRepeatedPoints:true})).item;
   assert.equal(new Set(repeated.steps.map(s=>s.id)).size,3);
   await assert.rejects(call('DELETE','/points/'+a.id,{revision:a.revision}),{status:409});
   await assert.rejects(call('DELETE','/routes/'+r1.id,{revision:r1.revision}),{status:409});
   await call('DELETE','/routes/'+repeated.id,{revision:repeated.revision});assert.equal((await call('GET','/points/'+a.id)).item.id,a.id);
   const unused=(await call('POST','/points?companyId=fr-a',point('UNUSED'))).item;
   await assert.rejects(call('DELETE','/points/'+unused.id,{revision:2}),{status:409});
   await call('DELETE','/points/'+unused.id,{revision:1});await assert.rejects(call('GET','/points/'+unused.id),{status:404});
  });
  await t.test('storage failure after a partial route rewrite rolls back metadata and every occurrence',async()=>{
   const before=(await call('GET','/routes/'+r1.id)).item,count=audits.length;
   const broken=createModule({...context,pool:{query:pool.query.bind(pool),connect:async()=>{
    const client=await pool.connect();let inserts=0;return {query:async(...args)=>{
     if(args[0].startsWith('INSERT INTO fiber_planner_route_steps')&&++inserts===2)throw new Error('Synthetic storage interruption');
     return client.query(...args);
    },release:()=>client.release()};
   }}});
   const body={...update(before),name:'Partial write must roll back',allowRepeatedPoints:true,steps:[{id:before.steps[0].id,pointId:before.steps[0].pointId},{pointId:a.id},{pointId:b.id}]};
   await assert.rejects(broken.handle({method:'PUT',body},{},new URL('http://fixture/api/fiber-planner/routes/'+r1.id),admin),/Synthetic storage interruption/);
   assert.deepEqual((await call('GET','/routes/'+r1.id)).item,before);assert.equal(audits.length,count);
  });
  await t.test('module/company authorization, revoked and archived scopes, viewer write denial',async()=>{
   assert.equal((await call('GET','/routes/'+r1.id,null,reader)).canEdit,false);
   for(const user of [reader,space])await assert.rejects(call('GET','/points/'+foreign.id,null,user),{status:404});
   for(const user of [none,null])await assert.rejects(call('GET','/routes/'+r1.id,null,user),{status:403});
   for(const k of ['points','routes']){
    await assert.rejects(call('GET','/'+k+'?companyId=fr-a',null,space),{status:404});
    await assert.rejects(call('GET','/'+k+'?companyId=fr-b',null,reader),{status:404});
    for(const method of ['POST','PUT','DELETE'])await assert.rejects(call(method,'/'+k+(method==='POST'?'?companyId=fr-a':'/'+(k==='points'?a.id:r1.id)),{},reader),{status:403});
   }
   module=createModule(context);assert.deepEqual((await call('GET','/routes/'+r1.id)).item,r1);
   await pool.query("DELETE FROM user_company_access WHERE user_id='fr-reader'");await assert.rejects(call('GET','/routes/'+r1.id,null,reader),{status:404});
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='fr-b'");await assert.rejects(call('GET','/points/'+foreign.id),{status:404});
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('concurrent PostgreSQL writers cannot both commit the same revision',async()=>{
   const current=(await call('GET','/routes/'+r1.id)).item;
   const results=await Promise.allSettled(['One','Two'].map(name=>call('PUT','/routes/'+r1.id,{...update(current),name})));
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
   assert.equal((await call('GET','/routes/'+r1.id)).item.revision,current.revision+1);
  });
 }finally{await pool.end();}
});
