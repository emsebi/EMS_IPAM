import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {buildLayout} from '../../modules/fiber-planner/engine.mjs';
import {cableProfile,parseTubes} from '../../modules/fiber-planner/public/cable.mjs';
const base=()=>({code:'F-96',name:'کابل شمال',fiberType:'SM',routeColor:'#3157d5',notes:'Recorded, not tested',tubes:Array(8).fill(12)});
const denied=()=>Object.assign(new Error('Forbidden'),{status:403});
test('Fiber cable profiles require explicit grouping and repeated-color marks',()=>{
 for(const tubes of [[12,12],Array(8).fill(12),Array(4).fill(24),Array(12).fill(24)]){
  const profile=cableProfile({tubes,coreMarkers:tubes.includes(24)?[{default:'black ring',black:'white ring'}]:[]});
  const layout=buildLayout({cableId:'fixed',...profile});
  assert.equal(layout.flatMap(t=>t.cores).length,tubes.reduce((a,b)=>a+b));
 }
 assert.deepEqual(parseTubes(' 12, 12,6 '),[12,12,6]);
 for(const v of ['', '12x8','0','12,-1','1.5','10001'])assert.throws(()=>parseTubes(v));
 for(const v of [{tubes:[24]},{tubes:[24],coreMarkers:[{default:'ring',black:''}]},{tubes:Array(13).fill(1)},{tubes:[10000,1]}])assert.throws(()=>cableProfile(v));
});
test('Fiber cable persistence, scopes, immutable identity and stale-write rejection',async t=>{
 let db,pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fp-admin',role:'admin'},reader={id:'fp-reader',role:'viewer'},space={id:'fp-space',role:'viewer'},none={id:'fp-none',role:'viewer'},audit=[];
 const ctx={pool,json:(_res,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},
  requireModuleAccess:async u=>{if(!u)throw denied();if(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount)throw denied();},
  audit:async(...a)=>audit.push(a)};
 let module=createModule(ctx);
 const call=(method,route,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+route),user);
 let first,other;
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('fp-a','A',NULL),('fp-b','B','fp-a')");
  await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('fp-space-a','fp-a','LAN','192.0.2.0/24')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fp-reader','fp-a'),('fp-none','fp-a')");
  await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('fp-space','fp-space-a')");
  await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('fp-reader','fiber-planner'),('fp-space','fiber-planner')");
  await t.test('module migration is repeatable and uses only its own storage',async()=>{
   const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];
   assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);
   assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  });
  await t.test('same code is allowed in another company, duplicate within company is rejected',async()=>{
   first=(await call('POST','/cables?companyId=fp-a',base())).item;
   other=(await call('POST','/cables?companyId=fp-b',{...base(),name:'Private B'})).item;
   await assert.rejects(call('POST','/cables?companyId=fp-a',base()),{status:409});
   assert.notEqual(first.id,other.id);assert.equal(first.revision,1);
  });
  await t.test('company/module grants are independent; no implicit child or Space access',async()=>{
   assert.deepEqual((await call('GET','/companies',null,reader)).items.map(c=>c.id),['fp-a']);
   assert.deepEqual((await call('GET','/companies',null,space)).items,[]);
   await assert.rejects(call('GET','/companies',null,none),{status:403});
   await assert.rejects(call('GET','/companies',null,null),{status:403});
   const allowed=await call('GET','/cables?companyId=fp-a',null,reader);assert.equal(allowed.items.length,1);assert.equal(allowed.canEdit,false);
   for(const user of [reader,space]){
    await assert.rejects(call('GET','/cables?companyId=fp-b',null,user),{status:404});
    await assert.rejects(call('GET','/cables/'+other.id,null,user),{status:404});
   }
   await assert.rejects(call('GET','/cables?companyId=fp-a',null,space),{status:404});
   for(const user of [reader,space,none])for(const method of ['POST','PUT','DELETE'])await assert.rejects(call(method,method==='POST'?'/cables?companyId=fp-a':'/cables/'+first.id,base(),user),{status:403});
  });
  await t.test('metadata update preserves every core ID; optimistic revision rejects lost writes',async()=>{
   const identities=buildLayout({cableId:first.id,...first.profile});
   const update={code:first.code,name:'Renamed کابل',notes:'Updated note',fiberType:first.fiberType,routeColor:first.routeColor,revision:first.revision};
   const updated=(await call('PUT','/cables/'+first.id,update)).item;
   assert.equal(updated.revision,2);assert.deepEqual(buildLayout({cableId:updated.id,...updated.profile}),identities);
   await assert.rejects(call('PUT','/cables/'+first.id,{...update,name:'stale overwrite'}),{status:409});
   for(const extra of [{companyId:'fp-b'},{tubes:[96]},{profile:{total:1}}])await assert.rejects(call('PUT','/cables/'+first.id,{...update,revision:2,...extra}),{status:409});
   assert.equal((await call('GET','/cables/'+first.id)).item.name,'Renamed کابل');
  });
  await t.test('invalid input and rejected writes leave stored cables unchanged',async()=>{
   const before=(await pool.query('SELECT * FROM fiber_planner_cables ORDER BY id')).rows;
   for(const bad of [{code:''},{name:'x'.repeat(121)},{routeColor:'url(evil)'},{fiberType:'unknown'},{notes:'x'.repeat(4001)},{tubes:[24]},{tubes:[0]}])await assert.rejects(call('POST','/cables?companyId=fp-a',{...base(),...bad}),{status:400});
   assert.deepEqual((await pool.query('SELECT * FROM fiber_planner_cables ORDER BY id')).rows,before);
   assert.equal(audit.length,3);assert.equal(audit[0][4].companyId,'fp-a');
  });
  await t.test('network cable is stored without fiber cores and can share physical routes',async()=>{
   const body={code:'LAN-01',name:'Office LAN',fiberType:'Cat6',routeColor:'#e67e22',notes:'Rack to outlet'};
   const created=(await call('POST','/cables?companyId=fp-a',body)).item;
   assert.deepEqual(created.profile,{media:'copper'});
   assert.equal((await call('GET','/cables/'+created.id,null,reader)).item.fiberType,'Cat6');
   await assert.rejects(call('POST','/cables?companyId=fp-a',{...body,code:'LAN-02',tubes:[8]}),{status:400});
   await assert.rejects(call('PUT','/cables/'+created.id,{...body,revision:1,fiberType:'SM'}),{status:409});
   const copy=(await call('POST','/cables/'+created.id+'/copy',{revision:1,code:'LAN-02',name:'Copy LAN'})).item;
   assert.deepEqual(copy.profile,{media:'copper'});
   assert.notEqual(copy.id,created.id);
   const p1=(await call('POST','/points?companyId=fp-a',{code:'P-LAN-1',name:'Rack',kind:'rack',status:'unknown',location:'Room A',notes:''})).item;
   const p2=(await call('POST','/points?companyId=fp-a',{code:'P-LAN-2',name:'Office',kind:'endpoint',status:'unknown',location:'Room B',notes:''})).item;
   const route=(await call('POST','/routes?companyId=fp-a',{code:'LAN-R',name:'Shared corridor',notes:'',allowRepeatedPoints:false,steps:[{pointId:p1.id},{pointId:p2.id}],cableIds:[first.id,created.id]})).item;
   assert.equal(route.cables.length,2);
   assert.ok(route.cables.some(c=>c.id===created.id));
   assert.equal((await call('GET','/cables/'+created.id+'/delete-preview',null,reader)).references[0].id,route.id);
  });
  await t.test('module re-creation reads persisted profiles, literal search and active scope',async()=>{
   module=createModule(ctx);const read=(await call('GET','/cables/'+first.id,null,reader)).item;
   assert.equal(read.revision,2);assert.equal(read.profile.total,96);
   assert.equal((await call('GET','/cables?companyId=fp-a&q=%25',null,reader)).items.length,0);
   assert.equal((await call('GET','/cables?companyId=fp-a&q='+encodeURIComponent('کابل'),null,reader)).items.length,1);
   await pool.query("DELETE FROM user_company_access WHERE user_id='fp-reader'");
   await assert.rejects(call('GET','/cables/'+first.id,null,reader),{status:404});
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='fp-a'");
   await assert.rejects(call('GET','/cables/'+first.id),{status:404});
   assert.equal((await call('GET','/companies')).items.length,1);
  });
 }finally{await pool.end();}
});
