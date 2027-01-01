import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {locateDistance} from '../../modules/fiber-planner/public/trace-distance.mjs';

test('Recorded per-cable spans persist without route revisions, scope leaks or optical mutations',async()=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fd-admin',role:'admin'},viewer={id:'fd-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const context={pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...a)=>audits.push(a)};
 let mod=createModule(context);
 const call=(method,path,body,user=admin)=>mod.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name) VALUES('fd-a','Distance fixture'),('fd-b','Other scope')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('fd-viewer','fd-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fd-viewer','fd-a')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];
  assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  const points=[];for(const code of ['ORIGIN','MANHOLE','ODC'])points.push((await call('POST','/points?companyId=fd-a',{code,name:code,kind:'manhole',status:'as-built',location:'',notes:''})).item);
  const mkCable=async(company,code)=>(await call('POST','/cables?companyId='+company,{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
  const [a,b,other]=[await mkCable('fd-a','A'),await mkCable('fd-a','B'),await mkCable('fd-b','A')];
  let route=(await call('POST','/routes?companyId=fd-a',{code:'R',name:'R',notes:'',allowRepeatedPoints:false,steps:points.map(p=>({pointId:p.id})),cableIds:[a.id,b.id]})).item;
  const path=cable=>'/routes/'+route.id+'/distances/'+cable.id;
  const body={revision:0,routeRevision:route.revision,spans:route.steps.slice(1).map((s,i)=>({fromStepId:route.steps[i].id,toStepId:s.id,lengthM:i===0?180:50,startSlackM:0,endSlackM:i===0?20:5}))};
  const trace=(point,cable,side,user=admin)=>call('GET','/optical/'+point.id+'/trace?'+new URLSearchParams({cableId:cable.id,endSide:side,core:1}),null,user);
  assert.equal((await trace(points[0],a,'start')).directions[0].hops[0].measurements.status,'missing');
  const doc=(await call('PUT',path(a),body)).item;assert.equal(doc.revision,1);assert.equal(doc.stale,false);
  mod=createModule(context);assert.deepEqual((await call('GET',path(a),null,viewer)).item,doc);assert.equal((await call('GET',path(b))).item.revision,0);
  assert.deepEqual((await call('GET','/routes/'+route.id)).item,route);
  const forward=(await trace(points[0],a,'start',viewer)).directions[0],reverse=(await trace(points[2],a,'end',viewer)).directions[0];
  assert.equal(locateDistance(forward,{distanceM:200}).point.code,'MANHOLE');assert.equal(locateDistance(forward,{origin:'instrument',distanceM:300,launchM:100}).point.code,'MANHOLE');
  assert.equal(reverse.hops[0].measurements.spans[0].startSlackM,5);
  assert.equal((await trace(points[0],b,'start')).directions[0].hops[0].measurements.status,'missing');
  const count=audits.length;
  await assert.rejects(call('PUT',path(a),body),{status:409});
  await assert.rejects(call('PUT',path(a),{...body,revision:1},viewer),{status:403});
  await assert.rejects(call('GET',path(other)),{status:404});
  await assert.rejects(call('GET',path(a),null,{id:'no-grant',role:'viewer'}),{status:404});
  await assert.rejects(call('PUT',path(a),{...body,revision:1,spans:body.spans.slice().reverse()}),{status:400});
  assert.equal(audits.length,count);assert.deepEqual((await call('GET',path(a))).item,doc);
  let current=doc;
  if(process.env.FIBER_TEST_DATABASE_URL){
   const req={...body,revision:1};const results=await Promise.allSettled([call('PUT',path(a),req),call('PUT',path(a),req)]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
   current=(await call('GET',path(a))).item;
  }
  route=(await call('PUT','/routes/'+route.id,{code:route.code,name:route.name,notes:'Reordered',allowRepeatedPoints:false,revision:route.revision,steps:route.steps.map(s=>({id:s.id,pointId:s.pointId})).reverse(),cableIds:[a.id,b.id]})).item;
  const stale=(await call('GET',path(a))).item;assert.equal(stale.stale,true);assert.deepEqual(stale.spans,current.spans);
  assert.equal((await trace(points[2],a,'start')).directions[0].hops[0].measurements.status,'stale');
  await pool.query("DELETE FROM user_company_access WHERE user_id='fd-viewer'");
  await assert.rejects(call('GET',path(a),null,viewer),{status:404});
 }finally{await pool.end();}
});
