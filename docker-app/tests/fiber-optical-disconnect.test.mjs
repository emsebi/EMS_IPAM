import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';

test('Disconnect one recorded optical connection without removing its group',async t=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'od-admin',role:'admin'},viewer={id:'od-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...args)=>audits.push(args)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const spec=(x,first,last)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,x[k]]),['first',first],['last',last]]);
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name) VALUES('od-a','Disconnect fixture'),('od-b','Other company')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('od-viewer','od-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('od-viewer','od-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['ORIGIN','SPLICE','RACK','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'od-b':'od-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cables=[];for(const code of ['A','B'])cables.push((await call('POST','/cables?companyId=od-a',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(8).fill(12)})).item);
  const routes=[];for(let i=0;i<2;i++)routes.push((await call('POST','/routes?companyId=od-a',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[cables[i].id]})).item);
  const base='/optical/'+points[1].id,read=()=>call('GET',base),here=await read(),a=here.ends.find(e=>e.cableId===cables[0].id),b=here.ends.find(e=>e.cableId===cables[1].id);
  const mapping=(first=13,last=24)=>({a:spec(a,first,last),b:spec(b,first-12,last-12)});
  await call('POST',base+'/links',mapping());
  const initial=(await read()).links,target=initial.find(l=>l.a.core===13),others=initial.filter(l=>l.id!==target.id);
  const trace=core=>call('GET','/optical/'+points[0].id+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'start',core}));
  await t.test('Cancel-equivalent reads, viewer/module denial and wrong-point requests preserve all links',async()=>{
   await call('GET',base,null,viewer);
   await assert.rejects(call('DELETE',base+'/connections/'+target.id,null,viewer),{status:403});
   await assert.rejects(call('DELETE',base+'/connections/'+target.id,null,{...admin,blocked:true}),{status:403});
   for(const p of [points[0],points[3]])await assert.rejects(call('DELETE','/optical/'+p.id+'/connections/'+target.id),{status:404});
   await assert.rejects(call('DELETE',base+'/connections/not-a-uuid'),{status:404});
   assert.deepEqual((await read()).links,initial);
  });
  await t.test('Only selected ends disappear; trace stops there, adjacent cores and canonical assets remain',async()=>{
   assert.deepEqual((await trace(13)).directions[0].hops.map(h=>h.kind),['cable','splice','cable']);
   assert.deepEqual(await call('DELETE',base+'/connections/'+target.id),{status:200,id:target.id,deleted:1});
   assert.deepEqual((await read()).links,others);
   assert.equal((await pool.query('SELECT count(*)::int AS count FROM fiber_planner_optical_ends WHERE link_id=$1',[target.id])).rows[0].count,0);
   assert.deepEqual((await trace(13)).directions[0].hops.map(h=>h.kind),['cable']);
   assert.equal((await trace(13)).directions[0].reason,'unconnected');
   assert.deepEqual((await trace(14)).directions[0].hops.map(h=>h.kind),['cable','splice','cable']);
   for(const r of routes)assert.deepEqual((await call('GET','/routes/'+r.id)).item,r);
   for(const c of cables)assert.deepEqual((await call('GET','/cables/'+c.id)).item,c);
   const log=audits.find(x=>x[1]==='fiber-planner.optical.connection.delete');assert.equal(log[4].connection.id,target.id);assert.equal(log[4].connection.groupId,target.groupId);assert.equal(log[4].connection.a.core,13);assert.equal(log[4].connection.b.core,1);
  });
  await t.test('Explicit reconnection gets a new identity; stale deletion cannot remove the replacement',async()=>{
   await call('POST',base+'/links',mapping(13,13));const after=(await read()).links,replacement=after.find(l=>l.a.core===13);
   assert.equal(after.length,12);assert.notEqual(replacement.id,target.id);assert.notEqual(replacement.groupId,target.groupId);
   await assert.rejects(call('DELETE',base+'/connections/'+target.id),{status:404});assert.deepEqual((await read()).links,after);
   assert.deepEqual((await trace(13)).directions[0].hops.map(h=>h.kind),['cable','splice','cable']);
  });
  await t.test('One duplex termination can be removed without disconnecting the paired port',async()=>{
   const path='/optical/'+points[2].id,panel=await call('POST',path+'/panels',{code:'ODF3',name:'Rack',adapters:12,duplex:true});
   const end=(await call('GET',path)).ends.find(e=>e.cableId===cables[1].id);
   await call('POST',path+'/links',{a:spec(end,1,2),b:{panelId:panel.id,first:3,last:4}});
   const saved=(await call('GET',path)).links,removed=saved.find(l=>l.b.port===3);
   await call('DELETE',path+'/connections/'+removed.id);
   assert.deepEqual((await call('GET',path)).links,saved.filter(l=>l.id!==removed.id));
   assert.equal((await trace(13)).directions[0].reason,'unconnected');
   const still=(await trace(14)).directions[0];assert.equal(still.reason,'panel');assert.equal(still.hops.at(-1).port,4);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Competing PostgreSQL deletions remove exactly one record and retain its neighbours',async()=>{
   const before=(await read()).links,one=before.find(l=>l.a.core===15);
   const results=await Promise.allSettled([call('DELETE',base+'/connections/'+one.id),call('DELETE',base+'/connections/'+one.id)]);
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);const rejected=results.find(r=>r.status==='rejected');assert.ok([404,409].includes(rejected.reason.status));
   assert.deepEqual((await read()).links,before.filter(l=>l.id!==one.id));
  });
 }finally{await pool.end();}
});
