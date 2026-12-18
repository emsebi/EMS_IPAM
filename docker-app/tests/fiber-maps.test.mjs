import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {pngBackground} from '../../modules/fiber-planner/backend/image.mjs';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
const background=dataUrl(fixturePng()),replacement=dataUrl(fixturePng(20,15,1)),denied=()=>Object.assign(new Error('Forbidden'),{status:403});
const point=code=>({code,name:'Point '+code,kind:'manhole',status:'planned',location:'Synthetic campus',notes:''});
const map=code=>({code,name:'Map '+code,notes:'Fixture only',background});
const metadata=item=>({code:item.code,name:item.name,notes:item.notes,revision:item.revision});
const positions=item=>({revision:item.revision,placements:item.placements.map(p=>({id:p.id,pointId:p.pointId,x:p.x,y:p.y}))});
test('PNG rejects executable, oversized, malformed and appended content',()=>{
 assert.deepEqual(pngBackground(background),{dataUrl:background,width:16,height:12});
 const invalid=[null,'https://example.test/plan.png','data:image/svg+xml;base64,PHN2Zy8+',background+'AAAA',dataUrl(fixturePng().subarray(0,-5)),dataUrl(Buffer.concat([fixturePng(),Buffer.from('<script>')]))];
 const bad=fixturePng();bad[40]^=1;invalid.push(dataUrl(bad));
 for(const input of invalid)assert.throws(()=>pngBackground(input),{status:400});
});
test('Image maps and canonical point placements persist with scope and atomic revisions',async t=>{
 let pool,db;if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'fm-admin',role:'admin'},reader={id:'fm-reader',role:'viewer'},space={id:'fm-space',role:'viewer'},none={id:'fm-none',role:'viewer'},audits=[];
 const context={pool,json:(_r,status,data)=>({status,...data}),readBody:async req=>req.body,requireAdmin:u=>{if(u?.role!=='admin')throw denied();},
 requireModuleAccess:async u=>{if(!u||(u.role!=='admin'&&!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[u.id,'fiber-planner'])).rowCount))throw denied();},audit:async(...a)=>audits.push(a)};
 let module=createModule(context);const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 let a,b,foreign,m1,m2,other,cable,route;
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name,parent_company_id) VALUES('fm-a','Map fixture A',NULL),('fm-b','Map fixture B','fm-a')");
  for(const u of [admin,reader,space,none])await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[u.id,'fixture-only',u.role]);
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('fm-reader','fm-a'),('fm-none','fm-a')");
  await pool.query("INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('fm-space-a','fm-a','LAN','192.0.2.0/24')");await pool.query("INSERT INTO user_space_access(user_id,space_id) VALUES('fm-space','fm-space-a')");
  await pool.query("INSERT INTO user_module_access(user_id,module_id) VALUES('fm-reader','fiber-planner'),('fm-space','fiber-planner')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);assert.deepEqual(await migrateModuleSchemas(pool,modules),{applied:[],failed:[]});
  await t.test('named image maps and bounded PNG background are stored; malformed input creates nothing',async()=>{
   m1=(await call('POST','/maps?companyId=fm-a',map('CAMPUS'))).item;m2=(await call('POST','/maps?companyId=fm-a',map('FLOOR'))).item;other=(await call('POST','/maps?companyId=fm-b',map('CAMPUS'))).item;
   assert.equal(m1.coordinateSystem,'image-normalized');assert.deepEqual(m1.background,pngBackground(background));assert.deepEqual(m1.placements,[]);
   await assert.rejects(call('POST','/maps?companyId=fm-a',map('CAMPUS')),{status:409});
   for(const body of [{...map('BAD'),background:'data:image/svg+xml;base64,PHN2Zy8+'},{...map('BAD'),companyId:'fm-b'},{...map('BAD'),coordinateSystem:'geographic'}])await assert.rejects(call('POST','/maps?companyId=fm-a',body),{status:400});
   const list=await call('GET','/maps?companyId=fm-a');assert.equal(list.items.length,2);assert.equal('background' in list.items[0],false);assert.equal((await call('GET','/maps?companyId=fm-a&q=%25')).items.length,0);
   a=(await call('POST','/points?companyId=fm-a',point('ENTRY'))).item;b=(await call('POST','/points?companyId=fm-a',point('RACK'))).item;foreign=(await call('POST','/points?companyId=fm-b',point('ENTRY'))).item;
   cable=(await call('POST','/cables?companyId=fm-a',{code:'C-24',name:'Cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12,12]})).item;
   route=(await call('POST','/routes?companyId=fm-a',{code:'R-1',name:'Route',notes:'',steps:[{pointId:a.id},{pointId:b.id}],cableIds:[cable.id],allowRepeatedPoints:false})).item;
  });
  await t.test('reuse one point on two maps, global rename, independent normalized positions and stable placement identity',async()=>{
   m1=(await call('PUT','/maps/'+m1.id+'/placements',{revision:m1.revision,placements:[{pointId:a.id,x:.2,y:.3},{pointId:b.id,x:.8,y:.7}]})).item;
   m2=(await call('PUT','/maps/'+m2.id+'/placements',{revision:m2.revision,placements:[{pointId:a.id,x:.9,y:.1}]})).item;
   assert.notEqual(m1.placements[0].id,m2.placements[0].id);assert.equal((await call('GET','/points/'+a.id)).item.maps.length,2);
   await call('PUT','/points/'+a.id,{...point('ENTRY'),name:'Renamed entry',revision:a.revision});
   for(const m of [m1,m2])assert.equal((await call('GET','/maps/'+m.id)).item.placements.find(p=>p.pointId===a.id).name,'Renamed entry');
   const beforeId=m1.placements.find(p=>p.pointId===a.id).id,body=positions(m1);body.placements.find(p=>p.pointId===a.id).x=.4;m1=(await call('PUT','/maps/'+m1.id+'/placements',body)).item;
   assert.equal(m1.placements.find(p=>p.pointId===a.id).id,beforeId);assert.equal((await call('GET','/maps/'+m2.id)).item.placements[0].x,.9);
   assert.deepEqual((await call('GET','/routes/'+route.id)).item.steps.map(s=>s.id),route.steps.map(s=>s.id));assert.deepEqual((await call('GET','/cables/'+cable.id)).item,cable);
  });
  await t.test('stale, invalid, foreign and forged placements reject atomically; company FKs enforce ownership',async()=>{
   for(const body of [{revision:1,placements:[]},{...positions(m1),placements:[{pointId:foreign.id,x:.2,y:.2}]},
    {...positions(m1),placements:[{id:m2.placements[0].id,pointId:a.id,x:.2,y:.3}]},
    {...positions(m1),placements:[{pointId:a.id,x:181,y:33}]},{...positions(m1),placements:[{pointId:a.id,x:null,y:.3}]},
    {...positions(m1),placements:[{pointId:a.id,x:.1,y:.1},{pointId:a.id,x:.5,y:.5}]}]){
    const count=audits.length;await assert.rejects(call('PUT','/maps/'+m1.id+'/placements',body));assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);assert.equal(audits.length,count);
   }
   await assert.rejects(pool.query('INSERT INTO fiber_planner_placements(id,map_id,company_id,point_id,x,y) VALUES($1,$2,$3,$4,.5,.5)',[randomUUID(),m1.id,'fm-a',foreign.id]),{code:'23503'});
  });
  await t.test('replacing a used background requires explicit confirmation and preserves placements',async()=>{
   const before=m1.placements;await assert.rejects(call('PUT','/maps/'+m1.id,{...metadata(m1),background:replacement}),{status:409});
   assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);
   m1=(await call('PUT','/maps/'+m1.id,{...metadata(m1),background:replacement,confirmBackgroundReplace:true})).item;assert.deepEqual(m1.placements,before);assert.equal(m1.background.width,20);
  });
  await t.test('failed partial placement batch rolls back every placement and revision',async()=>{
   let inserts=0;const broken=createModule({...context,pool:{query:pool.query.bind(pool),connect:async()=>{const client=await pool.connect();return {query:async(...args)=>{if(args[0].startsWith('INSERT INTO fiber_planner_placements')&&++inserts===2)throw new Error('Synthetic placement failure');return client.query(...args);},release:()=>client.release()};}}});
   const body=positions(m1);body.placements.forEach(p=>{p.x=.6;});const count=audits.length;
   await assert.rejects(broken.handle({method:'PUT',body},{},new URL('http://fixture/api/fiber-planner/maps/'+m1.id+'/placements'),admin),/Synthetic placement failure/);
   assert.deepEqual((await call('GET','/maps/'+m1.id)).item,m1);assert.equal(audits.length,count);
  });
  await t.test('removing a placement or map preserves shared points, other maps, routes and cables',async()=>{
   const unused=(await call('POST','/points?companyId=fm-a',point('PLACED-ONLY'))).item;
   m2=(await call('PUT','/maps/'+m2.id+'/placements',{revision:m2.revision,placements:[...positions(m2).placements,{pointId:unused.id,x:.4,y:.4}]})).item;
   await assert.rejects(call('DELETE','/points/'+unused.id,{revision:1}),{status:409});
   m1=(await call('PUT','/maps/'+m1.id+'/placements',{revision:m1.revision,placements:[]})).item;assert.equal((await call('GET','/points/'+a.id)).item.maps.length,1);
   await call('DELETE','/maps/'+m1.id,{revision:m1.revision});await assert.rejects(call('GET','/maps/'+m1.id),{status:404});
   assert.deepEqual((await call('GET','/maps/'+m2.id)).item,m2);assert.equal((await call('GET','/points/'+a.id)).item.id,a.id);assert.equal((await call('GET','/routes/'+route.id)).item.id,route.id);assert.deepEqual((await call('GET','/cables/'+cable.id)).item,cable);
   m1=(await call('POST','/maps?companyId=fm-a',map('CAMPUS'))).item;assert.deepEqual(m1.placements,[]);
  });
  await t.test('server module/company scope and viewer write denial; restart retains image and placement state',async()=>{
   assert.equal((await call('GET','/maps/'+m2.id,null,reader)).canEdit,false);
   for(const u of [reader,space])await assert.rejects(call('GET','/maps/'+other.id,null,u),{status:404});
   for(const u of [none,null])await assert.rejects(call('GET','/maps/'+m2.id,null,u),{status:403});
   await assert.rejects(call('GET','/maps?companyId=fm-a',null,space),{status:404});
   for(const [method,path,body] of [['POST','/maps?companyId=fm-a',map('NO')],['PUT','/maps/'+m2.id,metadata(m2)],['PUT','/maps/'+m2.id+'/placements',positions(m2)],['DELETE','/maps/'+m2.id,{revision:m2.revision}]])await assert.rejects(call(method,path,body,reader),{status:403});
   module=createModule(context);assert.deepEqual((await call('GET','/maps/'+m2.id)).item,m2);
   await pool.query("DELETE FROM user_company_access WHERE user_id='fm-reader'");await assert.rejects(call('GET','/maps/'+m2.id,null,reader),{status:404});
   await pool.query("UPDATE companies SET deleted_at=now() WHERE id='fm-b'");await assert.rejects(call('GET','/maps/'+other.id),{status:404});
  });
  if(process.env.FIBER_TEST_DATABASE_URL)await t.test('concurrent placement writers cannot overwrite the same map revision',async()=>{
   const results=await Promise.allSettled([.3,.7].map(x=>call('PUT','/maps/'+m2.id+'/placements',{revision:m2.revision,placements:positions(m2).placements.map(p=>({...p,x}))})));
   assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  });
 }finally{await pool.end();}
});
