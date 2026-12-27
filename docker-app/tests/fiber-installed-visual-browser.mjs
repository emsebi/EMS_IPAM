// Real VM/runtime acceptance. Only IDs created by this invocation in a new
// temporary company may be mutated or removed. No user map/device is exercised.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from 'playwright/test';
import fixture from '../../scripts/fiber-installed-fixture.cjs';
const source=process.env.FIBER_SOURCE_SHA,app=process.env.FIBER_BROWSER_APP,phase=process.env.FIBER_BROWSER_PHASE;
assert.equal(source,'1f405e20668e1ec1f208f58828e28674bc446339');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
const page=await context.newPage(),errors=[],state={company:null,points:[],cables:[],routes:[],maps:[],panels:[],groups:new Set(),adapters:[]};let stage='login',failure,cleaned=false,cookie=false;
page.on('pageerror',e=>errors.push(e.name));
const api=async(method,url,body,status=200)=>{const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected owned-fixture API result');return r.json();};
const optical=p=>prefix+'/optical/'+p.id;
const masks=()=>['#companySelect','#spaceSelect','#loggedInUserName','#fpGeoCompany','#fpMapsCompany','#fpMapPointPicker','#fpMapRoutePicker'].map(s=>page.locator(s));
async function cleanup(){
 if(!state.company){cleaned=true;return;}
 // Fail closed on any unowned asset; do not delete by name/prefix or purge a pre-existing company.
 const detail=await api('GET','/api/companies/'+state.company.id);assert.equal(detail.company.name,state.company.name);assert.equal(detail.company.code,state.company.code);
 for(const field of ['contacts','connections','spaces','personnel'])assert.equal(detail[field].length,0,'Unexpected company data');
 for(const type of ['points','cables','routes','maps']){const actual=(await api('GET',prefix+'/'+type+'?companyId='+state.company.id)).items;assert.deepEqual(actual.map(x=>x.id).sort(),state[type].map(x=>x.id).sort(),'Unowned fixture asset');}
 for(const p of state.points){
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  for(const l of data.links)await api('DELETE',optical(p)+'/connections/'+l.id);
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.13.1-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-isolated-scope';const token=randomUUID();const created=await api('POST','/api/companies',{name:'آزمایش موقت فیبر '+token,code:'VISUAL-'+token,kind:'site'},201);state.company={id:created.id,name:'آزمایش موقت فیبر '+token,code:'VISUAL-'+token};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE','rack','مبدأ آزمایشی'],['JOINT','closure','مفصل آزمایشی'],['ODC-02','odc','کابینت آخر آزمایشی'],['BUILDING-B','building','ساختمان ب آزمایشی']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'planned',location:'Synthetic acceptance only',notes:token},201)).item);
 const [a,joint,odc,b]=state.points;
 for(const [code,steps] of [['FEED-A',[a,joint]],['INCOMING',[joint,odc]],['DROP-4',[odc,b]]]){const c=(await api('POST',prefix+'/cables'+query,{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:[4]},201)).item;state.cables.push(c);state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-'+code,name:code,notes:token,allowRepeatedPoints:false,steps:steps.map(p=>({pointId:p.id})),cableIds:[c.id]},201)).item);}
 const panel=await api('POST',optical(odc)+'/panels',{code:'PP-ODC-02',name:'پنل آزمایشی دو زوج',adapters:2,duplex:true},201);state.panels.push({...panel,pointId:odc.id});
 const incoming=(await api('GET',optical(odc))).ends.find(e=>e.cableId===state.cables[1].id),spec=Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,incoming[k]]));
 state.groups.add((await api('POST',optical(odc)+'/links',{a:{...spec,first:1,last:4},b:{panelId:panel.id,panelFace:'rear',first:1,last:4}},201)).id);
 for(let port=1;port<=4;port++){await api('PUT',optical(odc)+'/adapters/'+panel.id,{port,connected:true,revision:0,panelRevision:1});state.adapters.push({panelId:panel.id,port});}
 let map=(await api('POST',prefix+'/maps'+query,{code:'VISUAL-ACCEPTANCE',name:'نمونه مستقل اتصال تصویری',notes:token,background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.1+i*.25,y:.4}))})).item;state.maps[0]=map;
 const open=async(point=odc,mode='termination')=>{await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.locator('[data-open-visual-connections]').click();await expect(page.locator('[data-visual-core]')).toHaveCount(8);await page.locator('[data-visual-mode]').selectOption(mode);if(mode==='termination')await page.locator('[data-visual-face]').selectOption('front');};
 stage='Persian-splice-entry';await open(joint,'splice');const sd=page.locator('[data-visual-point]');
 const spliceCore=(role,c,n)=>sd.locator('[data-visual-role="'+role+'"][data-visual-cable="'+c.id+'"][data-visual-core="'+n+'"]');
 const saveSplice=async n=>{
  await spliceCore('a',state.cables[0],n).click();await spliceCore('b',state.cables[1],n).click();await sd.locator('[data-visual-review]').click();await expect(sd.locator('[data-visual-confirm]')).toBeEnabled();await expect(sd.locator('[data-visual-save]')).toBeDisabled();
  if(n===1)await page.screenshot({path:path.join(out,'fiber-installed-visual-splice-preview-fa.png'),mask:masks()});
  await sd.locator('[data-visual-confirm]').check();const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(joint)+'/links')&&r.request().method()==='POST'),sd.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);state.groups.add((await r.json()).id);await expect(spliceCore('a',state.cables[0],n)).toHaveAttribute('data-connected','true');
 };
 for(let n=1;n<=4;n++){stage='Persian-splice-save-'+n;await saveSplice(n);}
 stage='Persian-splice-reopen';await sd.locator('[data-visual-close]').click();await page.reload();await open(joint,'splice');await expect(sd.locator('[data-visual-wire="saved"]')).toHaveCount(4);
 const traceSplice=async(c,n)=>{await spliceCore('a',c,n).click();await sd.locator('[data-visual-run-trace]').click();await expect(sd.locator('[data-visual-trace-reason]')).toHaveCount(2);};
 for(const c of state.cables.slice(0,2)){await traceSplice(c,1);await expect(sd.locator('[data-visual-hop="cable"]')).toHaveCount(2);}
 await page.screenshot({path:path.join(out,'fiber-installed-visual-splice-saved-fa.png'),mask:masks()});
 stage='owned-splice-gap';await spliceCore('a',state.cables[0],1).click();page.once('dialog',x=>x.accept());const [cut]=await Promise.all([page.waitForResponse(r=>r.url().includes('/connections/')&&r.request().method()==='DELETE'),sd.locator('[data-visual-disconnect]').click()]);assert.equal(cut.status(),200);await expect(sd.locator('[data-visual-wire="saved"]')).toHaveCount(3);await traceSplice(state.cables[0],1);await expect(sd.locator('[data-visual-hop="cable"]')).toHaveCount(1);await expect(sd.locator('[data-visual-trace-reason="unconnected"]')).toHaveCount(2);
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);for(const r of state.routes)assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);
 stage='owned-splice-reconnect';await saveSplice(1);await expect(sd.locator('[data-visual-wire="saved"]')).toHaveCount(4);await sd.locator('[data-visual-close]').click();
 stage='Persian-visual-entry';await open();const d=page.locator('[data-visual-point]'),core=n=>d.locator('[data-visual-core="'+n+'"][data-visual-cable="'+state.cables[2].id+'"]'),port=n=>d.locator('[data-visual-port="'+n+'"]');
 for(let n=1;n<=4;n++){
  stage='Persian-visual-save-'+n;await core(n).click();await port(n).click();await d.locator('[data-visual-review]').click();await expect(d.locator('[data-visual-confirm]')).toBeEnabled();await expect(d.locator('[data-visual-save]')).toBeDisabled();
  if(n===1)await page.screenshot({path:path.join(out,'fiber-installed-visual-preview-fa.png'),mask:masks()});
  await d.locator('[data-visual-confirm]').check();const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(odc)+'/links')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);state.groups.add((await r.json()).id);await expect(core(n)).toHaveAttribute('data-connected','true');
 }
 stage='Persian-reopen-and-trace';await d.locator('[data-visual-close]').click();await page.reload();await open();await expect(d.locator('[data-visual-wire="saved"]')).toHaveCount(4);
 const trace=async n=>{await core(n).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-trace-reason]')).toHaveCount(2);};
 for(let n=1;n<=4;n++){await trace(n);await expect(d.locator('[data-visual-hop="cable"]')).toHaveCount(3);await expect(d.locator('[data-visual-hop="adapter"]')).toHaveCount(1);}
 await d.locator('[data-visual-cables]').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'fiber-installed-visual-saved-fa.png'),mask:masks()});
 stage='owned-gap-with-cable-preserved';await core(1).click();page.once('dialog',x=>x.accept());const [removed]=await Promise.all([page.waitForResponse(r=>r.url().includes('/connections/')&&r.request().method()==='DELETE'),d.locator('[data-visual-disconnect]').click()]);assert.equal(removed.status(),200);await expect(core(1)).toHaveAttribute('data-connected','false');await trace(1);await expect(d.locator('[data-visual-hop="cable"]')).toHaveCount(1);await expect(d.locator('[data-visual-trace-reason="unconnected"]')).toHaveCount(2);await trace(2);await expect(d.locator('[data-visual-hop="cable"]')).toHaveCount(3);
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);for(const r of state.routes)assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.13.1-lab.1',phase,target:phase==='installed'?'existing VM panel :8888':'restored isolated VM clone',language:'fa',fixtureScope:'new temporary company; only this invocation IDs',fixtureCleanup:cleaned,visualSaveFourCores:!failure,visualSpliceFourCores:!failure,spliceGapPreservesMapCable:!failure,reopenAndTrace:!failure,gapPreservesMapCable:!failure,userAcceptance:'pending',errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Visual installed acceptance failed at '+(failure.stage||'cleanup'));
console.log('PASS actual runtime visual Fiber: Persian splice and termination preview/save 1–4, reopen, trace, gap and owned fixture cleanup');
