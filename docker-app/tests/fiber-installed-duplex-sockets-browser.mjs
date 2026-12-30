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
assert.equal(source,'eca95661a6772cd6908302d8cbbd1ef0ed5e23c5');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','fixture'].includes(phase));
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
 stage='exact-installed-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.18.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-rack-panel03-and-96core-fixture';const token=randomUUID(),name='آزمایش موقت سوکت فیزیکی '+token,code='SOCKET-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE96','endpoint','سر آزاد کابل ۹۶ کور'],['R1','rack','رک R1 ـ نمونه مستقل']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; physical geometry unknown',notes:token},201)).item);
 const [origin,rack]=state.points;
 const cable=(await api('POST',prefix+'/cables'+query,{code:'F96',name:'کابل آزمایشی ۹۶ کور',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:Array(8).fill(12)},201)).item;state.cables.push(cable);
 state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-F96',name:'ترتیب نقاط مصنوعی',notes:'Geometry and lengths unknown',steps:state.points.map(p=>({pointId:p.id})),cableIds:[cable.id],allowRepeatedPoints:false},201)).item);
 const panel03=await api('POST',optical(rack)+'/panels',{code:'P03',name:'پنل 03 ـ مقصد فیزیکی',adapters:3,duplex:true},201);
 const panel02=await api('POST',optical(rack)+'/panels',{code:'P02',name:'پنل 02 ـ کابل ۹۶ کور در پشت',adapters:3,duplex:true},201);
 let map=(await api('POST',prefix+'/maps'+query,{code:'R1-P03',name:'رک R1 ـ پنل 03 ـ سوکت‌های 05 و 06',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.2+i*.55,y:.4}))})).item;state.maps[0]=map;
 const d=page.locator('[data-visual-point]');
 const open=async mode=>{
  await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+rack.id+'"]').click();await page.getByRole('button',{name:/اتصال تصویری کور و پورت|Visual core and port connections/}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption(mode);return d;
 };
 const close=()=>d.locator('[data-visual-close]').click();
 const save=async count=>{const[r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(rack)+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);const data=await r.json();assert.equal(data.count,count);assert.equal(data.atomic,true);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);await settle();};
 const trace=async(point,args)=>(await api('GET',optical(point)+'/trace?'+new URLSearchParams(args))).directions;
 const socketTrace=port=>trace(rack,{panelId:panel03.id,port:String(port),face:'front',direction:'external'});
 const setPanels=async()=>{await d.locator('[data-visual-patch-panel=a]').selectOption(panel03.id);await d.locator('[data-visual-patch-panel=b]').selectOption(panel02.id);await d.locator('[data-visual-patch-face=a]').selectOption('front');await d.locator('[data-visual-patch-face=b]').selectOption('front');};
 const socket=port=>d.locator('[data-visual-panel="'+panel03.id+'"] [data-visual-panel-role=a][data-visual-port="'+port+'"]');
 const physicalPositions=async()=>{
  const card=d.locator('[data-visual-panel="'+panel03.id+'"]');await expect(card.locator('.fp-visual-adapter')).toHaveCount(3);
  await expect(card.locator('.fp-visual-adapter').nth(2).locator('[data-visual-port]')).toHaveText(['5','6']);
  const positions=await card.locator('[data-visual-port]').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return{port:Number(n.dataset.visualPort),x:r.x,y:r.y};}));
  assert.deepEqual(positions.map(p=>p.port),[1,2,3,4,5,6]);const by=n=>positions.find(p=>p.port===n);
  assert.ok(by(1).x<by(3).x&&by(3).x<by(5).x);assert.equal(by(5).x,by(6).x);assert.ok(by(5).y<by(6).y);
  return positions.map(p=>({port:p.port,adapter:Math.ceil(p.port/2),position:p.port%2?'upper':'lower'}));
 };
 stage='Persian-rear-terminations-explicit-96core';await open('termination');
 for(const [core,port] of [[95,5],[96,6]]){await d.locator('[data-connection-text=a]').fill('F96/end/'+core);await d.locator('[data-connection-text=b]').fill('P02/rear/'+port);await d.locator('[data-connection-text-add]').click();}
 await save(2);await close();
 stage='physical-P03-adapter03-crossed-SC-SC';await open('patch-cord');await setPanels();const beforePositions=await physicalPositions();
 for(const [field,value] of [['code','SC-CROSS'],['name','پچ‌کورد SC–SC مصنوعی']])await d.locator('[data-visual-patch-field="'+field+'"]').fill(value);
 for(const [field,value] of [['fiberType','SM'],['connectorA','SC/UPC'],['connectorB','SC/UPC'],['mapping','crossed']])await d.locator('[data-visual-patch-field="'+field+'"]').selectOption(value);
 await socket(5).click();await d.locator('[data-visual-panel="'+panel02.id+'"] [data-visual-panel-role=b][data-visual-port="5"]').click();await d.locator('[data-connection-text-add]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(2);await save(2);await close();await page.reload();await open('patch-cord');await setPanels();
 const links=(await api('GET',optical(rack))).links,patches=links.filter(l=>l.patchCord?.duplex?.code==='SC-CROSS');assert.equal(patches.length,2);
 assert.deepEqual(patches.map(l=>[l.a.port,l.b.port,l.patchCord.duplex.laneA,l.patchCord.duplex.laneB]).sort((a,b)=>a[0]-b[0]),[[5,6,'A','B'],[6,5,'B','A']]);
 assert.ok(patches.every(l=>l.a.panelId===panel03.id&&l.b.panelId===panel02.id&&l.a.panelFace==='front'&&l.b.panelFace==='front'&&l.patchCord.connectorA==='SC/UPC'&&l.patchCord.connectorB==='SC/UPC'));
 assert.equal((await api('GET',optical(rack)+'/adapters')).adapters.length,0);
 // An explicit fixture continuity edge is the only way through a panel.
 const continuity=async port=>{
  const reviewed=(await api('GET',optical(rack))).panels.find(p=>p.id===panel02.id);
  assert.ok(reviewed&&Number.isSafeInteger(reviewed.revision));
  assert.ok(!(await api('GET',optical(rack)+'/adapters')).adapters.some(a=>a.panelId===panel02.id&&a.port===port));
  await api('PUT',optical(rack)+'/adapters/'+panel02.id,{port,connected:true,revision:0,panelRevision:reviewed.revision});
  state.adapters.push({panelId:panel02.id,port});
 };
 await continuity(5);await d.locator('[data-visual-refresh]').click();
 stage='unknown-lane-stops-at-physical-front-socket';
 await socket(5).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(0);await expect(d.locator('[data-visual-hop=adapter]')).toHaveCount(0);await expect(d.locator('[data-visual-hop=panel]').last()).toContainText('P02 / 6');await expect(d.locator('[data-visual-trace-reason=panel]')).toContainText('پیوستگی بعدی پنل ثبت نشده');
 const unknown=(await socketTrace(5))[0];assert.equal(unknown.reason,'panel');assert.ok(!unknown.hops.some(h=>['cable','adapter'].includes(h.kind)));assert.equal(unknown.hops.at(-1).face,'front');
 await d.locator('[data-visual-trace]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-duplex-r1-unknown-fa.png')});
 const connected=(await socketTrace(6))[0];assert.deepEqual(connected.hops.filter(h=>h.kind==='adapter').map(h=>[h.panelId,h.port,h.fromFace,h.toFace]),[[panel02.id,5,'front','rear']]);assert.deepEqual(connected.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core]),[[cable.id,95]]);
 stage='both-recorded-lanes-reach-96core-and-return-to-correct-socket';await continuity(6);await d.locator('[data-visual-refresh]').click();
 for(const [port,peer,core] of [[5,6,96],[6,5,95]]){
  await socket(port).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toContainText('F96 / '+core);await expect(d.locator('[data-visual-hop=adapter]')).toHaveCount(1);await expect(d.locator('[data-visual-hop=patch-cord]')).toContainText('SC/UPC → SC/UPC');
  const forward=(await socketTrace(port))[0];assert.equal(forward.reason,'unconnected');assert.deepEqual([forward.hops[0].adapter,forward.hops[0].position],[3,port===5?'upper':'lower']);assert.deepEqual(forward.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core]),[[cable.id,core]]);assert.deepEqual(forward.hops.filter(h=>h.kind==='adapter').map(h=>[h.panelId,h.port]),[[panel02.id,peer]]);
  const reverse=(await trace(origin,{cableId:cable.id,endSide:'start',core:String(core)})).find(p=>p.hops.some(h=>h.kind==='patch-cord'));assert.ok(reverse);assert.equal(reverse.reason,'panel');const destination=reverse.hops.filter(h=>h.kind==='panel').at(-1);assert.deepEqual([destination.panelId,destination.port,destination.face],[panel03.id,port,'front']);assert.ok(!reverse.hops.some(h=>h.kind==='adapter'&&h.panelId===panel03.id));
 }
 stage='real-language-switch-keeps-physical-05-06';await close();await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);await open('patch-cord');await setPanels();assert.deepEqual(await physicalPositions(),beforePositions);assert.deepEqual((await api('GET',optical(rack))).links,links);
 await socket(5).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toContainText('F96 / 96');await close();await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await page.reload();await open('patch-cord');await setPanels();assert.deepEqual(await physicalPositions(),beforePositions);
 await socket(5).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toContainText('F96 / 96');
 await page.setViewportSize({width:1440,height:1900});await d.locator('.fp-visual-board').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-duplex-r1-panel03-fa.png')});
 await d.locator('[data-visual-trace]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-duplex-r1-96core-trace-fa.png')});await close();
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);for(const r of state.routes)assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);assert.deepEqual(errors,[]);await verifyOwned();
 checks={physicalRackR1Panel03Adapter03Sockets05and06:true,upperLowerStableAfterFaEnFaReload:true,explicitCrossedSCtoSC:true,unknownContinuityStopsAtPanel:true,explicitContinuityOnly:true,eachLaneTo96Core:true,reverseTraceToExactPhysicalSocket:true,noImplicitDestinationRear:true,noMeasuredPolarityClaim:true};
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.18.0-lab.1',phase,target:phase==='installed'?'existing VM panel :8888':'disposable hosted fixture',language:'fa/en/fa',fixtureScope:'new temporary company; only this invocation IDs',fixtureCleanup:cleaned,...checks,scopeLimits:['socket buttons display 5 and 6, not zero-padded 05/06','A/B are selected mapping labels, not optical polarity','panel continuity was explicitly seeded in owned fixture; no inference'],userAcceptance:'pending',errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Physical socket acceptance failed at '+(failure.stage||'cleanup'));
console.log('PASS physical R1/P03/adapter3 sockets5/6 remain fixed through language/reload; SC-SC crossed lanes trace independently to96core only through explicit adapter continuity; owned cleanup');
