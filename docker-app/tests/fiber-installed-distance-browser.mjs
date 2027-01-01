// Real VM/runtime acceptance. Only IDs created by this invocation in a new
// temporary company may be mutated or removed. No user map/device is exercised.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from 'playwright/test';
import fixture from '../../scripts/fiber-installed-fixture.cjs';
const source=process.env.FIBER_SOURCE_SHA,app=process.env.FIBER_BROWSER_APP,phase=process.env.FIBER_BROWSER_PHASE;
assert.equal(source,'d8038cd8e99afdf5d26d4e3cc57bea6896fbb9e4');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
let base,env;
if(phase==='fixture'){
 assert.equal(app,'fixture');base='http://127.0.0.1:18918';env={EMS_ADMIN_USERNAME:'test-admin',EMS_ADMIN_PASSWORD:'Test-Password-01'};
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
 const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected owned-fixture API result');const data=await r.json();
 if(method==='POST'&&r.status()===201&&(url.endsWith('/batches')||url.endsWith('/panels')))record(url,data);
 return data;
};
const optical=p=>prefix+'/optical/'+p.id;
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.23.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);


 stage='owned-distance-scope';const token=randomUUID(),name='آزمایش موقت طول فیبر '+token,code='DIST-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+created.id,nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 for(const [code,kind,name] of [['SOURCE','rack','رک مبدأ'],['MH-01','manhole','منهول'],['ODC-01','odc','مقصد']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'as-built',location:'Synthetic',notes:token},201)).item);
 const cable=(await api('POST',prefix+'/cables'+query,{code:'FD-A',name:'کابل آزمایشی',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:[12]},201)).item;state.cables.push(cable);
 const route=(await api('POST',prefix+'/routes'+query,{code:'FD-R',name:'مسیر آزمایشی',notes:token,allowRepeatedPoints:false,steps:state.points.map(p=>({pointId:p.id})),cableIds:[cable.id]},201)).item;state.routes.push(route);
 const pathDistance=prefix+'/routes/'+route.id+'/distances/'+cable.id;
 async function routeView(){
  await nav.click();await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption(created.id);await page.locator('[data-plant-id="'+route.id+'"]').click();await page.locator('[data-route-distance="'+cable.id+'"]').click();const d=page.locator('[data-distance-editor]');await expect(d.locator('[data-distance-row]')).toHaveCount(2);return d;
 }
 stage='persian-entry-and-reopen';let d=await routeView();const field=(i,k)=>d.locator('[data-distance-row="'+i+'"] [data-distance-field="'+k+'"]');
 for(const [i,length,end] of [[0,180,20],[1,50,5]]){await field(i,'lengthM').fill(String(length));await field(i,'startSlackM').fill('0');await field(i,'endSlackM').fill(String(end));}
 await expect(d.locator('[data-distance-total]')).toContainText('255 m');await d.locator('[data-distance-save]').click();await expect(d.locator('[role=status]')).toContainText('ذخیره شد');
 assert.equal((await api('GET',pathDistance)).item.spans[0].endSlackM,20);
 await d.screenshot({path:path.join(out,'fiber-installed-distance-entry-fa.png')});await d.getByRole('button',{name:'بستن',exact:true}).click();
 await page.reload();d=await routeView();await expect(field(0,'lengthM')).toHaveValue('180');await expect(field(0,'endSlackM')).toHaveValue('20');await d.getByRole('button',{name:'بستن',exact:true}).click();
 stage='trace-manhole';await nav.click();await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption(created.id);await page.locator('[data-plant-id="'+state.points[0].id+'"]').click();
 await page.locator('[data-open-visual-connections]').click();const v=page.locator('[data-visual-point]');await v.locator('[data-visual-cable-select=a]').selectOption(cable.id+':start');await v.locator('[data-visual-role=a][data-visual-core="1"]').click();await v.locator('[data-visual-run-trace]').click();
 const loc=v.locator('[data-distance-locator]');await expect(loc).toHaveCount(1);await loc.locator('summary').click();const result=loc.locator('[data-distance-location]');
 await loc.locator('[data-distance-event]').fill('200');await loc.locator('[data-distance-locate]').click();await expect(result).toHaveAttribute('data-location-status','located');await expect(result).toContainText('MH-01');await expect(result).toContainText('200 m');
 await loc.locator('[data-distance-reference]').selectOption('instrument');await loc.locator('[data-distance-event]').fill('300');await loc.locator('[data-distance-launch]').fill('100');await loc.locator('[data-distance-locate]').click();await expect(result).toHaveAttribute('data-location-status','located');await expect(result).toContainText('MH-01');await expect(result).toContainText('200 m');
 await loc.screenshot({path:path.join(out,'fiber-installed-distance-location-fa.png')});
 stage='unknown-length-no-guess';const current=(await api('GET',pathDistance)).item;
 await api('PUT',pathDistance,{revision:current.revision,routeRevision:route.revision,spans:current.spans.map((s,i)=>i?s:{...s,lengthM:null})});
 await loc.locator('[data-distance-locate]').click();await expect(result).toHaveAttribute('data-location-status','unknown-length');await expect(result).not.toContainText('MH-01');
 await loc.screenshot({path:path.join(out,'fiber-installed-distance-unknown-fa.png')});
 await v.locator('[data-visual-close]').click();assert.deepEqual((await api('GET',prefix+'/routes/'+route.id)).item,route);
 await verifyOwned();assert.deepEqual(errors,[]);checks={savedSpans:true,linkAndInstrumentSameManhole:true,unknownLengthNoGuess:true,routeRevisionUnchanged:true};
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';if(phase==='rehearsal'&&!failure){await verifyOwned();}else await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.23.0-lab.1',phase,language:'fa',fixtureScope:'new temporary owned company only',checks,cleaned,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Distance installed acceptance failed at '+(failure.stage||'cleanup'));
assert.equal(cleaned,phase!=='rehearsal');console.log('PASS saved span/slack and equivalent link/OTDR location; unknown length stops; owned fixture lifecycle');
