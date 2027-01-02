import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {locateDistance} from '../../modules/fiber-planner/public/trace-distance.mjs';

test('Explicit splitter ports branch forward, reverse only to input, and share the core-end arbiter',async()=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'split-admin',role:'admin'},viewer={id:'split-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...a)=>audits.push(a)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name) VALUES('split-a','Synthetic A'),('split-b','Synthetic B')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('split-viewer','split-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('split-viewer','split-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['SOURCE','SPLIT','OUT1','OUT2','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'split-b':'split-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cables=[];for(const [i,code] of ['Feeder','Drop-A','Drop-B'].entries()){
   const c=(await call('POST','/cables?companyId=split-a',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;cables.push(c);
   await call('POST','/routes?companyId=split-a',{code:'R-'+code,name:code,notes:'',allowRepeatedPoints:false,steps:(i?[points[1],points[i+1]]:points.slice(0,2)).map(p=>({pointId:p.id})),cableIds:[c.id]});
  }
  const p=i=>'/optical/'+points[i].id,base=p(1),read=()=>call('GET',base+'/splitters'),trace=(i,c,endSide)=>call('GET',p(i)+'/trace?'+new URLSearchParams({cableId:c.id,endSide,core:1}));
  await assert.rejects(call('GET',p(4)+'/splitters',null,viewer),{status:404});
  await assert.rejects(call('POST',base+'/splitters',{code:'S',name:'S',outputs:4},viewer),{status:403});
  const splitter=await call('POST',base+'/splitters',{code:'S',name:'Splitter',outputs:4});
  const ends=(await call('GET',base)).ends,fields=['cableId','endSide','routeId','routeRevision','stepId'];
  const att=(i,port,core=1)=>({...Object.fromEntries(fields.map(k=>[k,ends.find(e=>e.cableId===cables[i].id)[k]])),core,port});
  const batch=(connections,revision=1)=>call('POST',base+'/splitter-attachments',{splitterId:splitter.id,revision,connections});
  const spec=(i,core)=>({...Object.fromEntries(fields.map(k=>[k,ends.find(e=>e.cableId===cables[i].id)[k]])),first:core,last:core});
  const panel=await call('POST',base+'/panels',{code:'P',name:'P',adapters:4,duplex:false});
  await call('POST',base+'/batches',{connections:[{a:spec(2,2),b:{panelId:panel.id,panelFace:'rear',panelRevision:1,first:1,last:1}}]});
  await assert.rejects(batch([att(0,0),att(2,2,2)]),{status:409});
  assert.deepEqual((await read()).attachments,[]);
  const result=await batch([att(0,0),att(1,1),att(2,2)]);assert.equal(result.atomic,true);assert.equal(result.count,3);
  assert.deepEqual((await call('GET',base+'/splitters',null,viewer)).attachments.map(a=>[a.port,a.core]),[[0,1],[1,1],[2,1]]);
  await assert.rejects(batch([att(1,3,2)]),{status:409});
  await assert.rejects(call('POST',base+'/batches',{connections:[{a:spec(0,1),b:{panelId:panel.id,panelFace:'rear',panelRevision:1,first:2,last:2}}]}),{status:409});
  await assert.rejects(call('DELETE',base+'/splitters/'+splitter.id+'?revision=2'),{status:409});
  assert.equal((await call('GET','/cables/'+cables[0].id+'/cores')).connections[0].core,1);
  const forward=await trace(0,cables[0],'start');assert.equal(forward.containsSplitter,true);
  const branches=forward.directions.filter(d=>d.branch);
  assert.deepEqual(branches.map(d=>d.branch[0].port),[1,2,3,4]);
  assert.deepEqual(branches.map(d=>d.reason),['unconnected','unconnected','splitter-open','splitter-open']);
  assert.deepEqual(branches[0].hops.filter(h=>h.kind==='cable').map(h=>h.cableId),[cables[0].id,cables[1].id]);
  assert.deepEqual(branches[1].hops.filter(h=>h.kind==='cable').map(h=>h.cableId),[cables[0].id,cables[2].id]);
  const reverse=(await trace(2,cables[1],'end')).directions.filter(d=>d.branch);
  assert.equal(reverse.length,1);assert.equal(reverse[0].branch[0].port,0);
  assert.deepEqual(reverse[0].hops.filter(h=>h.kind==='cable').map(h=>h.cableId),[cables[1].id,cables[0].id]);
  await assert.rejects(call('DELETE',base+'/splitter-attachments/'+result.ids[1],null,viewer),{status:403});
  await call('DELETE',base+'/splitter-attachments/'+result.ids[1]);
  assert.equal((await trace(0,cables[0],'start')).directions.find(d=>d.branch?.[0].port===1).reason,'splitter-open');
  assert.ok(!(await trace(2,cables[1],'end')).containsSplitter);
  // Claim is released on explicit detach; a normal optical attachment can now use it.
  await call('POST',base+'/batches',{connections:[{a:spec(1,1),b:{panelId:panel.id,panelFace:'rear',panelRevision:1,first:3,last:3}}]});
  await assert.rejects(batch([att(1,1)],3),{status:409});
  assert.equal((await read()).attachments.length,2);
  assert.ok(audits.some(a=>a[1]==='fiber-planner.optical.splitter.attach'));
 }finally{await pool.end();}
});
