import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';

test('Trace the recorded termination from an exact scoped panel port',async t=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'pt-admin',role:'admin'},viewer={id:'pt-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...args)=>audits.push(args)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const spec=(x,first,last)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,x[k]]),['first',first],['last',last]]);
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name) VALUES('pt-a','Panel trace fixture'),('pt-b','Panel trace other company')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('pt-viewer','pt-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('pt-viewer','pt-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['ORIGIN','SPLICE','RACK','EMPTY','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'pt-b':'pt-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cables=[];for(const code of ['A','B'])cables.push((await call('POST','/cables?companyId=pt-a',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(8).fill(12)})).item);
  const routes=[];for(let i=0;i<2;i++)routes.push((await call('POST','/routes?companyId=pt-a',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[cables[i].id]})).item);
  const path=p=>'/optical/'+p.id,at=await call('GET',path(points[1]));
  await call('POST',path(points[1])+'/links',{a:spec(at.ends.find(e=>e.cableId===cables[0].id),13,14),b:spec(at.ends.find(e=>e.cableId===cables[1].id),1,2)});
  const panels=[];for(const i of [0,2,3,4])panels.push(await call('POST',path(points[i])+'/panels',{code:'ODF',name:'Panel '+i,adapters:12,duplex:i===2}));
  for(const [point,panel,first,last,port] of [[points[0],panels[0],13,14,7],[points[2],panels[1],1,2,3]]){
   const e=(await call('GET',path(point))).ends[0];await call('POST',path(point)+'/links',{a:spec(e,first,last),b:{panelId:panel.id,first:port,last:port+1}});
  }
  const trace=(point,panel,port,user=viewer)=>call('GET',path(point)+'/trace?'+new URLSearchParams({panelId:panel.id,port}),null,user);
  const shape=r=>r.directions[0].hops.map(h=>h.kind);
  await t.test('Duplex lower/upper ports trace through the right cores and splices to a simplex panel in reverse',async()=>{
   const r=await trace(points[2],panels[1],3);assert.equal(r.directions.length,1);
   assert.deepEqual(shape(r),['panel','cable','splice','cable','panel']);assert.equal(r.directions[0].reason,'panel');
   assert.equal(r.origin.panelId,panels[1].id);assert.equal(r.origin.adapter,2);assert.equal(r.origin.position,'upper');
   const hops=r.directions[0].hops;assert.equal(hops[1].core,1);assert.deepEqual(hops[1].steps.map(s=>s.code),['RACK','SPLICE']);
   assert.deepEqual([hops[2].fromCore,hops[2].toCore],[1,13]);assert.equal(hops[3].core,13);assert.deepEqual(hops[3].steps.map(s=>s.code),['SPLICE','ORIGIN']);
   assert.equal(hops[4].panelId,panels[0].id);assert.equal(hops[4].port,7);assert.equal(hops[4].position,'single');
   const pair=await trace(points[2],panels[1],4);assert.equal(pair.origin.position,'lower');assert.equal(pair.directions[0].hops.at(-1).port,8);
   const forward=await trace(points[0],panels[0],7);assert.equal(forward.directions[0].hops.at(-1).port,3);assert.equal(forward.directions[0].hops.at(-1).panelId,panels[1].id);
   const cable=await call('GET',path(points[0])+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'start',core:13}));assert.equal(cable.directions.length,2);assert.equal(cable.directions[0].hops.at(-1).port,3);assert.equal(cable.directions[1].hops.at(-1).port,7);
  });
  await t.test('Unterminated ports never inherit neighbouring connectivity, even with no cable ends at a point',async()=>{
   for(const [point,panel,port] of [[points[2],panels[1],2],[points[3],panels[2],12]]){
    const r=await trace(point,panel,port);assert.deepEqual(shape(r),['panel']);assert.equal(r.directions[0].reason,'unconnected');assert.equal(r.origin.port,port);
   }
  });
  await t.test('Reject mixed/invalid origins, wrong-point/foreign panels and users without physical company access',async()=>{
   for(const port of [0,25,-1,1.5,'NaN',''])await assert.rejects(trace(points[2],panels[1],port),{status:400});
   await assert.rejects(trace(points[0],panels[0],13),{status:400});
   for(const panel of [panels[0],panels[3],{id:'bad-id'}])await assert.rejects(trace(points[2],panel,1),{status:404});
   await assert.rejects(trace(points[4],panels[3],1),{status:404});
   await assert.rejects(trace(points[2],panels[1],3,{id:'no-company-grant',role:'viewer'}),{status:404});
   await assert.rejects(trace(points[2],panels[1],3,{...viewer,blocked:true}),{status:403});
   for(const suffix of ['&core=1','&cableId='+cables[0].id,'&port=4','&endSide=start'])await assert.rejects(call('GET',path(points[2])+'/trace?panelId='+panels[1].id+'&port=3'+suffix),{status:400});
  });
  await t.test('Trace requests do not mutate saved panels, links, ends, routes or audit history',async()=>{
   const snapshot=async()=>{const r={};for(const table of ['panels','optical_links','optical_ends','routes'])r[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+" WHERE company_id='pt-a' ORDER BY 1,2")).rows;return r;};
   const before=await snapshot(),count=audits.length;await trace(points[2],panels[1],3);await trace(points[3],panels[2],1);assert.deepEqual(await snapshot(),before);assert.equal(audits.length,count);
  });
  await t.test('A removed termination stops only that port; a stale route stops before entering the cable',async()=>{
   const before=await call('GET',path(points[2])),link=before.links.find(l=>l.b.port===3);await call('DELETE',path(points[2])+'/connections/'+link.id);
   assert.equal((await trace(points[2],panels[1],3)).directions[0].reason,'unconnected');assert.equal((await trace(points[2],panels[1],4)).directions[0].reason,'panel');
   await pool.query('UPDATE fiber_planner_routes SET revision=revision+1 WHERE id=$1',[routes[1].id]);
   const stale=await trace(points[2],panels[1],4);assert.deepEqual(shape(stale),['panel']);assert.equal(stale.directions[0].reason,'route-changed');
   const upstream=await trace(points[0],panels[0],8);assert.deepEqual(shape(upstream),['panel','cable']);assert.equal(upstream.directions[0].reason,'route-changed');
  });
 }finally{await pool.end();}
});
