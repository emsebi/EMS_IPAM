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
assert.equal(source,'96b142d1018c6bdb04d9ecaeacfbbefe3b4a983d');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
let base,env;
if(phase==='fixture'){
 assert.equal(app,'fixture');base='http://127.0.0.1:18927';env={EMS_ADMIN_USERNAME:'test-admin',EMS_ADMIN_PASSWORD:'Test-Password-01'};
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
const page=await context.newPage(),errors=[],scopes=[],pending=[],writes=[];
let stage='login',failure,cleaned=false,cookie=false,created=null,checks={};
page.on('pageerror',e=>errors.push(e.name));
const api=async(method,url,body,status=200)=>{
 const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});
 assert.equal(r.status(),status,'Unexpected owned-fixture API result');return r.json();
};
const optical=p=>prefix+'/optical/'+p.id;
const code='H-'+String(Math.floor(100000+Math.random()*900000))+'/P01';
const pcode='ODC-SAME',token=randomUUID();
page.on('response',res=>{
 if(res.request().method()==='POST'&&res.status()===201&&new URL(res.url()).pathname.endsWith('/handoffs')){
   pending.push(res.json().then(data=>{assert.equal(new URL(res.url()).pathname,optical(scopes[0].boundary)+'/handoffs');assert.equal(data.code,code);assert.match(data.id,/^[a-f0-9-]{36}$/);created=data;}));
 }
});
async function verifyOwned(){
 await Promise.all(pending);
 for(const x of scopes){
  const detail=await api('GET','/api/companies/'+x.id);assert.equal(detail.company.name,x.name);assert.equal(detail.company.code,x.code);
  for(const field of ['contacts','connections','spaces','personnel'])assert.equal(detail[field].length,0,'Unexpected company data');
  for(const [type,items] of [['points',x.points],['cables',x.cables],['routes',x.routes],['maps',x.maps]]){
   const actual=(await api('GET',prefix+'/'+type+'?companyId='+x.id)).items;assert.deepEqual(actual.map(y=>y.id).sort(),items.map(y=>y.id).sort(),'Unowned fixture asset');
  }
  for(const p of x.points){
   const data=await api('GET',optical(p));assert.ok(data.links.every(l=>x.groups.includes(l.groupId)),'Unowned optical connections');
   assert.deepEqual(data.panels.map(y=>y.id).sort(),x.panels.filter(y=>y.pointId===p.id).map(y=>y.id).sort());
   assert.ok(data.handoffs.every(h=>created&&h.id===created.id&&h.code===code),'Unowned boundary');
   const cassettes=(await api('GET',optical(p)+'/cassettes')).cassettes;assert.equal(cassettes.length,0);
  }
 }
}
async function cleanup(){
 await verifyOwned();
 if(created){
  const list=(await api('GET',optical(scopes[0].boundary)+'/handoffs')).items;
  if(list.length){assert.equal(list.length,1);const h=list[0];assert.equal(h.id,created.id);assert.equal(h.code,code);await api('DELETE',optical(scopes[0].boundary)+'/handoffs/'+h.id+'?revision='+h.revision);}
 }
 for(const x of scopes){
  for(const p of x.points){
   const data=await api('GET',optical(p));assert.ok(data.links.every(l=>x.groups.includes(l.groupId)));assert.equal(data.handoffs.length,0);
   for(const l of data.links)await api('DELETE',optical(p)+'/connections/'+l.id);
   for(const panel of data.panels){
    assert.ok(x.panels.some(y=>y.id===panel.id));const records=(await api('GET',optical(p)+'/adapters')).adapters.filter(a=>a.panelId===panel.id);
    for(const a of records){assert.equal(a.port,1);assert.equal(a.revision,1);assert.equal(a.connected,true);await api('PUT',optical(p)+'/adapters/'+a.panelId,{port:a.port,connected:false,revision:a.revision,panelRevision:panel.revision});}
    await api('DELETE',optical(p)+'/panels/'+panel.id+'?revision=1');
   }
  }
  for(const m of x.maps){const current=(await api('GET',prefix+'/maps/'+m.id)).item;assert.equal(current.revision,m.revision);assert.equal(current.code,m.code);await api('DELETE',prefix+'/maps/'+m.id,{revision:m.revision});}
  for(const r of x.routes){const current=(await api('GET',prefix+'/routes/'+r.id)).item;assert.equal(current.revision,r.revision);assert.equal(current.code,r.code);const cleared=(await api('PUT',prefix+'/routes/'+r.id,{code:r.code,name:r.name,notes:r.notes,allowRepeatedPoints:r.allowRepeatedPoints,steps:r.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[],revision:r.revision})).item;await api('DELETE',prefix+'/routes/'+r.id,{revision:cleared.revision});}
  for(const c of x.cables){const current=(await api('GET',prefix+'/cables/'+c.id)).item;assert.equal(current.revision,c.revision);assert.equal(current.code,c.code);await api('DELETE',prefix+'/cables/'+c.id,{revision:c.revision});}
  for(const p of x.points){const current=(await api('GET',prefix+'/points/'+p.id)).item;assert.equal(current.revision,p.revision);assert.equal(current.code,p.code);await api('DELETE',prefix+'/points/'+p.id,{revision:p.revision});}
  await api('DELETE','/api/companies/'+x.id);await api('DELETE','/api/trash/company/'+x.id);
 }
 cleaned=true;
}
try{
 await page.goto('/');await page.locator('#loginUsername').fill(env.EMS_ADMIN_USERNAME);await page.locator('#loginPassword').fill(env.EMS_ADMIN_PASSWORD);await page.locator('#loginForm [type=submit]').click();await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').waitFor();cookie=true;
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.26.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='two-owned-companies';
 for(const key of ['A','B']){
  const name='آزمایش موقت مرز فیبر '+key+' '+token,companyCode='HANDOFF-'+key+'-'+token;
  const co=await api('POST','/api/companies',{name,code:companyCode,kind:'site'},201);
  const x={id:co.id,name,code:companyCode,points:[],cables:[],routes:[],maps:[],panels:[],groups:[]};scopes.push(x);
  const query='?companyId='+x.id;
  for(const c of ['ORIGIN-'+key,pcode])x.points.push((await api('POST',prefix+'/points'+query,{code:c,name:c,kind:'odc',status:'unknown',location:'Synthetic only',notes:token},201)).item);
  [x.origin,x.boundary]=x.points;
  x.cables.push((await api('POST',prefix+'/cables'+query,{code:'CABLE-'+key,name:'کابل آزمایشی '+key,fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:[12]},201)).item);
  x.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-'+key,name:'مسیر آزمایشی '+key,notes:token,allowRepeatedPoints:false,steps:x.points.map(p=>({pointId:p.id})),cableIds:[x.cables[0].id]},201)).item);
  x.panel=await api('POST',optical(x.boundary)+'/panels',{code:'P-'+key,name:'پنل آزمایشی '+key,adapters:4,duplex:false},201);x.panels.push({...x.panel,pointId:x.boundary.id});
  const e=(await api('GET',optical(x.boundary))).ends[0];
  const l=await api('POST',optical(x.boundary)+'/links',{a:{...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]])),first:1,last:1},b:{panelId:x.panel.id,panelFace:'rear',first:1,last:1}},201);x.groups.push(l.id);
  await api('PUT',optical(x.boundary)+'/adapters/'+x.panel.id,{port:1,connected:true,revision:0,panelRevision:1});
  let map=(await api('POST',prefix+'/maps'+query,{code:'MAP-'+key,name:'پلان آزمایشی '+key,notes:token,background:fixture.background},201)).item;x.maps.push(map);
  x.maps[0]=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:x.points.map((p,i)=>({pointId:p.id,x:.2+i*.55,y:.4}))})).item;
 }
 const [a,b]=scopes,nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 async function open(x,p=x.boundary){
  await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+x.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(x.id);
  await page.locator('[data-map-id="'+x.maps[0].id+'"]').click();await page.locator('[data-map-point="'+p.id+'"]').click();
  const panel=page.locator('[data-optical-point="'+p.id+'"]');await page.locator('[data-open-point-workspace]').click();await expect(panel.locator('[data-fiber-handoffs]')).toBeVisible();const dims=await panel.evaluate(el=>({width:el.getBoundingClientRect().width,available:el.closest('.fp-map-optical-workspace').getBoundingClientRect().width,inTools:!!el.closest('.fp-geo-tools')}));assert.ok(dims.width>=600&&dims.width>=dims.available-2&&!dims.inTools,JSON.stringify(dims));return panel;
 }
 stage='persian-register';let panel=await open(a),section=panel.locator('[data-fiber-handoffs]');
 await section.locator('summary').click();await section.locator('[data-handoff-code-input]').fill(code);await section.locator('[data-handoff-local-panel]').selectOption(a.panel.id);
 await section.locator('[data-handoff-company] option[value="'+b.id+'"]').waitFor({state:'attached'});await section.locator('[data-handoff-company]').selectOption(b.id);
 await section.locator('[data-handoff-point] option[value="'+b.boundary.id+'"]').waitFor({state:'attached'});await section.locator('[data-handoff-point]').selectOption(b.boundary.id);
 await section.locator('[data-handoff-peer-panel] option[value="'+b.panel.id+'"]').waitFor({state:'attached'});await section.locator('[data-handoff-peer-panel]').selectOption(b.panel.id);
 await section.locator('[data-handoff-save]').click();await expect(section.locator('[data-handoff-code="'+code+'"]')).toBeVisible();await Promise.all(pending);assert.ok(created);
 await section.screenshot({path:path.join(out,'fiber-installed-wide-optical-registered-fa.png')});
 const trace=x=>api('GET',optical(x.origin)+'/trace?cableId='+x.cables[0].id+'&endSide=start&core=1');
 const neutral=await trace(a);assert.equal(neutral.directions[0].reason,'handoff-boundary');assert.ok(!JSON.stringify(neutral).includes(b.cables[0].id));
 stage='persian-approve';
 await section.locator('[data-handoff-allow-local]').check();await section.locator('[data-handoff-allow-peer]').check();await section.locator('[data-handoff-approve]').click();
 await expect(section.locator('[data-handoff-code="'+code+'"]')).toContainText('ادامه ثبت‌شده و مجاز');
 await page.reload();panel=await open(a,a.origin);await panel.getByRole('button',{name:'ردیابی کور انتخابی'}).click();
 await expect(panel.locator('[data-trace-kind=handoff]')).toContainText('ادامه مجاز');await expect(panel.locator('[data-optical-trace]')).toContainText('CABLE-B');
 await panel.locator('[data-optical-trace]').screenshot({path:path.join(out,'fiber-installed-wide-optical-trace-fa.png')});
 await page.setViewportSize({width:390,height:844});await expect(panel.locator('[data-optical-trace]')).toContainText('CABLE-B');
 const mobile=await panel.locator('[data-optical-trace]').evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,viewport:innerWidth}));
 assert.ok(mobile.width<=mobile.viewport&&mobile.scroll<=mobile.width+2,JSON.stringify(mobile));
 await page.setViewportSize({width:1440,height:1100});
 const rev=await trace(b);assert.deepEqual(rev.directions[0].hops.filter(h=>h.kind==='cable').map(h=>h.cableId),[b.cables[0].id,a.cables[0].id]);
 stage='revoke-grant';const h=(await api('GET',optical(a.boundary)+'/handoffs')).items[0];
 await api('PUT',optical(a.boundary)+'/handoffs/'+h.id,{allowLocal:true,allowPeer:false,revision:h.revision});
 await expect(page.locator('#fpAccessChanged')).toBeVisible();await expect(page.locator('[data-optical-trace]')).toHaveCount(0);await page.locator('#fpAccessReload').click();
 panel=await open(a,a.origin);await panel.getByRole('button',{name:'ردیابی کور انتخابی'}).click();
 await expect(panel.locator('[data-trace-kind=handoff]')).toContainText('ادامه در شرکت دیگر');await expect(panel.locator('[data-optical-trace]')).not.toContainText('CABLE-B');
 await panel.locator('[data-optical-trace]').screenshot({path:path.join(out,'fiber-installed-wide-optical-revoked-fa.png')});
 await verifyOwned();assert.deepEqual(errors,[]);checks={fullWidthPointWorkspace:true,narrowTraceNoHorizontalOverflow:true,twoOwnedCompanies:true,explicitTwoSockets:true,defaultDenied:true,persianSaveReload:true,bidirectionalTrace:true,revokedGrantClosesTrace:true,neutralBoundaryNoPeer:true};
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.26.0-lab.1',phase,language:'fa',fixtureScope:'two new owned companies only',checks,cleaned,retained:false,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Handoff installed acceptance failed at '+(failure.stage||'cleanup'));
assert.equal(cleaned,true);
