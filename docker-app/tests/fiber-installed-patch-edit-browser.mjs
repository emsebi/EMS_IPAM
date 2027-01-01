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
assert.equal(source,'9b3e22aa684df94744dbca0487557cdd4b3d9867');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.21.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);

 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت ویرایش پچ‌کورد '+token,code='EDIT-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+created.id,nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 const point=(await api('POST',prefix+'/points'+query,{code:'RACK',name:'رک آزمایشی',kind:'rack',status:'unknown',location:'Synthetic',notes:token},201)).item;state.points.push(point);
 let map=(await api('POST',prefix+'/maps'+query,{code:'EDIT-MAP',name:'رک آزمایشی',notes:'Synthetic only',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:[{pointId:point.id,x:.5,y:.5}]})).item;state.maps[0]=map;
 const endpoint=optical(point);
 for(const code of ['PP-A','PP-B'])await api('POST',endpoint+'/panels',{code,name:'پنل آزمایشی '+code,adapters:10,duplex:true},201);
 const d=page.locator('[data-visual-point]');
 async function open(){await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(created.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.getByRole('button',{name:/اتصال تصویری کور و پورت/}).click();await expect(d.locator('[data-visual-mode]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption('patch-cord');await d.locator('[data-visual-patch-panel=a]').selectOption(state.panels[0].id);await d.locator('[data-visual-patch-panel=b]').selectOption(state.panels[1].id);await d.locator('[data-visual-patch-face=a]').selectOption('front');await d.locator('[data-visual-patch-face=b]').selectOption('rear');}
 const field=k=>d.locator('[data-visual-patch-field="'+k+'"]'),socket=(role,n)=>d.locator('[data-visual-panel-role="'+role+'"][data-visual-port="'+n+'"]');
 const label=(role,n)=>'PP-'+(role==='a'?'A/front/':'B/rear/')+n;
 const details=async(code,mapping='')=>{await field('code').fill(code);await field('name').fill('پچ‌کورد آزمایشی');await field('fiberType').selectOption('SM');await field('connectorA').selectOption('SC/UPC');await field('connectorB').selectOption('SC/UPC');await field('mapping').selectOption(mapping);};
 const save=async(count,replaced=0)=>{const [r]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===endpoint+'/batches'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);const data=await r.json();assert.equal(data.atomic,true);assert.equal(data.count,count);assert.equal(data.replaced.length,replaced);await settle();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);};
 const read=async()=> (await api('GET',endpoint)).links;
 stage='Persian-create-simplex-and-duplex';await open();
 for(const [code,mapping,a,b] of [['SIMPLEX','',1,2],['DUPLEX','crossed',5,5]]){await details(code,mapping);await socket('a',a).click();await socket('b',b).click();await d.locator('[data-connection-text-add]').click();}
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await save(3);
 const original=await read(),simplex=original.find(l=>l.patchCord.code==='SIMPLEX'),lanes=original.filter(l=>l.patchCord.duplex?.code==='DUPLEX');assert.equal(lanes.length,2);
 stage='Persian-edit-existing-cords';await d.locator('[data-connection-edit-saved="'+simplex.id+'"]').click();await expect(field('code')).toHaveValue('SIMPLEX');
 await d.locator('[data-connection-text=b]').fill(label('b',5));await d.locator('[data-connection-text-add]').click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');assert.deepEqual(await read(),original);
 await d.locator('[data-connection-text=b]').fill(label('b',4));await field('lengthM').fill('3.25');await d.locator('[data-connection-text-add]').click();
 await d.locator('[data-connection-edit-saved="'+lanes.find(l=>l.patchCord.duplex.laneA==='B').id+'"]').click();await expect(field('code')).toHaveValue('DUPLEX');await expect(field('mapping')).toHaveValue('crossed');
 await field('mapping').selectOption('straight');await socket('b',9).click();await d.locator('[data-connection-text-add]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await expect(d.locator('[data-visual-count]')).toContainText('3');assert.deepEqual(await read(),original);
 stage='one-lane-conflict-atomic-refusal';
 const spec=(i,port,face)=>({panelId:state.panels[i].id,panelFace:face,panelRevision:1,first:port,last:port});
 await api('POST',endpoint+'/batches',{connections:[{a:spec(0,12,'front'),b:spec(1,10,'rear'),patchCord:{code:'BLOCKER',name:'Synthetic blocker',fiberType:'SM',lengthM:null,connectorA:'SC/UPC',connectorB:'SC/UPC'}}]},201);
 const blocked=await read(),blocker=blocked.find(l=>l.patchCord.code==='BLOCKER');await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');assert.deepEqual(await read(),blocked);
 await api('DELETE',endpoint+'/connections/'+blocker.id);await d.locator('[data-visual-refresh]').click();await expect(d.locator('[data-visual-save]')).toBeEnabled();
 await d.screenshot({path:path.join(out,'fiber-installed-patch-edit-drafts-fa.png')});
 stage='atomic-save-and-reopen';await save(3,3);
 const updated=await read(),newSimplex=updated.find(l=>l.patchCord.code==='SIMPLEX'),newLanes=updated.filter(l=>l.patchCord.duplex?.code==='DUPLEX');
 assert.equal(newSimplex.b.port,4);assert.equal(newSimplex.patchCord.lengthM,3.25);assert.deepEqual(newLanes.map(l=>[l.a.port,l.b.port]).sort((a,b)=>a[0]-b[0]),[[5,9],[6,10]]);assert.ok(original.every(l=>!updated.some(x=>x.id===l.id)));
 await d.locator('[data-visual-close]').click();await page.reload();await open();await expect(d.locator('[data-visual-row=saved]')).toHaveCount(3);await d.locator('[data-visual-inspect="'+newLanes[0].id+'"]').click();
 for(const [role,port,to,code] of [['a',5,9,'DUPLEX'],['b',9,5,'DUPLEX'],['a',6,10,'DUPLEX'],['b',10,6,'DUPLEX'],['a',1,4,'SIMPLEX'],['b',4,1,'SIMPLEX']]){await socket(role,port).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=patch-cord]')).toContainText(code);await expect(d.locator('[data-visual-hop=panel]').last()).toContainText(' / '+to+' · ');}
 await d.screenshot({path:path.join(out,'fiber-installed-patch-edit-reopened-fa.png')});
 await d.locator('[data-visual-close]').click();await verifyOwned();assert.deepEqual(errors,[]);checks={savedSimplexEdit:true,savedDuplexBothLanes:true,conflictPreservedAllOriginalRows:true,atomicThreeLaneSave:true,reopenedSixDirectionalTraces:true};
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.21.0-lab.1',phase,language:'fa',fixtureScope:'new temporary owned company only',checks,cleaned,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Patch edit installed acceptance failed at '+(failure.stage||'cleanup'));
assert.equal(cleaned,true);console.log('PASS saved simplex and complete duplex conflict, atomic edit, reopen, independent trace and owned cleanup');
