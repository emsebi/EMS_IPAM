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
assert.equal(source,'5f3e5631e968d24c4821d421c0d2d06d7a7e33f7');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
let base,env;
if(phase==='fixture'){
 assert.equal(app,'fixture');base='http://127.0.0.1:18919';env={EMS_ADMIN_USERNAME:'test-admin',EMS_ADMIN_PASSWORD:'Test-Password-01'};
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
const page=await context.newPage(),errors=[],ownershipErrors=[],pending=[],state={company:null,points:[],cables:[],routes:[],maps:[],geo:[],panels:[],groups:new Set(),adapters:[],cassettes:[]};let stage='login',failure,cleaned=false,cookie=false,checks={};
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
 const geographic=await api('GET',prefix+'/geographic?companyId='+state.company.id);
 assert.deepEqual(geographic.points.filter(p=>p.geoRevision).map(p=>[p.id,p.geoRevision]).sort(),state.geo.map(p=>[p.id,p.revision]).sort());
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.24.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);


 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت مسیر نوری '+token,code='TRACE-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+created.id,nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 for(const [code,kind,name] of [['SOURCE','rack','رک مبدأ'],['PASS','manhole','منهول'],['ODC','odc','ODC آزمایشی'],['MID','waypoint','نقطه میانی داخلی'],['DEST','building','ساختمان مقصد']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic',notes:token},201)).item);
 const [sourcePoint,pass,odc,mid,dest]=state.points;
 for(const [i,p] of [sourcePoint,pass,odc,dest].entries())state.geo.push(await api('POST',prefix+'/geographic'+query,{pointId:p.id,revision:0,latitude:20+i*.005,longitude:10+i*.008}));

 stage='Persian-two-independent-cables';
 for(const [code,cols] of [['A',['blue','green','orange','brown']],['B',['green','orange','blue','brown']]]){
  await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption(created.id);
  await page.locator('#fpNew').click();await page.locator('#fpField-code').fill(code);await page.locator('#fpField-name').fill('کابل آزمایشی '+code);await page.locator('#fpField-construction').selectOption('direct');await page.locator('#fpField-directTotal').selectOption('4');
  for(const [i,c] of cols.entries())await page.locator('[data-direct-color="'+(i+1)+'"]').selectOption(c);
  await page.locator('#fpPreviewProfile').click();await page.locator('#fpConfirmProfile').check();
  const [resp]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===prefix+'/cables'&&new URL(r.url()).searchParams.get('companyId')===created.id),page.locator('.fp-dialog button[type=submit]').click()]);
  assert.equal(resp.status(),201);const cable=(await resp.json()).item;assert.equal(cable.companyId,created.id);state.cables.push(cable);
  await page.locator('.fp-dialog').waitFor({state:'detached'});
 }
 stage='two-maps-and-gap';
 for(const [i,points] of [[0,[sourcePoint,pass,odc]],[1,[odc,mid,dest]]])state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-'+i,name:'مسیر آزمایشی '+i,notes:'Synthetic only',steps:points.map(p=>({pointId:p.id})),cableIds:[state.cables[i].id],allowRepeatedPoints:false},201)).item);
 const createMap=async(code,points)=>{
  let map=(await api('POST',prefix+'/maps'+query,{code,name:'نقشه آزمایشی '+code,notes:'Synthetic only',background:fixture.background},201)).item;const i=state.maps.length;state.maps.push(map);
  map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:points.map((p,i)=>({pointId:p.id,x:.15+i*(.7/(points.length-1)),y:.4}))})).item;state.maps[i]=map;return map;
 };
 const outdoor=await createMap('OUTDOOR',[sourcePoint,pass,odc]),indoor=await createMap('INDOOR',[odc,mid,dest]),gap=await createMap('GAP',[sourcePoint,odc]);
 const r=state.routes[1],geometry=prefix+'/maps/'+indoor.id+'/routes/'+r.id+'/geometry';
 await api('PUT',geometry,{revision:0,routeRevision:r.revision,mapRevision:indoor.revision,segments:[{fromStepId:r.steps[0].id,toStepId:r.steps[1].id,bends:[{x:.43,y:.72}]}]});
 const d=page.locator('[data-visual-point]');
 async function open(){await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(created.id);await page.locator('[data-map-id="'+outdoor.id+'"]').click();await page.locator('[data-map-point="'+odc.id+'"]').click();await page.getByRole('button',{name:/اتصال تصویری کور و پورت/}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption('splice');await d.locator('[data-visual-cable-select=a]').selectOption(state.cables[0].id+':end');await d.locator('[data-visual-cable-select=b]').selectOption(state.cables[1].id+':start');}
 const core=(role,n)=>d.locator('[data-visual-role="'+role+'"][data-visual-core="'+n+'"]');
 stage='Persian-explicit-splice';
 await open();await core('a',1).click();await core('b',2).click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);
 const [saved]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===optical(odc)+'/batches'),d.locator('[data-visual-save]').click()]);assert.equal(saved.status(),201);assert.equal((await saved.json()).count,1);await settle();await expect(d.locator('[data-visual-row=saved]')).toHaveCount(1);await d.locator('[data-visual-close]').click();
 stage='reload-trace-color-map-switch';
 await page.reload();await open();await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable][data-visual-core-color=blue]')).toHaveCount(1);await expect(d.locator('[data-visual-hop=cable][data-visual-core-color=orange]')).toHaveCount(1);
 await d.locator('[data-open-trace-maps]').click();const modal=page.locator('[data-optical-trace-maps]'),choice=modal.locator('[data-trace-map-choice]');
 await expect(choice).toBeEnabled();await choice.selectOption(outdoor.id);await expect(choice).toHaveValue(outdoor.id);
 await expect(modal.locator('[data-trace-map-segment][data-trace-core-color=blue]')).toHaveCount(2);await expect(modal.locator('[data-trace-map-segment][data-trace-core-color=orange]')).toHaveCount(0);
 await modal.screenshot({path:path.join(out,'fiber-installed-geotrace-outdoor-fa.png')});
 await choice.selectOption('geographic');await expect(choice).toHaveValue('geographic');
 const geo=modal.frameLocator('[data-trace-geographic-frame]');
 await expect(geo.locator('[data-geo-trace-segment][data-trace-core-color=blue]')).toHaveCount(2);
 await expect(geo.locator('[data-geo-trace-segment][data-trace-core-color=orange]')).toHaveCount(0);
 await expect(modal.locator('[data-trace-map-status]')).toContainText('میانبر ترسیم نمی‌شود');
 await expect(geo.locator('[data-geo-trace-point="'+dest.id+'"]')).toHaveCount(1);
 await modal.screenshot({path:path.join(out,'fiber-installed-geotrace-geographic-fa.png')});
 await geo.locator('[data-geo-trace-point="'+odc.id+'"]').click();await modal.locator('[data-trace-map-transition="'+indoor.id+'"]').click();await expect(choice).toHaveValue(indoor.id);
 await expect(modal.locator('[data-trace-map-segment][data-trace-core-color=orange]')).toHaveCount(2);
 await expect(modal.locator('[data-trace-map-navigation]')).toContainText(odc.code);
 const line=modal.locator('[data-trace-map-segment]:not([stroke-dasharray])');await expect(line).not.toHaveAttribute('stroke-dasharray',/.+/);assert.equal((await line.getAttribute('points')).split(' ').length,3);await expect(modal.locator('[data-trace-map-point="'+odc.id+'"]')).toHaveCount(1);
 await modal.screenshot({path:path.join(out,'fiber-installed-geotrace-indoor-fa.png')});
 await modal.locator('[data-trace-map-transition=geographic]').click();await expect(choice).toHaveValue('geographic');await expect(geo.locator('[data-geo-trace-segment][data-trace-core-color=blue]')).toHaveCount(2);
 stage='missing-visit-no-shortcut';await choice.selectOption(gap.id);await expect(choice).toHaveValue(gap.id);await expect(modal.locator('[data-trace-map-segment]')).toHaveCount(0);await expect(modal.locator('[data-trace-map-status]')).toContainText('میانبر ترسیم نمی‌شود');
 await modal.screenshot({path:path.join(out,'fiber-installed-geotrace-gap-fa.png')});
 await modal.locator('[data-trace-map-close]').click();await expect(modal).toHaveCount(0);await d.locator('[data-visual-close]').click();
 await verifyOwned();assert.deepEqual(errors,[]);checks={persistedSplice:true,sharedPhysicalOdcTwoMaps:true,geographicToIndoorAndBack:true,missingGeographicMidpointNoShortcut:true,realCoreColors:true,savedBends:true,noNonadjacentShortcut:true};
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.24.0-lab.1',phase,language:'fa',fixtureScope:'new temporary owned company only',checks,cleaned,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Map trace installed acceptance failed at '+(failure.stage||'cleanup'));
assert.equal(cleaned,true);console.log('PASS geographic and indoor shared point navigation, no shortcut over missing coordinates, profile colors and owned cleanup');
