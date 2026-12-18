import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
test('Geographic points and physical routes are persistent and independent of image placements',async()=>{
 let db,pool;if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});else{db=new PGlite();const query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??(r?.rows?.length||r?.affectedRows||0)};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'geo-admin',role:'admin'},viewer={id:'geo-viewer',role:'viewer'},deny=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw deny();},requireModuleAccess:async u=>{if(!u)throw deny();},audit:async()=>{}});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 const point=code=>({code,name:code,kind:'waypoint',status:'unknown',location:'',notes:''});
 try{
  await migrateDatabase(pool);await pool.query("INSERT INTO companies(id,name) VALUES('geo-a','Fiber Geographic Fixture A'),('geo-b','Fiber Geographic Fixture B')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('geo-viewer','geo-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('geo-viewer','geo-a')");
  const modules=[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}];assert.deepEqual((await migrateModuleSchemas(pool,modules)).failed,[]);
  const a=await call('POST','/geographic?companyId=geo-a',{point:point('A'),latitude:35,longitude:51});
  const b=await call('POST','/geographic?companyId=geo-a',{point:point('B'),latitude:35.01,longitude:51.02});
  const indoor=(await call('POST','/points?companyId=geo-a',point('INDOOR'))).item;
  assert.equal(a.status,201);await assert.rejects(call('POST','/geographic?companyId=geo-a',{point:point('INVALID'),latitude:90,longitude:0}),{status:400});
  await assert.rejects(call('POST','/geographic?companyId=geo-b',{pointId:a.id,revision:1,latitude:35,longitude:51}),{status:404});
  await assert.rejects(call('POST','/geographic?companyId=geo-a',{pointId:a.id,revision:0,latitude:35,longitude:51}),{status:409});
  await assert.rejects(call('POST','/geographic?companyId=geo-a',{pointId:a.id,revision:1,latitude:35,longitude:51},viewer),{status:403});
  const copper=(await call('POST','/cables?companyId=geo-a',{code:'LAN',name:'LAN',fiberType:'Cat6',routeColor:'#e67e22',notes:''})).item;
  const fiber=(await call('POST','/cables?companyId=geo-a',{code:'F',name:'F',fiberType:'SM',routeColor:'#238866',notes:'',tubes:[12]})).item;
  await call('POST','/routes?companyId=geo-a',{code:'R',name:'Route',notes:'',allowRepeatedPoints:false,steps:[{pointId:a.id},{pointId:b.id},{pointId:indoor.id}],cableIds:[copper.id,fiber.id]});
  const data=await call('GET','/geographic?companyId=geo-a',null,viewer);
  assert.equal(data.points.length,3);assert.equal(data.lines.length,1);assert.equal(data.lines[0].from,a.id);assert.deepEqual(data.lines[0].cables.map(c=>c.fiberType).sort(),['Cat6','SM']);assert.equal(data.canEdit,false);
  assert.equal(data.points.find(p=>p.id===indoor.id).geoRevision,0);
  await assert.rejects(call('GET','/geographic?companyId=geo-b',null,viewer),{status:404});
  // Connect two complete routes at the same actual endpoint, then terminate in a numbered panel.
  const second=(await call('POST','/cables?companyId=geo-a',{code:'F2',name:'Branch',fiberType:'SM',routeColor:'#238866',notes:'',tubes:[12]})).item;
  const end=(await call('POST','/points?companyId=geo-a',point('END'))).item;
  await call('POST','/routes?companyId=geo-a',{code:'R2',name:'Branch route',notes:'',allowRepeatedPoints:false,steps:[{pointId:indoor.id},{pointId:end.id}],cableIds:[second.id]});
  const read=id=>call('GET','/optical/'+id,null,viewer);
  const here=await read(indoor.id);
  const spec=(x,first,last)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,x[k]]),['first',first],['last',last]]);
  const mapping={a:spec(here.ends.find(e=>e.cableId===fiber.id),3,4),b:spec(here.ends.find(e=>e.cableId===second.id),1,2)};
  const group=await call('POST','/optical/'+indoor.id+'/links',mapping);assert.equal(group.count,2);
  await assert.rejects(call('POST','/optical/'+indoor.id+'/links',mapping),{status:409});assert.equal((await read(indoor.id)).links.length,2);
  await assert.rejects(call('POST','/optical/'+indoor.id+'/links',mapping,viewer),{status:403});
  const panel=await call('POST','/optical/'+end.id+'/panels',{code:'ODF3',name:'Rack panel',adapters:12,duplex:true});
  const branch=(await read(end.id)).ends.find(e=>e.cableId===second.id);
  await call('POST','/optical/'+end.id+'/links',{a:spec(branch,1,2),b:{panelId:panel.id,first:5,last:6}});
  const t=await call('GET','/optical/'+a.id+'/trace?cableId='+fiber.id+'&endSide=start&core=3',null,viewer);
  assert.deepEqual(t.directions[0].hops.map(h=>h.kind),['cable','splice','cable','panel']);
  assert.equal(t.directions[0].hops.at(-1).port,5);assert.equal(t.directions[0].hops.at(-1).adapter,3);assert.equal(t.directions[0].hops.at(-1).position,'upper');
  await call('DELETE','/optical/'+indoor.id+'/links/'+group.id);
  const disconnected=await call('GET','/optical/'+a.id+'/trace?cableId='+fiber.id+'&endSide=start&core=3',null,viewer);assert.equal(disconnected.directions[0].reason,'unconnected');
 }finally{await pool.end();}
});
