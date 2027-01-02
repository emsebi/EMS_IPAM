import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {locateDistance} from '../../modules/fiber-planner/public/trace-distance.mjs';

test('Scoped intermediate open cores persist, stop both directional traces and preserve unrelated paths',async()=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'cut-admin',role:'admin'},viewer={id:'cut-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...a)=>audits.push(a)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name) VALUES('cut-a','Synthetic A'),('cut-b','Synthetic B')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('cut-viewer','cut-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('cut-viewer','cut-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['ORIGIN','PASS1','PASS2','DEST','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'cut-b':'cut-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cable=(await call('POST','/cables?companyId=cut-a',{code:'C12',name:'Synthetic cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
  const reservations='/cables/'+cable.id+'/cores';
  const empty=await call('GET',reservations,null,viewer);assert.equal(empty.total,12);assert.equal(empty.canEdit,false);assert.deepEqual(empty.reservations,[]);
  const foreign=(await call('POST','/cables?companyId=cut-b',{code:'C12',name:'Synthetic cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
  await assert.rejects(call('GET','/cables/'+foreign.id+'/cores',null,viewer),{status:404});
  await assert.rejects(call('POST',reservations,{first:1,last:2,purpose:'Synthetic assignment'},viewer),{status:403});
  await assert.rejects(call('POST',reservations,{first:12,last:13,purpose:'Out of range'}),{status:400});
  const reserved=await call('POST',reservations,{first:2,last:3,purpose:'Synthetic assignment'});assert.equal(reserved.count,2);assert.equal(reserved.atomic,true);
  await assert.rejects(call('POST',reservations,{first:3,last:4,purpose:'Conflict'}),{status:409});
  assert.deepEqual((await call('GET',reservations)).reservations.map(r=>r.core),[2,3]);
  const preview=await call('GET','/cables/'+cable.id+'/delete-preview');assert.equal(preview.reservedCount,2);assert.equal(preview.canDelete,false);
  await assert.rejects(call('DELETE','/cables/'+cable.id,{revision:cable.revision}),{status:409});
  const copied=(await call('POST','/cables/'+cable.id+'/copy',{revision:cable.revision,code:'C12-COPY',name:'Independent copy'})).item;
  assert.deepEqual((await call('GET','/cables/'+copied.id+'/cores')).reservations,[]);
  await assert.rejects(call('DELETE','/cables/'+copied.id+'/cores/'+reserved.ids[0]),{status:404});
  await assert.rejects(call('DELETE',reservations+'/'+reserved.ids[0],null,viewer),{status:403});
  if(process.env.FIBER_TEST_DATABASE_URL){
   const overlap=await Promise.allSettled([call('POST',reservations,{first:5,last:6,purpose:'Concurrent A'}),call('POST',reservations,{first:6,last:7,purpose:'Concurrent B'})]);
   assert.equal(overlap.filter(x=>x.status==='fulfilled').length,1);assert.equal(overlap.find(x=>x.status==='rejected').reason.status,409);
   for(const id of overlap.find(x=>x.status==='fulfilled').value.ids)await call('DELETE',reservations+'/'+id);
  }
  const route=(await call('POST','/routes?companyId=cut-a',{code:'R1',name:'Synthetic route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,4).map(p=>({pointId:p.id})),cableIds:[cable.id]})).item;
  const p=i=>'/optical/'+points[i].id,mid=i=>p(i)+'/midspan',read=i=>call('GET',mid(i)),trace=async(i,core)=>(await call('GET',p(i)+'/trace?'+new URLSearchParams({cableId:cable.id,endSide:i===0?'start':'end',core}))).directions[0];
  const before=await call('GET','/routes/'+route.id);
  const actual=before.item.steps,doc=await call('GET','/routes/'+route.id+'/distances/'+cable.id);
  await call('PUT','/routes/'+route.id+'/distances/'+cable.id,{revision:doc.item.revision,routeRevision:route.revision,spans:actual.slice(1).map((s,i)=>({fromStepId:actual[i].id,toStepId:s.id,lengthM:100,startSlackM:0,endSlackM:0}))});
  const end=(await call('GET',p(3))).ends[0],panel=await call('POST',p(3)+'/panels',{code:'PP',name:'Panel',adapters:4,duplex:false});
  await call('POST',p(3)+'/batches',{connections:[{a:{...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]])),first:1,last:3},b:{panelId:panel.id,panelFace:'rear',panelRevision:1,first:1,last:3}}]});
  const endLinks=(await call('GET',p(3))).links;
  assert.equal((await read(0)).candidates.length,0);assert.equal((await read(3)).candidates.length,0);
  const candidate=(await read(1)).candidates[0],second=(await read(2)).candidates[0];
  assert.equal(candidate.previousCode,'ORIGIN');assert.equal(candidate.nextCode,'PASS2');
  const payload=(c,first,last)=>({...Object.fromEntries(['cableId','routeId','routeRevision','stepId'].map(k=>[k,c[k]])),first,last});
  await assert.rejects(call('POST',mid(1),payload(candidate,1,1),viewer),{status:403});
  await assert.rejects(call('GET',mid(4),null,viewer),{status:404});
  await assert.rejects(call('POST',mid(4),payload(candidate,1,1)),{status:409});
  await assert.rejects(call('POST',mid(1),{...payload(candidate,1,1),routeRevision:route.revision+1}),{status:409});
  await assert.rejects(call('POST',mid(1),payload(candidate,12,13)),{status:400});
  const cut=await call('POST',mid(1),payload(candidate,1,2));assert.equal(cut.count,2);assert.equal(cut.atomic,true);
  await call('POST',mid(2),payload(second,1,1));
  const recorded=await call('GET',reservations,null,viewer);
  assert.deepEqual(recorded.connections.map(c=>c.core),[1,2,3]);assert.deepEqual(recorded.reservations.map(r=>r.core),[2,3]);
  assert.deepEqual(recorded.cuts.map(c=>c.core),[1,1,2]);
  assert.equal(recorded.cuts.every(c=>!c.stale),true);

  assert.deepEqual((await read(1)).cuts.map(c=>c.core),[1,2]);
  await assert.rejects(call('POST',mid(1),payload(candidate,2,3)),{status:409});assert.deepEqual((await read(1)).cuts.map(c=>c.core),[1,2]);
  for(const [i,expected] of [[0,['ORIGIN','PASS1']],[3,['DEST','PASS2']]]){
   const t=await trace(i,1);assert.equal(t.reason,'midspan-cut');assert.deepEqual(t.hops[0].steps.map(s=>s.code),expected);
   assert.equal(t.hops[0].measurements.status,'recorded');assert.equal(t.hops[0].measurements.spans.length,1);
   assert.equal(locateDistance(t,{distanceM:101,origin:'link'}).status,'beyond-trace');
  }
  assert.equal((await trace(0,3)).hops[0].steps.length,4);assert.ok((await trace(0,3)).hops.some(h=>h.kind==='panel'));
  assert.deepEqual((await call('GET',p(3))).links,endLinks);assert.deepEqual(await call('GET','/routes/'+route.id),before);
  await assert.rejects(call('DELETE',mid(2)+'/'+cut.ids[0]),{status:404});
  await assert.rejects(call('DELETE',mid(1)+'/'+cut.ids[0],null,viewer),{status:403});
  await call('DELETE',mid(1)+'/'+cut.ids[0]);assert.deepEqual((await trace(0,1)).hops[0].steps.map(s=>s.code),['ORIGIN','PASS1','PASS2']);
  await assert.rejects(call('DELETE',mid(1)+'/'+cut.ids[0]),{status:404});
  // A changed route revision may not silently turn a recorded open into continuity.
  await call('PUT','/routes/'+route.id,{revision:route.revision,code:route.code,name:'Reviewed new revision',notes:'',allowRepeatedPoints:false,steps:actual.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[cable.id]});
  const stale=await trace(0,2);assert.equal(stale.reason,'midspan-stale');assert.equal(stale.hops.length,0);assert.equal((await read(1)).cuts[0].stale,true);
  const staleFacts=await call('GET',reservations);assert.equal(staleFacts.cuts.every(c=>c.stale),true);
  await call('DELETE',reservations+'/'+reserved.ids[0]);
  assert.deepEqual((await call('GET',reservations)).reservations.map(r=>r.core),[3]);
  await assert.rejects(call('DELETE',reservations+'/'+reserved.ids[0]),{status:404});
  await call('DELETE',reservations+'/'+reserved.ids[1]);
  await call('DELETE',mid(1)+'/'+cut.ids[1]);assert.equal((await trace(0,2)).hops[0].steps.length,4);
  for(const c of (await read(2)).cuts)await call('DELETE',mid(2)+'/'+c.id);
  assert.equal((await read(1)).cuts.length+(await read(2)).cuts.length,0);
  assert.ok(audits.some(a=>a[1]==='fiber-planner.optical.midspan.cut'));
 }finally{await pool.end();}
});
