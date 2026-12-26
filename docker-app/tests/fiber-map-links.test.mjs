import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
const denied=()=>Object.assign(new Error('Forbidden'),{status:403}),background=dataUrl(fixturePng());
test('Explicit map links retain canonical anchors without changing physical continuity',async t=>{
 let pool,db;if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'ml-admin',role:'admin'},reader={id:'ml-reader',role:'viewer'},space={id:'ml-space',role:'viewer'},none={id:'ml-none',role:'viewer'},audits=[];
 const context={pool,json:(_r,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},
 requireModuleAccess:async u=>{if(!u||(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount))throw denied();},audit:async(...a)=>audits.push(a)};
 let module=createModule(context);const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const point=async code=>(await call('POST','/points?companyId=ml-a',{code,name:'Point '+code,kind:'building',status:'planned',location:'Fixture',notes:''})).item;
 const map=async(code,companyId='ml-a')=>(await call('POST','/maps?companyId='+companyId,{code,name:'Map '+code,notes:'Fixture',background})).item;
 const place=async(m,points)=>(await call('PUT','/maps/'+m.id+'/placements',{revision:m.revision,placements:points.map((p,i)=>({pointId:p.id,x:.2+i*.2,y:.4}))})).item;
 const body=(s,target,source,targetPoint,name='Building entry')=>({name,sourcePointId:source.id,targetMapId:target.id,targetPointId:targetPoint.id,sourceRevision:s.revision,targetRevision:target.revision});
 let a,b,c,m1,m2,m3,foreign,cable,route,first,second;
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('ml-a','Link fixture A',NULL),('ml-b','Link fixture B','ml-a')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('ml-reader','ml-a'),('ml-none','ml-a')");
  await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('ml-space-a','ml-a','LAN','192.0.2.0/24')");await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('ml-space','ml-space-a')");
  await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('ml-reader','fiber-planner'),('ml-space','fiber-planner')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  a=await point('CAMPUS-ENTRY');b=await point('FLOOR-ENTRY');c=await point('ROOM-ENTRY');
  m1=await place(await map('CAMPUS'),[a,b]);m2=await place(await map('FLOOR'),[a,b,c]);m3=await place(await map('ROOM'),[c]);foreign=await map('PRIVATE','ml-b');
  cable=(await call('POST','/cables?companyId=ml-a',{code:'ML-C96',name:'Cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(8).fill(12)})).item;
  route=(await call('POST','/routes?companyId=ml-a',{code:'ML-R1',name:'Route',notes:'',steps:[{pointId:a.id},{pointId:b.id}],cableIds:[cable.id],allowRepeatedPoints:false})).item;
  await t.test('links persist across module restart with distinct source/entry anchors and multiple entrances',async()=>{
   first=(await call('POST','/maps/'+m1.id+'/links',body(m1,m2,a,b))).item;
   second=(await call('POST','/maps/'+m1.id+'/links',body(m1,m2,b,a,'Second entrance'))).item;
   assert.equal(first.sourcePointId,a.id);assert.equal(first.targetPointId,b.id);assert.equal(first.targetMapCode,'FLOOR');
   assert.notEqual(first.id,second.id);module=createModule(context);
   for(const m of [m1,m2])assert.equal((await call('GET','/maps/'+m.id+'/links')).items.length,2);
   assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);assert.deepEqual((await call('GET','/maps/'+m2.id)).item,m2);
   assert.deepEqual((await call('GET','/routes/'+route.id)).item,route);assert.deepEqual((await call('GET','/cables/'+cable.id)).item,cable);
  });
  await t.test('missing, foreign, duplicate, self-map and stale anchors are rejected without writes or audit',async()=>{
   const before=await call('GET','/maps/'+m1.id+'/links'),count=audits.length;
   for(const input of [body(m1,m2,a,b),body(m1,foreign,a,b),body(m1,m1,a,b),{...body(m1,m2,a,c),sourceRevision:1},{...body(m1,m2,a,c),targetRevision:1},{...body(m1,m2,a,c),targetPointId:randomUUID()},{...body(m1,m2,a,c),sourcePointId:c.id},{...body(m1,m2,a,c),companyId:'ml-b'},{...body(m1,m2,a,c),name:''}])await assert.rejects(call('POST','/maps/'+m1.id+'/links',input));
   assert.deepEqual(await call('GET','/maps/'+m1.id+'/links'),before);assert.equal(audits.length,count);
   await assert.rejects(pool.query('INSERT INTO fiber_planner_map_links(id,company_id,source_map_id,source_point_id,target_map_id,target_point_id,name) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),'ml-b',m1.id,a.id,m2.id,c.id,'Invalid company']),{code:'23503'});
  });
  await t.test('linked placement removal fails atomically; moving anchors retains link identity and points',async()=>{
   const count=audits.length;
   await assert.rejects(call('PUT','/maps/'+m1.id+'/placements',{revision:m1.revision,placements:[]}),{status:409,message:'Point is an entry/exit anchor. Remove its map links first.'});
   assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);assert.equal(audits.length,count);
   await assert.rejects(call('DELETE','/points/'+a.id,{revision:a.revision}),{status:409});
   m1=(await call('PUT','/maps/'+m1.id+'/placements',{revision:m1.revision,placements:m1.placements.map(p=>({id:p.id,pointId:p.pointId,x:.8,y:p.y}))})).item;
   assert.ok((await call('GET','/maps/'+m1.id+'/links')).items.some(l=>l.id===first.id));
  });
  await t.test('post-insert failure rolls back the link and creates no audit',async()=>{
   const count=audits.length;let inserted=false;
   const broken=createModule({...context,pool:{query:pool.query.bind(pool),connect:async()=>{const client=await pool.connect();return {query:async(...args)=>{if(inserted&&args[0].startsWith('SELECT l.id'))throw new Error('Synthetic link read failure');const r=await client.query(...args);if(args[0].startsWith('INSERT INTO fiber_planner_map_links'))inserted=true;return r;},release:()=>client.release()};}}});
   await assert.rejects(broken.handle({method:'POST',body:body(m2,m3,c,c)},{},new URL('http://fixture/api/fiber-planner/maps/'+m2.id+'/links'),admin),/Synthetic link read failure/);
   assert.deepEqual((await call('GET','/maps/'+m3.id+'/links')).items,[]);assert.equal(audits.length,count);
  });
  await t.test('company/module permission checks precede navigation and deny all viewer writes',async()=>{
   assert.equal((await call('GET','/maps/'+m1.id+'/links',null,reader)).canEdit,false);
   for(const u of [reader,space])await assert.rejects(call('GET','/maps/'+foreign.id+'/links',null,u),{status:404});
   await assert.rejects(call('GET','/maps/'+m1.id+'/links',null,space),{status:404});
   for(const u of [none,null])await assert.rejects(call('GET','/maps/'+m1.id+'/links',null,u),{status:403});
   await assert.rejects(call('POST','/maps/'+m2.id+'/links',body(m2,m3,c,c),reader),{status:403});
   await assert.rejects(call('DELETE','/maps/'+m1.id+'/links/'+first.id,{revision:first.revision},reader),{status:403});
   await pool.query("DELETE FROM user_company_access WHERE user_id='ml-reader'");await assert.rejects(call('GET','/maps/'+m1.id+'/links',null,reader),{status:404});
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='ml-b'");await assert.rejects(call('GET','/maps/'+foreign.id+'/links'),{status:404});
  });
  await t.test('explicit unlink retains maps/placements/routes/cable IDs; stale deletion is rejected',async()=>{
   await assert.rejects(call('DELETE','/maps/'+m1.id+'/links/'+first.id,{revision:2}),{status:409});
   await assert.rejects(call('DELETE','/maps/'+m2.id+'/links/'+first.id,{revision:1}),{status:404});
   await call('DELETE','/maps/'+m1.id+'/links/'+first.id,{revision:1});
   assert.equal((await call('GET','/maps/'+m1.id+'/links')).items.length,1);
   assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);assert.deepEqual((await call('GET','/maps/'+m2.id)).item,m2);
   assert.deepEqual((await call('GET','/routes/'+route.id)).item,route);assert.deepEqual((await call('GET','/cables/'+cable.id)).item,cable);
  });
  await t.test('deleting a map removes only its navigation links; remaining map anchors and physical records survive',async()=>{
   const toRoom=(await call('POST','/maps/'+m2.id+'/links',body(m2,m3,c,c))).item;
   await call('DELETE','/maps/'+m1.id,{revision:m1.revision});
   assert.deepEqual((await call('GET','/maps/'+m2.id+'/links')).items,[toRoom]);
   assert.deepEqual((await call('GET','/maps/'+m2.id)).item,m2);
   assert.equal((await call('GET','/points/'+a.id)).item.id,a.id);assert.deepEqual((await call('GET','/routes/'+route.id)).item,route);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('competing link creation commits once and a failed writer cannot erase the winner',async()=>{
   const results=await Promise.allSettled([1,2].map(()=>call('POST','/maps/'+m2.id+'/links',body(m2,m3,a,c,'Concurrent'))));
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
   assert.equal((await call('GET','/maps/'+m2.id+'/links')).items.length,2);
  });
 }finally{await pool.end();}
});
