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
assert.equal(source,'b7046de179dba69c1450db207175da4cf8fb489e');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
const page=await context.newPage(),errors=[],state={company:null,points:[],cables:[],routes:[],maps:[],panels:[],groups:new Set(),adapters:[],cassettes:[]};let stage='login',failure,cleaned=false,cookie=false;
page.on('pageerror',e=>errors.push(e.name));
const api=async(method,url,body,status=200)=>{const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected owned-fixture API result');return r.json();};
const optical=p=>prefix+'/optical/'+p.id;
const masks=()=>['#companySelect','#spaceSelect','#loggedInUserName','#fpGeoCompany','#fpMapsCompany','#fpMapPointPicker','#fpMapRoutePicker'].map(s=>page.locator(s));
async function verifyOwned(){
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.15.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-isolated-scope';const token=randomUUID();const created=await api('POST','/api/companies',{name:'آزمایش موقت فیبر '+token,code:'VISUAL-'+token,kind:'site'},201);state.company={id:created.id,name:'آزمایش موقت فیبر '+token,code:'VISUAL-'+token};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE','rack','مبدأ آزمایشی'],['PASS','manhole','نقطه عبوری آزمایشی'],['JOINT','closure','مفصل آزمایشی'],['ODC-02','odc','کابینت آخر آزمایشی'],['BUILDING-B','building','ساختمان ب آزمایشی']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'planned',location:'Synthetic acceptance only',notes:token},201)).item);
 const [a,pass,joint,odc,b]=state.points;
 // Register both physical cables and their routes through the normal Persian
 // forms. Capture each POST ID immediately, before any subsequent UI assertion,
 // so cleanup stays limited to this invocation even after a later UI failure.
 stage='Persian-ordinary-cable-route-creation';
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 for(const [code,steps] of [['FEED-A',[a,pass,joint]],['INCOMING',[joint,odc]]]){
  await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption(state.company.id);
  await page.locator('#fpNew').click();await page.locator('#fpField-code').fill(code);await page.locator('#fpField-name').fill(code==='FEED-A'?'کابل ورودی آزمایشی':'کابل خروجی آزمایشی');await page.locator('#fpPreset').selectOption(Array(12).fill(12).join(','));await page.locator('#fpPreviewProfile').click();await page.locator('#fpConfirmProfile').check();
  const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===prefix+'/cables'&&r.request().method()==='POST'),page.locator('.fp-dialog button[type=submit]').click()]);assert.equal(response.status(),201);const c=(await response.json()).item;state.cables.push(c);assert.equal(c.profile.total,144);await page.locator('.fp-dialog').waitFor({state:'detached'});
  await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption(state.company.id);await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('R-'+code);await page.locator('#fpPlantName').fill('مسیر '+code);
  for(const p of steps)await page.locator('[data-add-point="'+p.id+'"]').click();await page.locator('[data-add-cable="'+c.id+'"]').click();
  const [rr]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===prefix+'/routes'&&r.request().method()==='POST'),page.locator('.fp-plant-dialog button[type=submit]').click()]);assert.equal(rr.status(),201);state.routes.push((await rr.json()).item);await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
 }
 const dropCable=(await api('POST',prefix+'/cables'+query,{code:'DROP-4',name:'دراپ آزمایشی',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:[4]},201)).item;state.cables.push(dropCable);
 state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-DROP-4',name:'مسیر دراپ',notes:token,allowRepeatedPoints:false,steps:[odc,b].map(p=>({pointId:p.id})),cableIds:[dropCable.id]},201)).item);
 const panel=await api('POST',optical(odc)+'/panels',{code:'PP-ODC-02',name:'پنل آزمایشی دو زوج',adapters:2,duplex:true},201);state.panels.push({...panel,pointId:odc.id});
 const incoming=(await api('GET',optical(odc))).ends.find(e=>e.cableId===state.cables[1].id),spec=Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,incoming[k]]));
 state.groups.add((await api('POST',optical(odc)+'/links',{a:{...spec,first:1,last:4},b:{panelId:panel.id,panelFace:'rear',first:1,last:4}},201)).id);
 for(let port=1;port<=4;port++){await api('PUT',optical(odc)+'/adapters/'+panel.id,{port,connected:true,revision:0,panelRevision:1});state.adapters.push({panelId:panel.id,port});}
 let map=(await api('POST',prefix+'/maps'+query,{code:'VISUAL-ACCEPTANCE',name:'نمونه مستقل اتصال تصویری',notes:token,background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.05+i*.22,y:.4}))})).item;state.maps[0]=map;
 const open=async(point=joint,mode='splice')=>{await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(page.locator('[data-visual-cable-select=a]')).toBeVisible();await page.locator('[data-visual-mode]').selectOption(mode);};
 stage='Persian-independent-cables';await open();const d=page.locator('[data-visual-point]');
 const core=(role,n)=>d.locator('[data-visual-role="'+role+'"][data-visual-core="'+n+'"]');
 const selectA=async c=>{const e=(await api('GET',optical(joint))).ends.find(e=>e.cableId===c.id);await d.locator('[data-visual-cable-select=a]').selectOption(c.id+':'+e.endSide);};
 await selectA(state.cables[0]);assert.ok((await d.locator('[data-visual-cable-select=b]').inputValue()).startsWith(state.cables[1].id));await expect(d.locator('[data-visual-tube-role=a]')).toHaveCount(12);
 for(const [a,b] of [[1,2],[2,1],[3,3],[4,4]]){await core('a',a).click();await core('b',b).click();}
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(4);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(4);
 const save=async(point,n)=>{const[r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(point)+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);const saved=await r.json();assert.equal(saved.count,n);assert.equal(saved.atomic,true);state.groups.add(saved.id);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);};
 await page.screenshot({path:path.join(out,'fiber-installed-batch-preview-fa.png'),mask:masks()});await save(joint,4);
 stage='Persian-batch-reopen';await d.locator('[data-visual-close]').click();await page.reload();await open();await selectA(state.cables[0]);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);
 for(const c of state.cables.slice(0,2)){await selectA(c);await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);}
 await selectA(state.cables[0]);
 stage='Persian-cassette-placement';await d.locator('[data-cassette-add]').click();await d.locator('[data-cassette-code]').fill('CAS-01');await d.locator('[data-cassette-name]').fill('کاست آزمایشی');await d.locator('[data-cassette-capacity]').fill('4');
 const[cr]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(joint)+'/cassettes')&&r.request().method()==='POST'),d.locator('[data-cassette-commit]').click()]);assert.equal(cr.status(),201);state.cassettes.push({...await cr.json(),pointId:joint.id});await expect(d.locator('[data-cassette-slot]')).toHaveCount(4);
 for(let n=1;n<=4;n++){await core('a',n).click();await d.locator('[data-cassette-slot="'+n+'"]').click();await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();await expect(d.locator('[data-cassette-slot="'+n+'"]')).toHaveAttribute('data-occupied','true');}
 await d.locator('[data-visual-close]').click();await page.reload();await open();await selectA(state.cables[0]);await expect(d.locator('[data-cassette-slot][data-occupied=true]')).toHaveCount(4);
 await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 1');
 stage='Persian-batch-panel';await d.locator('[data-visual-close]').click();await open(odc,'termination');const drop=(await api('GET',optical(odc))).ends.find(e=>e.cableId===state.cables[2].id);await d.locator('[data-visual-cable-select=a]').selectOption(drop.cableId+':'+drop.endSide);await d.locator('[data-visual-face]').selectOption('front');
 for(let n=1;n<=4;n++){await core('a',n).click();await d.locator('[data-visual-port="'+n+'"]').click();}await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(4);await save(odc,4);
 await d.locator('[data-visual-close]').click();await page.reload();await open(odc,'termination');await d.locator('[data-visual-cable-select=a]').selectOption(drop.cableId+':'+drop.endSide);await d.locator('[data-visual-face]').selectOption('front');await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);
 for(let n=1;n<=4;n++){await core('a',n).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(3);await expect(d.locator('[data-visual-hop=adapter]')).toHaveCount(1);}
 await d.locator('[data-visual-cables]').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'fiber-installed-batch-panel-fa.png'),mask:masks()});
 stage='owned-gap-cassette-preserved';await d.locator('[data-visual-close]').click();await open();await selectA(state.cables[0]);await core('a',1).click();page.once('dialog',x=>x.accept());await d.locator('[data-visual-disconnect]').click();await expect(d.locator('[data-cassette-slot][data-occupied=true]')).toHaveCount(3);await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(1);
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);for(const r of state.routes)assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);
 await core('a',1).click();await core('b',2).click();await save(joint,1);await core('a',1).click();await d.locator('[data-cassette-slot="1"]').click();await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();await expect(d.locator('[data-cassette-slot][data-occupied=true]')).toHaveCount(4);
 await d.locator('[data-visual-cassettes]').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'fiber-installed-batch-cassette-fa.png'),mask:masks()});
 stage='Persian-single-cable-and-pass-through';await d.locator('[data-visual-close]').click();await open(a);await expect(d.locator('[data-visual-missing-cable]')).toContainText('کابل دوم');await expect(d.locator('[data-visual-save]')).toBeDisabled();await d.locator('[data-visual-close]').click();await open(pass);await expect(d.locator('[data-visual-cables]')).toContainText('عبور مسیر');assert.equal((await api('GET',optical(pass))).links.length,0);await expect(d.locator('[data-visual-save]')).toBeDisabled();await d.locator('[data-visual-close]').click();assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};}
finally{
 try{stage='owned-fixture-cleanup';if(phase==='rehearsal'&&!failure)await verifyOwned();else await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.15.0-lab.1',phase,target:phase==='installed'?'existing VM panel :8888':phase==='fixture'?'disposable hosted fixture':'restored isolated VM clone',language:'fa',fixtureScope:'new temporary company; only this invocation IDs',fixtureCleanup:cleaned,fixtureRetainedForRollback:phase==='rehearsal'&&!failure,ordinaryPersianCableRouteCreation:!failure,singleCableAndPassThrough:!failure,independentCables:!failure,atomicBatch:!failure,cassettePersistence:!failure,visualSaveFourCores:!failure,visualSpliceFourCores:!failure,spliceGapPreservesMapCable:!failure,reopenAndTrace:!failure,gapPreservesMapCable:!failure,userAcceptance:'pending',errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Visual installed acceptance failed at '+(failure.stage||'cleanup'));
console.log('PASS actual runtime: independent A/B, atomic batches, cassette persistence, bidirectional trace and gap; only owned fixture');
