import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
test('route bends are independent per map, scoped and revision guarded',async t=>{
 let pool;if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fg-admin',role:'admin'},reader={id:'fg-reader',role:'viewer'},space={id:'fg-space',role:'viewer'},none={id:'fg-none',role:'viewer'},audits=[];
 const denied=()=>Object.assign(new Error('Forbidden'),{status:403});
 const context={pool,json:(_r,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},requireModuleAccess:async u=>{if(!u||(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount))throw denied();},audit:async(...a)=>audits.push(a)};
 let module=createModule(context);const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const map=code=>({code,name:code,notes:'',background:dataUrl(fixturePng())}),point=code=>({code,name:code,kind:'waypoint',status:'planned',location:'',notes:''});
 let a,b,c,m1,m2,foreign,route,cable,g1,g2;
 const path=m=>'/maps/'+m.id+'/routes/'+route.id+'/geometry',payload=(g,segments=g.segments)=>({revision:g.revision,mapRevision:g.mapRevision,routeRevision:g.routeRevision,segments});
 const segment=(from,to,x=.3)=>({fromStepId:from.id,toStepId:to.id,bends:[{x,y:.7},{x:.6,y:.7}]});
 const routeBody=r=>({code:r.code,name:r.name,notes:r.notes,revision:r.revision,allowRepeatedPoints:r.allowRepeatedPoints,steps:r.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:r.cables.map(c=>c.id)});
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('fg-a','Geometry fixture A',NULL),('fg-b','Geometry fixture B','fg-a')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fg-reader','fg-a'),('fg-none','fg-a')");await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('fg-space-a','fg-a','LAN','192.0.2.0/24')");await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('fg-space','fg-space-a')");await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('fg-reader','fiber-planner'),('fg-space','fiber-planner')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  await t.test('stored bends differ on two maps without changing route, map, point or cable identity',async()=>{
   const made=[];for(const code of ['A','B','C'])made.push((await call('POST','/points?companyId=fg-a',point(code))).item);[a,b,c]=made;
   m1=(await call('POST','/maps?companyId=fg-a',map('ONE'))).item;m2=(await call('POST','/maps?companyId=fg-a',map('TWO'))).item;foreign=(await call('POST','/maps?companyId=fg-b',map('ONE'))).item;
   for(const m of [m1,m2]){const saved=(await call('PUT','/maps/'+m.id+'/placements',{revision:1,placements:[a,b,c].map((p,i)=>({pointId:p.id,x:.2+i*.3,y:.2}))})).item;Object.assign(m,saved);}
   cable=(await call('POST','/cables?companyId=fg-a',{code:'C-24',name:'Cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12,12]})).item;
   route=(await call('POST','/routes?companyId=fg-a',{code:'R-1',name:'Route',notes:'',steps:[a,b,c].map(p=>({pointId:p.id})),cableIds:[cable.id],allowRepeatedPoints:false})).item;
   g1=(await call('GET',path(m1))).item;g2=(await call('GET',path(m2))).item;assert.equal(g1.revision,0);
   g1=(await call('PUT',path(m1),payload(g1,[segment(route.steps[0],route.steps[1])]))).item;
   g2=(await call('PUT',path(m2),payload(g2,[segment(route.steps[0],route.steps[1],.9)]))).item;
   assert.notDeepEqual(g1.segments,g2.segments);assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);assert.deepEqual((await call('GET','/routes/'+route.id)).item,route);assert.deepEqual((await call('GET','/cables/'+cable.id)).item,cable);
   module=createModule(context);assert.deepEqual((await call('GET',path(m1))).item,g1);
  });
  await t.test('invalid coordinates, duplicate/nonadjacent/foreign occurrences and stale revisions reject without partial writes',async()=>{
   const s=g1.segments[0],invalid=[payload(g1,[{...s,bends:[{x:2,y:.5}]}]),payload(g1,[{...s,bends:[{x:null,y:.5}]}]),payload(g1,[s,s]),payload(g1,[segment(route.steps[0],route.steps[2])]),payload(g1,[{...s,toStepId:a.id}]),payload({...g1,revision:0}),payload({...g1,mapRevision:1}),payload({...g1,routeRevision:123}),{...payload(g1),companyId:'fg-b'}];
   for(const body of invalid){const count=audits.length;await assert.rejects(call('PUT',path(m1),body));assert.deepEqual((await call('GET',path(m1))).item,g1);assert.equal(audits.length,count);}
   await assert.rejects(pool.query('INSERT INTO fiber_planner_map_routes(map_id,route_id,company_id,route_revision) VALUES($1,$2,$3,1)',[foreign.id,route.id,'fg-b']),{code:'23503'});
  });
  await t.test('transaction failure after geometry insert rolls back content and revision',async()=>{
   let wrote=false;const broken=createModule({...context,pool:{query:pool.query.bind(pool),connect:async()=>{const client=await pool.connect();return {query:async(...args)=>{if(wrote&&args[0].startsWith('SELECT m.company_id'))throw new Error('Synthetic post-write failure');const r=await client.query(...args);if(args[0].startsWith('INSERT INTO fiber_planner_map_routes'))wrote=true;return r;},release:()=>client.release()};}}});
   const count=audits.length;await assert.rejects(broken.handle({method:'PUT',body:payload(g1,[])},{},new URL('http://fixture/api/fiber-planner'+path(m1)),admin),/Synthetic post-write failure/);assert.deepEqual((await call('GET',path(m1))).item,g1);assert.equal(audits.length,count);
  });
  await t.test('placement removal blocks new geometry across the gap and retains old geometry without changing the route',async()=>{
   m1=(await call('PUT','/maps/'+m1.id+'/placements',{revision:m1.revision,placements:m1.placements.filter(p=>p.pointId!==b.id).map(p=>({id:p.id,pointId:p.pointId,x:p.x,y:p.y}))})).item;
   g1=(await call('GET',path(m1))).item;await assert.rejects(call('PUT',path(m1),payload(g1)),{status:409});assert.deepEqual((await call('GET',path(m1))).item,g1);assert.deepEqual((await call('GET','/routes/'+route.id)).item,route);
  });
  await t.test('reorder marks saved bends stale without silently deleting them; explicit clear is scoped to one map',async()=>{
   const old=g1.segments;route=(await call('PUT','/routes/'+route.id,{...routeBody(route),steps:routeBody(route).steps.reverse()})).item;
   g1=(await call('GET',path(m1))).item;assert.equal(g1.stale,true);assert.deepEqual(g1.segments,old);await assert.rejects(call('PUT',path(m1),payload(g1)),{status:409});
   g1=(await call('PUT',path(m1),payload(g1,[]))).item;assert.equal(g1.stale,false);assert.deepEqual(g1.segments,[]);assert.deepEqual((await call('GET',path(m2))).item.segments,g2.segments);
  });
  await t.test('module/company authorization, viewer writes and revoked/archive scope apply to geometry',async()=>{
   assert.equal((await call('GET',path(m2),null,reader)).canEdit,false);
   for(const user of [reader,space])await assert.rejects(call('GET',path(foreign),null,user),{status:404});
   await assert.rejects(call('GET',path(m2),null,space),{status:404});await assert.rejects(call('GET',path(m2),null,none),{status:403});await assert.rejects(call('PUT',path(m2),payload(g2),reader),{status:403});
   await pool.query("DELETE FROM user_company_access WHERE user_id='fg-reader'");await assert.rejects(call('GET',path(m2),null,reader),{status:404});
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='fg-a'");await assert.rejects(call('GET',path(m2)),{status:404});await pool.query("UPDATE companies SET deleted_at=NULL WHERE id='fg-a'");
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('two writers on the same initial geometry revision yield one success and one conflict',async()=>{
   const before=(await call('GET',path(m2))).item,results=await Promise.allSettled([[],[segment(route.steps[0],route.steps[1])]].map(s=>call('PUT',path(m2),payload(before,s))));
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  });
  await t.test('map deletion removes only its geometry; shared route and other map survive',async()=>{
   const before=(await call('GET',path(m2))).item;await call('DELETE','/maps/'+m1.id,{revision:m1.revision});assert.equal((await pool.query('SELECT 1 FROM fiber_planner_map_routes WHERE map_id=$1',[m1.id])).rowCount,0);assert.deepEqual((await call('GET',path(m2))).item,before);assert.equal((await call('GET','/routes/'+route.id)).item.id,route.id);assert.deepEqual((await call('GET','/cables/'+cable.id)).item,cable);
  });
 }finally{await pool.end();}
});
