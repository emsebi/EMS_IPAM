import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdtemp,mkdir,readdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {previewPatchCord} from '../../modules/fiber-planner/public/patch-cord.mjs';
import {panelSocketView} from '../../modules/fiber-planner/public/panel-sockets.mjs';
import {previewOpticalConnection} from '../../modules/fiber-planner/public/optical-review.mjs';
const moduleDir=fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url));
function embedded(){const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return{...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};return{query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
const admin={id:'cord-admin',role:'admin'},viewer={id:'cord-viewer',role:'viewer'};
function handler(pool,audits=[]){const deny=()=>Object.assign(new Error('Forbidden'),{status:403});const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(u.blocked)throw deny();},audit:async(...a)=>audits.push(a)});return(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);}
async function fixture(pool,call){
 await pool.query("INSERT INTO companies(id,name) VALUES('cord-a','Patch cord fixture'),('cord-b','Other scope')");
 const points=[];for(const code of ['ORIGIN','RACK','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'cord-b':'cord-a'),{code,name:code,kind:'rack',status:'planned',location:'',notes:''})).item);
 const path='/optical/'+points[1].id,panels=[];for(const code of ['ODF2','ODF3'])panels.push(await call('POST',path+'/panels',{code,name:code,adapters:6,duplex:true}));
 const cable=(await call('POST','/cables?companyId=cord-a',{code:'F',name:'Cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
 await call('POST','/routes?companyId=cord-a',{code:'R',name:'Route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,2).map(p=>({pointId:p.id})),cableIds:[cable.id]});
 const end=(await call('GET',path)).ends[0];
 const termination=(core,port,face)=>({a:Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]]),['first',core],['last',core]]),b:{panelId:panels[0].id,first:port,last:port,...(face===undefined?{}:{panelFace:face})}});
 const cord=(code='PC1',port=3)=>({code,name:'Panel patch cord',fiberType:'SM',lengthM:2.5,connectorA:'SC/UPC',connectorB:'LC/APC',a:{panelId:panels[0].id,panelFace:'front',port,panelRevision:1},b:{panelId:panels[1].id,panelFace:'rear',port:port+2,panelRevision:1}});
 return{path,points,panels,cable,end,termination,cord};
}
async function snapshot(pool,cords=true){const result={};for(const table of ['cables','routes','route_steps','panels','optical_links','optical_ends','termination_faces','panel_sockets',...(cords?['patch_cords']:[])])result[table]=(await pool.query('SELECT * FROM fiber_planner_'+table+' ORDER BY 1,2')).rows;return result;}

test('Patch cord review preserves socket identity, metadata and snapshot while enforcing exact review',()=>{
 const panels=[{id:'P',pointId:'R',code:'ODF2',name:'P',revision:2,adapters:3,duplex:true},{id:'Q',pointId:'R',code:'ODF3',name:'Q',revision:1,adapters:6,duplex:false}],data={panels,links:[]};
 const p={code:'PC',name:'Cord',fiberType:'SM',lengthM:null,connectorA:'SC/UPC',connectorB:'SC/UPC',a:{panelId:'P',port:3,panelFace:'front',panelRevision:2},b:{panelId:'Q',port:5,panelFace:'rear',panelRevision:1}};
 const before=structuredClone(data),r=previewPatchCord(data,p);assert.equal(r.a.adapter,2);assert.equal(r.a.position,'upper');assert.equal(r.b.adapter,5);assert.equal(r.b.position,'single');p.a.port=4;assert.equal(r.payload.a.port,3);assert.deepEqual(data,before);
 for(const change of [{lengthM:0},{lengthM:1.234},{lengthM:Infinity},{lengthM:'2'},{connectorA:'MPO'},{fiberType:'auto'},{code:''},{extra:true},{a:{...p.a,port:0}},{a:{...p.a,panelFace:'unknown'}},{a:{...p.a,panelRevision:1}},{a:{...p.a,panelId:'hidden'}},{b:{...p.a}}])assert.throws(()=>previewPatchCord(data,{...p,...change}));
 const moved=structuredClone(data);moved.panels[1].pointId='OTHER';assert.throws(()=>previewPatchCord(moved,p),/point/);
});

test('Patch cord migration preserves existing claims, endpoint identities and prior migration checksums',async()=>{
 const pool=embedded(),dir=await mkdtemp(join(tmpdir(),'fiber-cords-upgrade-'));
 try{
  await mkdir(join(dir,'migrations'));for(const name of await readdir(join(moduleDir,'migrations')))if(name.endsWith('.sql')&&!name.startsWith('012-')&&!name.startsWith('013-'))await copyFile(join(moduleDir,'migrations',name),join(dir,'migrations',name));
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir}])).failed,[]);
  const call=handler(pool),f=await fixture(pool,call);await call('POST',f.path+'/links',f.termination(1,1));await call('POST',f.path+'/links',f.termination(2,2,'rear'));
  const before=await snapshot(pool,false),ledger=(await pool.query('SELECT * FROM schema_migrations ORDER BY module_id,version')).rows;
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[{moduleId:'fiber-planner',version:'012-patch-cords'},{moduleId:'fiber-planner',version:'013-adapter-continuity'}]});
  assert.deepEqual(await snapshot(pool,false),before);assert.deepEqual((await pool.query("SELECT * FROM schema_migrations WHERE version NOT IN ('012-patch-cords','013-adapter-continuity') ORDER BY module_id,version")).rows,ledger);
  assert.deepEqual(await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}]),{failed:[],applied:[]});
 }finally{await pool.end();await rm(dir,{recursive:true,force:true});}
});

test('Stored patch cords share socket occupancy, scope and atomic lifecycle with terminations',async t=>{
 const pool=process.env.FIBER_TEST_DATABASE_URL?new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL}):embedded(),audits=[],call=handler(pool,audits);
 try{
  await migrateDatabase(pool);assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:moduleDir}])).failed,[]);const f=await fixture(pool,call),read=()=>call('GET',f.path);
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('cord-viewer','cord-viewer','fixture','viewer')");await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('cord-viewer','cord-a')");
  await call('POST',f.path+'/links',f.termination(1,3,'rear'));let saved;
  await t.test('Two exact per-end faces and cord details persist, with occupied colors and both-direction trace',async()=>{
   const payload=f.cord();saved=await call('POST',f.path+'/patch-cords',payload);assert.equal(saved.status,201);
   const data=await read(),link=data.links.find(l=>l.id===saved.id);assert.equal(link.kind,'patch-cord');assert.equal(link.patchCord.code,'PC1');assert.equal(link.patchCord.lengthM,2.5);assert.equal(link.a.panelFace,'front');assert.equal(link.b.panelFace,'rear');
   assert.equal(panelSocketView(data.panels[0],data.links,'front').counts.connected,1);assert.equal(panelSocketView(data.panels[1],data.links,'rear').counts.connected,1);
   const before=await snapshot(pool),auditCount=audits.length;
   for(const [from,to,connectors] of [[payload.a,payload.b,['SC/UPC','LC/APC']],[payload.b,payload.a,['LC/APC','SC/UPC']]]){
    const r=await call('GET',f.path+'/trace?panelId='+from.panelId+'&port='+from.port+'&face='+from.panelFace,null,viewer),h=r.directions[0].hops;
    assert.deepEqual(h.map(h=>h.kind),['panel','patch-cord','panel']);assert.equal(h[2].panelId,to.panelId);assert.equal(h[2].face,to.panelFace);assert.equal(h[2].port,to.port);assert.equal(h[2].adapter,Math.ceil(to.port/2));assert.deepEqual([h[1].fromConnector,h[1].toConnector],connectors);assert.equal(r.directions[0].reason,'panel');
   }
   // The cable on the opposite face is not implicitly joined to this cord.
   const rear=await call('GET',f.path+'/trace?panelId='+payload.a.panelId+'&port=3&face=rear');assert.deepEqual(rear.directions[0].hops.map(h=>h.kind),['panel','cable']);
   assert.deepEqual(await snapshot(pool),before);assert.equal(audits.length,auditCount);assert.ok(audits.some(a=>a[1]==='fiber-planner.optical.patch-cord.create'));
  });
  await t.test('Occupied, unknown, duplicate-code and invalid requests leave no partial cords or claims',async()=>{
   await call('POST',f.path+'/links',f.termination(2,2));const before=await snapshot(pool);
   for(const face of ['front','rear'])await assert.rejects(call('POST',f.path+'/patch-cords',{...f.cord('BLOCK',2),a:{...f.cord('BLOCK',2).a,panelFace:face}}),{status:409});
   await assert.rejects(call('POST',f.path+'/patch-cords',f.cord('OTHER')),{status:409});await assert.rejects(call('POST',f.path+'/patch-cords',f.cord('PC1',4)),{status:409});
   for(const change of [{lengthM:1.234},{connectorB:'invalid'},{a:{...f.cord().a,port:999}},{a:{...f.cord().a,panelFace:'unknown'}}])await assert.rejects(call('POST',f.path+'/patch-cords',{...f.cord('INVALID',4),...change}),{status:400});
   const data=await read();assert.throws(()=>previewOpticalConnection(data,f.termination(3,3,'front')),/occupied/);await assert.rejects(call('POST',f.path+'/links',f.termination(3,3,'front')),{status:409});
   assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Viewer/module/wrong point and cross-company requests fail without leaking or writing cords',async()=>{
   const before=await snapshot(pool);
   await assert.rejects(call('POST',f.path+'/patch-cords',f.cord('VIEW',4),viewer),{status:403});await assert.rejects(call('POST',f.path+'/patch-cords',f.cord('BLOCK',4),{...admin,blocked:true}),{status:403});
   await assert.rejects(call('GET','/optical/'+f.points[2].id,null,viewer),{status:404});
   for(const p of [f.points[0],f.points[2]])await assert.rejects(call('POST','/optical/'+p.id+'/patch-cords',f.cord('WRONG',4)),{status:404});
   await assert.rejects(call('DELETE',f.path+'/connections/'+saved.id,null,viewer),{status:403});
   await assert.rejects(call('PUT',f.path+'/connections/'+saved.id,{panelFace:'rear',faceRevision:0}),{status:400});
   assert.deepEqual(await snapshot(pool),before);
  });
  await t.test('Changed panel review rejects stale requests; rename preserves cord identities and guarded deletion',async()=>{
   await call('PUT',f.path+'/panels/'+f.panels[0].id,{code:'ODF2-EDIT',name:'Renamed',revision:1});
   await assert.rejects(call('POST',f.path+'/patch-cords',f.cord('STALE',4)),{status:409});
   assert.equal((await read()).links.find(l=>l.id===saved.id).patchCord.code,'PC1');
   await assert.rejects(call('DELETE',f.path+'/panels/'+f.panels[1].id+'?revision=1'),{status:409});
  });
  await t.test('Explicit disconnect releases only its sockets, audits metadata and never deletes a replacement',async()=>{
   const old=(await read()).links.find(l=>l.kind==='termination'&&l.b.port===3);
   await call('DELETE',f.path+'/connections/'+saved.id);assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_patch_cords')).rows[0].n,0);assert.deepEqual((await read()).links.find(l=>l.id===old.id),old);
   const payload=f.cord();payload.a.panelRevision=2;const replacement=await call('POST',f.path+'/patch-cords',payload);assert.notEqual(replacement.id,saved.id);await assert.rejects(call('DELETE',f.path+'/connections/'+saved.id),{status:404});
   assert.equal(audits.find(a=>a[1]==='fiber-planner.optical.connection.delete'&&a[4].connection.id===saved.id)[4].connection.patchCord.code,'PC1');
   await call('DELETE',f.path+'/links/'+replacement.groupId);assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_panel_sockets WHERE link_id=$1',[replacement.id])).rows[0].n,0);
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('Concurrent cord/termination writers accept one complete attachment and roll back all losing records',async()=>{
   const payload=f.cord('RACE',6);payload.a.panelRevision=2;
   const out=await Promise.allSettled([call('POST',f.path+'/patch-cords',payload),call('POST',f.path+'/links',f.termination(3,6,'front'))]);assert.equal(out.filter(r=>r.status==='fulfilled').length,1);assert.equal(out.find(r=>r.status==='rejected').reason.status,409);
   const links=(await read()).links,at=links.filter(l=>[l.a,l.b].some(e=>e.panelId===f.panels[0].id&&e.port===6));assert.equal(at.length,1);
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_patch_cords')).rows[0].n,at[0].kind==='patch-cord'?1:0);
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_panel_sockets WHERE link_id=$1',[at[0].id])).rows[0].n,at[0].kind==='patch-cord'?2:1);
  });
 }finally{await pool.end();}
});
