import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {connectionVersion} from '../../modules/fiber-planner/public/connection-replacement.mjs';

test('Saved connection edits commit atomically with new pairs and preserve old records on failure',async t=>{
 let raw;
 if(process.env.FIBER_TEST_DATABASE_URL)raw=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};raw={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 let failInsert=false;
 const pool={query:(...args)=>raw.query(...args),connect:async()=>{const db=await raw.connect();return {release:()=>db.release(),query:(sql,params)=>{
  if(failInsert&&sql.startsWith('INSERT INTO fiber_planner_optical_ends')){failInsert=false;throw Object.assign(new Error('Synthetic constraint failure after releasing old ends'),{code:'23505'});}
  return db.query(sql,params);
 }};}};
 const admin={id:'edit-admin',role:'admin'},viewer={id:'edit-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...args)=>audits.push(args)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const spec=(x,n)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,x[k]]),['first',n],['last',n]]);
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name) VALUES('edit-a','Owned edit fixture'),('edit-b','Other scope')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('edit-viewer','edit-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('edit-viewer','edit-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['ORIGIN','SPLICE','RACK','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'edit-b':'edit-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cables=[];for(const [i,code] of ['A72','B36'].entries())cables.push((await call('POST','/cables?companyId=edit-a',{code,name:'Same name',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(i?3:6).fill(12)})).item);
  const routes=[];for(let i=0;i<2;i++)routes.push((await call('POST','/routes?companyId=edit-a',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[cables[i].id]})).item);
  const base='/optical/'+points[1].id,read=()=>call('GET',base),here=await read(),a=here.ends.find(e=>e.cableId===cables[0].id),b=here.ends.find(e=>e.cableId===cables[1].id);
  const pair=(n,to=n)=>({a:spec(a,n),b:spec(b,to)}),batch=connections=>call('POST',base+'/batches',{connections}),edit=(link,mapping)=>({...mapping,replace:{id:link.id,expected:connectionVersion(link)}});
  const panel=await call('POST',base+'/panels',{code:'PP',name:'Independent panel',adapters:12,duplex:true});
  const termination=(n,port,face='rear')=>({a:spec(a,n),b:{panelId:panel.id,panelFace:face,panelRevision:1,first:port,last:port}});
  await batch([pair(61,25),pair(62,26),termination(63,1),termination(64,2)]);
  const find=async n=>(await read()).links.find(l=>l.a.core===n);
  const cassette=await call('POST',base+'/cassettes',{code:'C1',name:'Owned cassette',capacity:12});
  let first=await find(61);await call('PUT',base+'/cassette-positions/'+first.id,{cassetteId:cassette.id,position:1,revision:0,cassetteRevision:1});
  const snapshot=async()=>({links:(await read()).links,locations:await call('GET',base+'/cassettes')});
  await t.test('Cancel is local; mixed saved edits and a new pair retain cassette and reverse trace',async()=>{
   const before=await snapshot(),oldSecond=await find(62),request=[edit(first,pair(61,27)),edit(oldSecond,pair(62,28)),pair(65,29)];assert.deepEqual(await snapshot(),before);
   const result=await batch(request);assert.equal(result.atomic,true);assert.equal(result.count,3);assert.equal(result.replaced.length,2);
   const changed=await find(61);assert.notEqual(changed.id,first.id);assert.equal(changed.b.core,27);
   const positions=(await call('GET',base+'/cassettes')).positions;assert.deepEqual(positions,before.locations.positions.map(p=>({...p,linkId:changed.id})));
   await assert.rejects(call('DELETE',base+'/connections/'+first.id),{status:404});await assert.rejects(batch(request),{status:409});
   assert.equal((await find(61)).id,changed.id);
   for(const [end,core] of [[a,61],[b,27]]){const trace=await call('GET',base+'/trace?'+new URLSearchParams({cableId:end.cableId,endSide:end.endSide,core}));const hops=trace.directions.flatMap(d=>d.hops);assert.equal(hops.filter(h=>h.kind==='cable').length,2);assert.equal(hops.find(h=>h.kind==='splice').cassette.position,1);}
   const gap=await call('GET',base+'/trace?'+new URLSearchParams({cableId:b.cableId,endSide:b.endSide,core:25}));assert.equal(gap.directions.flatMap(d=>d.hops).filter(h=>h.kind==='cable').length,1);
   assert.ok(audits.some(x=>x[1]==='fiber-planner.optical.batch.edit'&&x[4].changes.length===2));first=changed;
  });
  await t.test('An occupied last destination, duplicate edit and stale route preserve every saved row',async()=>{
   const before=await snapshot();
   await assert.rejects(batch([edit(first,pair(61,30)),pair(66,28)]),{status:409});
   await assert.rejects(batch([edit(first,pair(61,30)),edit(first,pair(61,31))]),{status:409});
   const stale=edit(first,pair(61,30));stale.a.routeRevision++;
   await assert.rejects(batch([stale,pair(66,31)]),{status:409});assert.deepEqual(await snapshot(),before);
  });
  await t.test('Failure after releasing old endpoints rolls back links, sockets, cassette and audit',async()=>{
   const before=await snapshot(),auditCount=audits.length;failInsert=true;
   await assert.rejects(batch([edit(first,pair(61,30)),edit(await find(63),termination(63,3)),pair(66,31)]),{status:409});
   assert.equal(failInsert,false);assert.deepEqual(await snapshot(),before);assert.equal(audits.length,auditCount);
  });
  await t.test('Only reviewed single-pair edits of the same kind are accepted; stale face cannot rebase',async()=>{
   const before=await snapshot();
   await assert.rejects(batch([edit(first,termination(61,3))]),{status:400});
   const range=edit(first,pair(61,30));range.a.last=62;range.b.last=31;await assert.rejects(batch([range]),{status:400});
   for(const replace of [null,{id:first.id,expected:'forged'},{id:first.id,expected:connectionVersion(first),extra:true}])await assert.rejects(batch([{...pair(61,30),replace}]));
   assert.deepEqual(await snapshot(),before);
   const old=await find(63);await call('PUT',base+'/connections/'+old.id,{panelFace:'front',faceRevision:old.faceRevision});
   const changed=await snapshot();await assert.rejects(batch([edit(old,termination(63,3))]),{status:409});assert.deepEqual(await snapshot(),changed);
   const fresh=await find(63),request=edit(fresh,termination(63,2,'front'));request.b.panelRevision=2;
   await assert.rejects(batch([request]),{status:409});assert.deepEqual(await snapshot(),changed);
   await batch([edit(fresh,termination(63,2,'front')),edit(await find(64),termination(64,1))]);
   assert.equal((await find(63)).panelFace,'front');assert.equal((await find(64)).panelFace,'rear');
   await assert.rejects(call('PUT',base+'/connections/'+old.id,{panelFace:'rear',faceRevision:old.faceRevision}),{status:404});
  });
  await t.test('Company, point and role guards never reveal or mutate foreign saved records',async()=>{
   const before=await snapshot(),payload={connections:[edit(first,pair(61,30))]};
   await assert.rejects(call('POST','/optical/'+points[3].id+'/batches',payload),{status:409});
   await assert.rejects(call('POST','/optical/'+points[0].id+'/batches',payload),{status:409});
   await assert.rejects(call('POST',base+'/batches',payload,viewer),{status:403});
   await assert.rejects(call('POST',base+'/batches',payload,{...admin,blocked:true}),{status:403});
   await assert.rejects(call('GET','/optical/'+points[3].id,null,viewer),{status:404});assert.deepEqual(await snapshot(),before);
  });
  await t.test('Two saved splice destinations can swap in one atomic save',async()=>{
   const one=await find(61),two=await find(62);await batch([edit(one,pair(61,two.b.core)),edit(two,pair(62,one.b.core))]);
   first=await find(61);assert.equal(first.b.core,two.b.core);assert.equal((await find(62)).b.core,one.b.core);
   assert.equal((await call('GET',base+'/cassettes')).positions[0].linkId,first.id);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent replacements have one winner and no losing new pair',async()=>{
   const result=await Promise.allSettled([batch([edit(first,pair(61,30)),pair(66,31)]),batch([edit(first,pair(61,32)),pair(67,33)])]);
   assert.equal(result.filter(x=>x.status==='fulfilled').length,1);assert.equal(result.find(x=>x.status==='rejected').reason.status,409);
   const links=(await read()).links;assert.equal(links.filter(l=>[66,67].includes(l.a.core)).length,1);assert.equal(links.filter(l=>l.a.core===61).length,1);
   assert.equal((await call('GET',base+'/cassettes')).positions[0].linkId,(await find(61)).id);
  });
  await t.test('Explicit conversion splice → termination → splice is atomic, releases only the old slot/socket, and does not infer a new cassette',async()=>{
   const old=await find(61),oldPeer=old.b.core,oldSlot=(await call('GET',base+'/cassettes')).positions.find(p=>p.linkId===old.id);
   assert.ok(oldSlot);const before=await snapshot(),convert=m=>({...edit(old,m),replace:{id:old.id,expected:connectionVersion(old),changeKind:true}});
   await assert.rejects(batch([convert(termination(61,1))]),{status:409});
   await assert.rejects(batch([convert(termination(61,24,'unknown'))]),{status:400});assert.deepEqual(await snapshot(),before);
   failInsert=true;await assert.rejects(batch([convert(termination(61,24))]),{status:409});
   assert.deepEqual(await snapshot(),before);
   const result=await batch([convert(termination(61,24))]);assert.equal(result.atomic,true);assert.equal(result.count,1);
   const term=await find(61);assert.equal(term.kind,'termination');assert.equal(term.b.port,24);assert.equal(term.panelFace,'rear');
   const after=await snapshot();assert.ok(!after.links.some(l=>l.id===old.id));assert.ok(!after.locations.positions.some(p=>p.linkId===old.id||p.linkId===term.id));assert.deepEqual(after.locations.cassettes,before.locations.cassettes);
   assert.deepEqual(after.links.filter(l=>l.id!==term.id),before.links.filter(l=>l.id!==old.id));
   await assert.rejects(batch([convert(termination(61,23))]),{status:409});
   const reverse={...edit(term,pair(61,oldPeer)),replace:{id:term.id,expected:connectionVersion(term),changeKind:true}};
   await batch([reverse]);const splice=await find(61);assert.equal(splice.kind,'splice');assert.equal(splice.b.core,oldPeer);
   assert.ok(!(await call('GET',base+'/cassettes')).positions.some(p=>p.linkId===splice.id));
   const trace=await call('GET',base+'/trace?'+new URLSearchParams({cableId:b.cableId,endSide:b.endSide,core:oldPeer}));
   assert.equal(trace.directions.flatMap(d=>d.hops).filter(h=>h.kind==='cable').length,2);
   assert.ok(audits.some(x=>x[1]==='fiber-planner.optical.batch.edit'&&x[4].changes.some(c=>c.kindChanged&&c.before.id===old.id)));
  });
  for(const r of routes)assert.deepEqual((await call('GET','/routes/'+r.id)).item,r);for(const c of cables)assert.deepEqual((await call('GET','/cables/'+c.id)).item,c);
 }finally{await raw.end();}
});
