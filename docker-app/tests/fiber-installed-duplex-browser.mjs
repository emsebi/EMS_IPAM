// Real VM/runtime acceptance. Only IDs created by this invocation in a new
// temporary company may be mutated or removed. No user map/device is exercised.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from 'playwright/test';
import fixture from '../../scripts/fiber-installed-fixture.cjs';
import {visualPatchAcceptance} from './helpers/fiber-visual-patch-browser.mjs';
const source=process.env.FIBER_SOURCE_SHA,app=process.env.FIBER_BROWSER_APP,phase=process.env.FIBER_BROWSER_PHASE;
assert.equal(source,'eca95661a6772cd6908302d8cbbd1ef0ed5e23c5');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture','rollback'].includes(phase));
let base,env;
if(phase==='fixture'){
 assert.equal(app,'fixture');base='http://127.0.0.1:18907';env={EMS_ADMIN_USERNAME:'test-admin',EMS_ADMIN_PASSWORD:'Test-Password-01'};
}else{
 assert.ok(app==='ems-ipam-app-1'||/^ems-fiber-check-[a-f0-9]{12}-app$/.test(app));
 const obj=JSON.parse(execFileSync('docker',['inspect',app],{encoding:'utf8'}))[0];
 base='http://127.0.0.1:8888';
 if(phase==='installed')assert.equal(app,'ems-ipam-app-1');
 else{const tag=app.replace(/-app$/,'');assert.equal(obj.Config.Labels['ems.fiber-check'],tag);const net=obj.NetworkSettings.Networks[tag+'-net'];assert.ok(net&&/^(172\.|192\.168\.|10\.)/.test(net.IPAddress));base='http://'+net.IPAddress+':8080';}
 env=Object.fromEntries(obj.Config.Env.map(v=>{const i=v.indexOf('=');return[v.slice(0,i),v.slice(i+1)];}));
}
const out=path.join(process.env.FIBER_EVIDENCE,phase),prefix='/api/fiber-planner';
await mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']}),context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});
await context.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
const page=await context.newPage(),errors=[],ownershipErrors=[],pending=[],state={company:null,points:[],cables:[],routes:[],maps:[],panels:[],groups:new Set(),adapters:[],cassettes:[]};let stage='login',failure,cleaned=false,cookie=false,checks={};
page.on('pageerror',e=>errors.push(e.name));
const record=(url,data)=>{
 const pathname=new URL(url,base).pathname;
 const point=state.points.find(p=>pathname===prefix+'/optical/'+p.id+'/batches'||pathname===prefix+'/optical/'+p.id+'/panels');
 assert.ok(point,'Write response does not belong to this invocation');
 if(pathname.endsWith('/batches')){assert.equal(data.atomic,true);assert.match(data.id,/^[a-f0-9-]{36}$/);state.groups.add(data.id);}
 else{assert.match(data.id,/^[a-f0-9-]{36}$/);state.panels.push({...data,pointId:point.id});}
};
page.on('response',response=>{
 if(response.request().method()==='POST'&&response.status()===201&&new URL(response.url()).pathname.endsWith('/batches')){
  const task=response.json().then(data=>record(response.url(),data)).catch(e=>ownershipErrors.push(e.name));pending.push(task);
 }
});
async function settle(){await Promise.all(pending);assert.deepEqual(ownershipErrors,[]);}
const api=async(method,url,body,status=200)=>{
 if(phase==='rollback')assert.ok(method==='GET'||(method==='POST'&&url==='/api/auth/logout'),'Rollback proof is read-only');
 const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected owned-fixture API result');const data=await r.json();
 if(method==='POST'&&r.status()===201&&(url.endsWith('/batches')||url.endsWith('/panels')))record(url,data);
 return data;
};
const optical=p=>prefix+'/optical/'+p.id;
const proofFile=path.join(process.env.FIBER_EVIDENCE,'rehearsal','duplex-owned-private.json');
async function verifyOwned(){
 await settle();
 if(!state.company){cleaned=true;return;}
 // Fail closed on any unowned asset; do not delete by name/prefix or purge a pre-existing company.
 const detail=await api('GET','/api/companies/'+state.company.id);assert.equal(detail.company.name,state.company.name);assert.equal(detail.company.code,state.company.code);
 for(const field of ['contacts','connections','spaces','personnel'])assert.equal(detail[field].length,0,'Unexpected company data');
 for(const type of ['points','cables','routes','maps']){const actual=(await api('GET',prefix+'/'+type+'?companyId='+state.company.id)).items;assert.deepEqual(actual.map(x=>x.id).sort(),state[type].map(x=>x.id).sort(),'Unowned fixture asset');}
 for(const p of state.points){
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  const cassettes=(await api('GET',optical(p)+'/cassettes')).cassettes;
  assert.deepEqual(cassettes.map(x=>x.id).sort(),state.cassettes.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
 }
}
async function cleanup(){
 if(!state.company){cleaned=true;return;}await verifyOwned();
 for(const p of state.points){
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  for(const l of data.links)await api('DELETE',optical(p)+'/connections/'+l.id);
  for(const c of state.cassettes.filter(x=>x.pointId===p.id))await api('DELETE',optical(p)+'/cassettes/'+c.id+'?revision=1');
  for(const panel of data.panels){
   assert.equal(panel.revision,1);const records=(await api('GET',optical(p)+'/adapters')).adapters.filter(a=>a.panelId===panel.id);
   for(const a of records){assert.ok(state.adapters.some(x=>x.panelId===a.panelId&&x.port===a.port));assert.equal(a.revision,1);assert.equal(a.connected,true);await api('PUT',optical(p)+'/adapters/'+a.panelId,{port:a.port,connected:false,revision:a.revision,panelRevision:panel.revision});}
   await api('DELETE',optical(p)+'/panels/'+panel.id+'?revision=1');
  }
 }
 for(const m of state.maps){const current=(await api('GET',prefix+'/maps/'+m.id)).item;assert.equal(current.revision,m.revision);assert.equal(current.code,m.code);await api('DELETE',prefix+'/maps/'+m.id,{revision:m.revision});}
 for(const r of state.routes){const current=(await api('GET',prefix+'/routes/'+r.id)).item;assert.equal(current.revision,r.revision);assert.equal(current.code,r.code);const cleared=(await api('PUT',prefix+'/routes/'+r.id,{code:r.code,name:r.name,notes:r.notes,allowRepeatedPoints:r.allowRepeatedPoints,steps:r.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[],revision:r.revision})).item;await api('DELETE',prefix+'/routes/'+r.id,{revision:cleared.revision});}
 for(const c of state.cables){const current=(await api('GET',prefix+'/cables/'+c.id)).item;assert.equal(current.revision,c.revision);assert.equal(current.code,c.code);await api('DELETE',prefix+'/cables/'+c.id,{revision:c.revision});}
 for(const p of state.points){const current=(await api('GET',prefix+'/points/'+p.id)).item;assert.equal(current.revision,p.revision);assert.equal(current.code,p.code);await api('DELETE',prefix+'/points/'+p.id,{revision:p.revision});}
 // The company was returned by POST in this invocation and all its assets have been individually checked/removed.
 await api('DELETE','/api/companies/'+state.company.id);await api('DELETE','/api/trash/company/'+state.company.id);cleaned=true;
}

try{
 await page.goto('/');await page.locator('#loginUsername').fill(env.EMS_ADMIN_USERNAME);await page.locator('#loginPassword').fill(env.EMS_ADMIN_PASSWORD);await page.locator('#loginForm [type=submit]').click();await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').waitFor();cookie=true;
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,phase==='rollback'?'0.17.0-lab.1':'0.18.0-lab.1');
 if(phase==='rollback'){
  stage='old-backend-preserved-lanes-readback';
  const proof=JSON.parse(await readFile(proofFile,'utf8'));assert.equal(proof.source,source);assert.equal(proof.app,app);assert.ok(proof.links.length>=4);
  const links=(await api('GET',optical(proof.rack))).links;
  const withoutGrouping=l=>{const out=structuredClone(l);if(out.patchCord)delete out.patchCord.duplex;return out;};
  assert.deepEqual(links.map(withoutGrouping).sort((a,b)=>a.id.localeCompare(b.id)),proof.links.map(withoutGrouping).sort((a,b)=>a.id.localeCompare(b.id)));
  stage='old-backend-crossed-lanes-reverse-trace';
  for(const l of proof.duplexLinks)for(const [from,to] of [[l.a,l.b],[l.b,l.a]]){
   const traced=(await api('GET',optical(proof.rack)+'/trace?'+new URLSearchParams({panelId:from.panelId,port:String(from.port),face:from.panelFace,direction:'external'}))).directions;
   const route=traced.find(p=>p.hops.some(h=>h.kind==='patch-cord'&&h.code===l.patchCord.code));assert.ok(route);assert.equal(route.reason,'panel');
   assert.equal(route.hops.filter(h=>h.kind==='patch-cord').length,1);assert.ok(!route.hops.some(h=>['cable','adapter'].includes(h.kind)));
   const endpoint=route.hops.filter(h=>h.kind==='panel').at(-1);assert.deepEqual([endpoint.panelId,endpoint.port,endpoint.face],[to.panelId,to.port,to.panelFace]);
  }
  checks={oldBackendReadback:true,oldBackendSeparateReverseLaneTrace:true};
 }else{
  if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
  stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت پچ‌کورد '+token,code='DUP-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
  const query='?companyId='+state.company.id;
  for(const [code,kind,name] of [['SOURCE72','endpoint','مبدأ کابل مصنوعی'],['RACK','rack','رک آزمایشی پچ‌کورد']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; physical geometry unknown',notes:token},201)).item);
  const [origin,rack]=state.points;
  const cable=(await api('POST',prefix+'/cables'+query,{code:'A72',name:'کابل آزمایشی ۷۲ کور',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:Array(6).fill(12)},201)).item;state.cables.push(cable);
  state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-A72',name:'ترتیب نقاط مصنوعی',notes:'Geometry and lengths unknown',steps:state.points.map(p=>({pointId:p.id})),cableIds:[cable.id],allowRepeatedPoints:false},201)).item);
  let map=(await api('POST',prefix+'/maps'+query,{code:'DUPLEX-MAP',name:'پچ‌کورد duplex ـ نمونه مستقل',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(map);
  map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.2+i*.55,y:.4}))})).item;state.maps[0]=map;
  const d=page.locator('[data-visual-point]');
  const open=async mode=>{
   await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+rack.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption(mode);return d;
  };
  const end=(await api('GET',optical(rack))).ends.find(e=>e.cableId===cable.id);assert.ok(end);
  const sourceSpec=Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]]),['first',61],['last',61]]);
  stage='Persian-visual-patch-and-duplex-conflict-save-reopen-trace';
  const result=await visualPatchAcceptance({page,api,path:optical(rack),open,sourceSpec,screenshotDir:out,capture:async name=>{
   // Only the synthetic rack dialog is captured, never the existing company list or user header.
   await d.screenshot({path:path.join(out,name)});
  }});checks=result.checks;
  await settle();await verifyOwned();
  for(const r of state.routes){const geometry=(await api('GET',prefix+'/maps/'+map.id+'/routes/'+r.id+'/geometry')).item;assert.equal(geometry.revision,0);assert.deepEqual(geometry.segments,[]);assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);}
  assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);assert.deepEqual(errors,[]);
  if(phase==='rehearsal')await writeFile(proofFile,JSON.stringify({source,app,rack,links:(await api('GET',optical(rack))).links,duplexLinks:result.duplexLinks}),{mode:0o600});
 }
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{
  if(phase!=='rollback'){stage='owned-fixture-cleanup';if(phase==='rehearsal'&&!failure)await verifyOwned();else await cleanup();}
 }catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:phase==='rollback'?'0.17.0-lab.1':'0.18.0-lab.1',phase,target:phase==='installed'?'existing VM panel :8888':phase==='fixture'?'disposable hosted fixture':'restored isolated VM clone',language:'fa',fixtureScope:'new temporary company; only this invocation IDs',fixtureCleanup:cleaned,ownedCloneRetainedForRollback:['rehearsal','rollback'].includes(phase)&&!failure,...checks,userAcceptance:'pending',errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Duplex installed acceptance failed at '+(failure.stage||'cleanup'));
console.log(phase==='rollback'?'PASS old backend readback and separate crossed-lane reverse traces on retained clone fixture':'PASS actual runtime Persian simplex and duplex: shared atomic Save, occupied-socket rejection, reopen, independent reverse traces and owned fixture cleanup');
