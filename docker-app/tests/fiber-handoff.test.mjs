import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {locateDistance} from '../../modules/fiber-planner/public/trace-distance.mjs';

test('Explicit company boundary: deny by default, both grants and scopes, reverse trace, no peer metadata and socket conflicts',async()=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'ha-admin',role:'admin'},aViewer={id:'ha-view-a',role:'viewer'},both={id:'ha-view-both',role:'viewer'},no={id:'ha-none',role:'viewer'},denied=()=>Object.assign(new Error('Forbidden'),{status:403}),events=[];
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw denied();},requireModuleAccess:async u=>{if(!u||u.blocked)throw denied();},broadcast:e=>events.push(e),audit:async()=>{}});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const path=p=>'/optical/'+p.id;
 const trace=(p,c,user,side='start')=>call('GET',path(p)+'/trace?'+new URLSearchParams({cableId:c.id,endSide:side,core:1}),null,user);
 const point=code=>({code,name:code,kind:'odc',status:'unknown',location:'',notes:''});
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name) VALUES('ha-a','Boundary Fixture A'),('ha-b','Boundary Private B')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('ha-view-a','ha-view-a','fixture','viewer'),('ha-view-both','ha-view-both','fixture','viewer'),('ha-none','ha-none','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('ha-view-a','ha-a'),('ha-view-both','ha-a'),('ha-view-both','ha-b')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const a={},b={};
  for(const [x,cid,code] of [[a,'ha-a','LOCAL-A'],[b,'ha-b','PRIVATE-B']]){
   x.origin=(await call('POST','/points?companyId='+cid,point(code+'-ORIGIN'))).item;
   x.boundary=await call('POST','/geographic?companyId='+cid,{point:point('ODC-SAME'),latitude:35,longitude:51});
   x.cable=(await call('POST','/cables?companyId='+cid,{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
   await call('POST','/routes?companyId='+cid,{code:'R-'+code,name:code,notes:'',allowRepeatedPoints:false,steps:[{pointId:x.origin.id},{pointId:x.boundary.id}],cableIds:[x.cable.id]});
   x.panel=await call('POST',path(x.boundary)+'/panels',{code:'P-'+code,name:code,adapters:4,duplex:false});
   const e=(await call('GET',path(x.boundary))).ends[0];
   x.end={...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]])),first:1,last:1};
   await call('POST',path(x.boundary)+'/links',{a:x.end,b:{panelId:x.panel.id,panelFace:'rear',first:1,last:1}});
   await call('PUT',path(x.boundary)+'/adapters/'+x.panel.id,{port:1,connected:true,revision:0,panelRevision:1});
  }
  const remoteTokens=[b.boundary.id,b.origin.id,b.panel.id,b.cable.id,'PRIVATE-B','Boundary Private B'];
  const noLeak=value=>{const str=JSON.stringify(value);for(const token of remoteTokens)assert.ok(!str.includes(token),'Peer metadata leaked: '+token);};
  const reason=t=>t.directions[0].reason,hops=t=>t.directions[0].hops;
  const before=await trace(a.origin,a.cable,both);assert.equal(reason(before),'unconnected');assert.ok(!hops(before).some(h=>h.kind==='handoff'));noLeak(before);
  const local=(panel,port=1,face='front')=>({panelId:panel.id,panelRevision:1,port,face});
  const base=path(a.boundary)+'/handoffs';
  const create={code:'H-01/P01',local:local(a.panel),peer:local(b.panel),peerPointId:b.boundary.id};
  await assert.rejects(call('POST',base,create,aViewer),{status:403});
  await assert.rejects(call('POST',base,{...create,local:local(a.panel,1,'rear')}),{status:409});
  assert.equal((await call('GET',base)).items.length,0);
  const h=await call('POST',base,create);assert.equal(h.status,201);assert.deepEqual(events,[{type:'fiber-handoff'}]);
  const list=await call('GET',base,null,aViewer);assert.equal(list.items.length,1);assert.equal(list.items[0].canContinue,false);noLeak(list);
  noLeak(await call('GET',path(a.boundary),null,aViewer));
  const pending=await trace(a.origin,a.cable,both);assert.equal(reason(pending),'handoff-boundary');assert.deepEqual(hops(pending).at(-1),{kind:'handoff',code:'H-01/P01',continued:false});noLeak(pending);
  await assert.rejects(trace(a.origin,a.cable,no),{status:404});
  await assert.rejects(call('GET',path(b.boundary)+'/handoffs',null,aViewer),{status:404});
  await assert.rejects(call('GET','/cables?companyId=ha-b&q=PRIVATE-B',null,aViewer),{status:404});
  await assert.rejects(call('GET','/points?companyId=ha-b&q=ODC-SAME',null,aViewer),{status:404});
  // Conflict both directions; local unknown face also reserves the front.
  const secondCore={...a.end,first:2,last:2};
  for(const panelFace of ['front','unknown'])await assert.rejects(call('POST',path(a.boundary)+'/links',{a:secondCore,b:{panelId:a.panel.id,panelFace,first:1,last:1}}),{status:409});
  await assert.rejects(call('POST',base,{...create,code:'H-02/P01'}),{status:409});
  await assert.rejects(call('PUT',base+'/'+h.id,{allowLocal:true,allowPeer:true,revision:1},both),{status:403});
  await call('PUT',base+'/'+h.id,{allowLocal:true,allowPeer:false,revision:1});
  const one=await trace(a.origin,a.cable,both);assert.equal(reason(one),'handoff-boundary');noLeak(one);
  await call('PUT',base+'/'+h.id,{allowLocal:true,allowPeer:true,revision:2});
  const stillA=await trace(a.origin,a.cable,aViewer);assert.equal(reason(stillA),'handoff-boundary');noLeak(stillA);
  const forward=await trace(a.origin,a.cable,both);
  assert.deepEqual(hops(forward).filter(x=>x.kind==='cable').map(x=>x.cableId),[a.cable.id,b.cable.id]);
  assert.equal(hops(forward).find(x=>x.kind==='handoff').continued,true);
  assert.deepEqual(hops(forward).filter(x=>x.kind==='adapter').map(x=>x.port),[1,1]);
  const reverse=await trace(b.origin,b.cable,both);assert.deepEqual(hops(reverse).filter(x=>x.kind==='cable').map(x=>x.cableId),[b.cable.id,a.cable.id]);
  // Geometry is company-local. Even when optical continuation is permitted,
  // there is no remote map coordinate export in the originating map projection.
  assert.ok(!JSON.stringify(forward.geoPositions).includes(b.boundary.id));
  assert.deepEqual(locateDistance({hops:[{kind:'handoff',code:h.code}]},{distanceM:200}).status,'unknown-length');
  await pool.query("DELETE FROM user_company_access WHERE user_id='ha-view-both' AND company_id='ha-b'");
  const revoked=await trace(a.origin,a.cable,both);assert.equal(reason(revoked),'handoff-boundary');noLeak(revoked);
  await assert.rejects(trace(b.origin,b.cable,both),{status:404});
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('ha-view-both','ha-b')");
  await call('PUT',base+'/'+h.id,{allowLocal:true,allowPeer:false,revision:3});
  const revokedGrant=await trace(a.origin,a.cable,both);assert.equal(reason(revokedGrant),'handoff-boundary');noLeak(revokedGrant);
  await assert.rejects(call('DELETE',base+'/'+h.id+'?revision=3'),{status:409});
  await call('DELETE',base+'/'+h.id+'?revision=4');
  const removed=await trace(a.origin,a.cable,both);assert.equal(reason(removed),'unconnected');
  assert.equal((await call('GET',base)).items.length,0);
  assert.equal((await call('POST',path(a.boundary)+'/links',{a:secondCore,b:{panelId:a.panel.id,panelFace:'front',first:1,last:1}})).count,1);
  assert.equal((await call('GET',path(a.boundary))).links.length,2);
  assert.ok(events.every(e=>JSON.stringify(e)==='{"type":"fiber-handoff"}'));
 }finally{await pool.end();}
});
