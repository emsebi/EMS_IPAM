import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';

test('Atomic optical batches with independent physical cables',async t=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'batch-admin',role:'admin'},viewer={id:'batch-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...args)=>audits.push(args)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const spec=(x,first,last)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,x[k]]),['first',first],['last',last]]);
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name) VALUES('batch-a','Disconnect fixture'),('batch-b','Other company')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('batch-viewer','batch-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('batch-viewer','batch-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['ORIGIN','SPLICE','RACK','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'batch-b':'batch-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cables=[];for(const code of ['A','B'])cables.push((await call('POST','/cables?companyId=batch-a',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(12).fill(12)})).item);
  const routes=[];for(let i=0;i<2;i++)routes.push((await call('POST','/routes?companyId=batch-a',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[cables[i].id]})).item);
  const base='/optical/'+points[1].id,read=()=>call('GET',base),here=await read(),a=here.ends.find(e=>e.cableId===cables[0].id),b=here.ends.find(e=>e.cableId===cables[1].id);
  const mapping=(first=13,last=24)=>({a:spec(a,first,last),b:spec(b,first-12,last-12)});
  const pair=(n,to=n)=>({a:spec(a,n,n),b:spec(b,to,to)}),batch=connections=>call('POST',base+'/batches',{connections});
  await t.test('12 arbitrary pairs save once and trace from either physical cable',async()=>{
   const saved=await batch(Array.from({length:12},(_,i)=>pair(i+1,12-i)));assert.equal(saved.count,12);assert.equal(saved.atomic,true);
   const links=(await read()).links;assert.equal(links.length,12);assert.ok(links.every(l=>l.groupId===saved.id));
   for(const e of [a,b]){const r=await call('GET',base+'/trace?'+new URLSearchParams({cableId:e.cableId,endSide:e.endSide,core:1}));assert.equal(r.directions.flatMap(d=>d.hops).filter(h=>h.kind==='cable').length,2);}
   assert.ok(audits.some(x=>x[1]==='fiber-planner.optical.batch.create'&&x[4].count===12));
  });
  await t.test('Last-pair conflict, repeated destination and same cable never partly commit',async()=>{
   const before=(await read()).links;
   await assert.rejects(batch([pair(13),pair(14),pair(1)]),{status:409});
   await assert.rejects(batch([pair(13),pair(14,13)]),{status:409});
   await assert.rejects(batch([pair(13),{a:spec(a,14,14),b:spec(a,15,15)}]),{status:400});
   assert.deepEqual((await read()).links,before);
  });
  await t.test('Stale route, wrong point, scope, viewer and module denial preserve every record',async()=>{
   const before=(await read()).links;
   await assert.rejects(batch([pair(13),{a:{...spec(a,14,14),routeRevision:a.routeRevision+1},b:spec(b,14,14)}]),{status:409});
   await assert.rejects(call('POST','/optical/'+points[3].id+'/batches',{connections:[pair(13)]}),{status:409});
   await assert.rejects(call('POST',base+'/batches',{connections:[pair(13)]},viewer),{status:403});
   await assert.rejects(call('POST',base+'/batches',{connections:[pair(13)]},{...admin,blocked:true}),{status:403});
   await assert.rejects(call('GET','/optical/'+points[3].id,null,viewer),{status:404});assert.deepEqual((await read()).links,before);
  });
  await t.test('Panel batches require revision and preserve independent front/rear sockets',async()=>{
   const panel=await call('POST',base+'/panels',{code:'PP-24',name:'24 sockets',adapters:12,duplex:true});
   const termination=(first,last,face='rear',revision=1)=>({a:spec(a,first,last),b:{panelId:panel.id,panelFace:face,panelRevision:revision,first:1,last:last-first+1}});
   const before=(await read()).links;
   await assert.rejects(batch([pair(13),termination(25,36,'rear',2)]),{status:409});assert.deepEqual((await read()).links,before);
   const missing=termination(25,36);delete missing.b.panelRevision;await assert.rejects(batch([missing]),{status:400});
   assert.equal((await batch([termination(25,36)])).count,12);assert.equal((await batch([termination(37,48,'front')])).count,12);
   await assert.rejects(batch([termination(49,60)]),{status:409});
  });
  await t.test('One gap leaves all cables, routes and neighbouring connections intact',async()=>{
   const before=(await read()).links,one=before.find(l=>l.kind==='splice'&&l.a.core===1);await call('DELETE',base+'/connections/'+one.id);
   assert.deepEqual((await read()).links,before.filter(l=>l.id!==one.id));
   const r=await call('GET',base+'/trace?'+new URLSearchParams({cableId:a.cableId,endSide:a.endSide,core:1}));assert.equal(r.directions.flatMap(d=>d.hops).filter(h=>h.kind==='cable').length,1);
   for(const r of routes)assert.deepEqual((await call('GET','/routes/'+r.id)).item,r);for(const c of cables)assert.deepEqual((await call('GET','/cables/'+c.id)).item,c);
  });
  await t.test('Malformed, empty and oversized batches do not save',async()=>{
   const before=(await read()).links;for(const connections of [[],null,Array(289).fill(pair(13))])await assert.rejects(batch(connections),{status:400});assert.deepEqual((await read()).links,before);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent batches commit one whole set without a losing subset',async()=>{
   const result=await Promise.allSettled([batch([pair(61),pair(62)]),batch([pair(63),pair(62)])]);assert.equal(result.filter(x=>x.status==='fulfilled').length,1);assert.equal(result.find(x=>x.status==='rejected').reason.status,409);
   assert.equal((await read()).links.filter(l=>l.a.core>=61&&l.a.core<=63).length,2);
  });
 }finally{await pool.end();}
});
