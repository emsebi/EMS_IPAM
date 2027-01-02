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
assert.equal(source,'0a01e076027e051ca710aa2789c879811bf34b6d');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
const page=await context.newPage(),errors=[],state={company:null,points:[],cables:[],routes:[],maps:[],panels:[],groups:new Set(),cuts:new Set(),splices:new Set(),adapters:[],cassettes:[],splitters:[],attachments:new Set()};let stage='login',failure,cleaned=false,cookie=false;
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
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.equal(data.handoffs.length,0);assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  const split=await api('GET',optical(p)+'/splitters');assert.deepEqual(split.splitters.map(s=>s.id).sort(),state.splitters.filter(s=>s.pointId===p.id).map(s=>s.id).sort());assert.ok(split.attachments.every(a=>state.attachments.has(a.id)),'Unowned splitter attachment');
  const cuts=(await api('GET',optical(p)+'/midspan')).cuts;assert.ok(cuts.every(c=>state.cuts.has(c.id)),'Unowned cut');
  const splices=(await api('GET',optical(p)+'/midspan-splices')).splices;assert.ok(splices.every(c=>state.splices.has(c.id)),'Unowned intermediate splice');
  const cassettes=(await api('GET',optical(p)+'/cassettes')).cassettes;
  assert.deepEqual(cassettes.map(x=>x.id).sort(),state.cassettes.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
 }
}
async function cleanup(){
 if(!state.company){cleaned=true;return;}await verifyOwned();
 for(const p of state.points){
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.equal(data.handoffs.length,0);assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  const split=await api('GET',optical(p)+'/splitters');for(const a of split.attachments){assert.ok(state.attachments.has(a.id));await api('DELETE',optical(p)+'/splitter-attachments/'+a.id);}
  for(const x of (await api('GET',optical(p)+'/splitters')).splitters){assert.ok(state.splitters.some(s=>s.id===x.id));await api('DELETE',optical(p)+'/splitters/'+x.id+'?revision='+x.revision);}
  for(const l of (await api('GET',optical(p)+'/midspan-splices')).splices){assert.ok(state.splices.has(l.id));await api('DELETE',optical(p)+'/midspan-splices/'+l.id);}
  for(const c of (await api('GET',optical(p)+'/midspan')).cuts){assert.ok(state.cuts.has(c.id));await api('DELETE',optical(p)+'/midspan/'+c.id);}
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.38.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);

 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت اسپلیتر '+token,code='SPL-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE','endpoint','مبدأ'],['ODC','odc','کافوی آزمایشی'],['DEST','endpoint','مقصد'],['SPUR','building','ساختمان انشعاب']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; no physical geometry',notes:token},201)).item);
 const [origin,pass,destination,spur]=state.points;
 const addCable=async(code,name,profile,points)=>{
  const c=(await api('POST',prefix+'/cables'+query,{code,name,fiberType:'SM',routeColor:'#3157d5',notes:token,...profile},201)).item;state.cables.push(c);
  const r=(await api('POST',prefix+'/routes'+query,{code:'R-'+code,name:'مسیر '+name,notes:'Geometry unknown',steps:points.map(p=>({pointId:p.id})),cableIds:[c.id],allowRepeatedPoints:false},201)).item;state.routes.push(r);return c;
 };
 const feeder=await addCable('FEED','کابل ورودی ۷۲ کور',{tubes:Array(6).fill(12)},[origin,pass]);
 const drop=await addCable('DROP-4','دراپ چهار کور مستقیم',{construction:'direct',total:4,coreColors:['blue','orange','green','brown']},[pass,spur]);
 const peer=await addCable('BRANCH','کابل خروجی دوم',{tubes:[12]},[pass,destination]);
 let map=(await api('POST',prefix+'/maps'+query,{code:'SPL-MAP',name:'اسپلیتر ـ نمونه مستقل',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:i===3?.45:.1+i*.35,y:i===3?.76:.4}))})).item;state.maps[0]=map;
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]'),d=page.locator('[data-visual-point]'),sd=page.locator('[data-splitter-dialog]'),endPath=optical(pass);
 const open=async()=>{await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+pass.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(d.locator('[data-open-splitters]')).toBeEnabled();await d.locator('[data-open-splitters]').click();};
 const close=async()=>{await sd.locator('[data-splitter-close]').click();await d.locator('[data-visual-close]').click();};
 stage='Persian-physical-splitter-registration';await open();await sd.getByText('افزودن اسپلیتر فیزیکی').click();await sd.locator('[data-splitter-code]').fill('SPL-01');await sd.locator('[data-splitter-name]').fill('اسپلیتر ۱ به ۴');await sd.locator('[data-splitter-ratio]').selectOption('4');
 const [createdResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(endPath+'/splitters')&&r.request().method()==='POST'),sd.locator('[data-splitter-create]').click()]);assert.equal(createdResponse.status(),201);const splitter=await createdResponse.json();state.splitters.push({...splitter,pointId:pass.id});await expect(sd.locator('[data-splitter-port]')).toHaveCount(5);
 const cables=[feeder,drop,peer],cores=[61,2,4],colors=['blue','orange','brown'];
 const checkWires=async(state)=>{
  const lines=sd.locator('[data-splitter-wire="'+state+'"]');
  await expect(lines).toHaveCount(3);
  assert.deepEqual(await lines.evaluateAll(items=>items.map(x=>[Number(x.dataset.splitterWirePort),Number(x.dataset.splitterWireCore),x.dataset.splitterWireColor,getComputedStyle(x).borderInlineStartStyle])),cores.map((n,i)=>[i,n,colors[i],state==='draft'?'dashed':'solid']));
  for(let i=0;i<3;i++)await expect(sd.locator('[data-splitter-tip="'+i+'"]')).toContainText(cables[i].code);
  await expect(sd.locator('[data-splitter-tip="1"]')).toContainText('بدون تیوب');
  for(const p of [3,4])await expect(sd.locator('[data-splitter-column="'+p+'"] [data-splitter-wire]')).toHaveCount(0);
 };
 const diagram=sd.locator('.fp-splitter-device');
 stage='three-explicit-port-attachments-one-save';
 for(let i=0;i<3;i++){await sd.locator('[data-splitter-port="'+i+'"]').click();await sd.locator('[data-splitter-cable]').selectOption(cables[i].id+(i?':start':':end'));await sd.locator('[data-splitter-core="'+cores[i]+'"]').click();}
 await expect(sd.locator('[data-splitter-count]')).toContainText('3');await expect(sd.locator('[data-splitter-port][data-socket-state=draft]')).toHaveCount(3);
 stage='colored-draft-wires-focus-no-write';await checkWires('draft');await sd.locator('[data-splitter-tip="0"]').click();await expect(sd.locator('[data-splitter-wire-focused=true]')).toHaveAttribute('data-splitter-wire-port','0');await expect(sd.locator('[data-splitter-row-focused=true]')).toContainText('FEED');await expect(sd.locator('[data-splitter-core="3"]')).toBeDisabled();assert.equal((await api('GET',endPath+'/splitters')).attachments.length,0);
 await diagram.screenshot({path:path.join(out,'fiber-installed-splitter-wires-draft-fa.png'),mask:masks()});
 stage='one-atomic-save-and-saved-wire-readback';
 const [savedResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(endPath+'/splitter-attachments')&&r.request().method()==='POST'),sd.locator('[data-splitter-save]').click()]);assert.equal(savedResponse.status(),201);const result=await savedResponse.json();assert.equal(result.atomic,true);assert.equal(result.count,3);for(const id of result.ids)state.attachments.add(id);
 await expect(sd.locator('[data-splitter-port][data-socket-state=connected]')).toHaveCount(3);await close();await page.reload();await open();await expect(sd.locator('[data-splitter-port][data-socket-state=connected]')).toHaveCount(3);await expect(sd.locator('[data-splitter-port][data-socket-state=free]')).toHaveCount(2);await checkWires('saved');
 await sd.locator('[data-splitter-port="2"]').click();await expect(sd.locator('[data-splitter-wire-focused=true]')).toHaveAttribute('data-splitter-wire-port','2');await expect(sd.locator('[data-splitter-row-focused=true]')).toContainText('BRANCH');
 await diagram.screenshot({path:path.join(out,'fiber-installed-splitter-wires-focus-fa.png'),mask:masks()});
 await sd.locator('[data-splitter-port="2"]').click();await expect(sd.locator('[data-splitter-wire-focused=true]')).toHaveCount(0);
 await diagram.screenshot({path:path.join(out,'fiber-installed-splitter-wires-diagram-fa.png'),mask:masks()});
 await sd.screenshot({path:path.join(out,'fiber-installed-splitter-wires-saved-fa.png'),mask:masks()});
 stage='forward-branches-reverse-input-and-gap';
 const trace=(point,cable,side,core)=>api('GET',optical(point)+'/trace?'+new URLSearchParams({cableId:cable.id,endSide:side,core}));
 const forward=(await trace(origin,feeder,'start',61)).directions.filter(d=>d.branch);
 assert.deepEqual(forward.map(d=>d.branch[0].port),[1,2,3,4]);assert.deepEqual(forward.map(d=>d.reason),['unconnected','unconnected','splitter-open','splitter-open']);
 assert.deepEqual(forward[0].hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),[['FEED',61],['DROP-4',2]]);
 assert.deepEqual(forward[1].hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),[['FEED',61],['BRANCH',4]]);
 const reverse=(await trace(spur,drop,'end',2)).directions.filter(d=>d.branch);assert.equal(reverse.length,1);assert.deepEqual(reverse[0].hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),[['DROP-4',2],['FEED',61]]);
 await sd.locator('[data-splitter-trace="0"]').click();await expect(d.locator('[data-visual-hop=splitter]')).toHaveCount(4);await expect(d.locator('[data-visual-trace-reason=splitter-open]')).toHaveCount(2);await expect(d.locator('[data-distance-locator]')).toHaveCount(0);await d.locator('[data-visual-trace]').screenshot({path:path.join(out,'fiber-installed-splitter-wires-trace-fa.png'),mask:masks()});
 await d.locator('[data-open-splitters]').click();
 stage='open-one-output-preserve-other-records';page.once('dialog',x=>x.accept());await sd.locator('[data-splitter-detach="2"]').click();await expect(sd.locator('[data-splitter-port][data-socket-state=connected]')).toHaveCount(2);await expect(sd.locator('[data-splitter-wire=saved]')).toHaveCount(2);await expect(sd.locator('[data-splitter-wire-port="2"]')).toHaveCount(0);
 const after=(await trace(origin,feeder,'start',61)).directions.filter(d=>d.branch);assert.equal(after.find(d=>d.branch[0].port===2).reason,'splitter-open');assert.deepEqual(after[0].hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),[['FEED',61],['DROP-4',2]]);
 assert.equal((await api('GET',endPath+'/splitters')).attachments.length,2);await close();assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.38.0-lab.1',phase,language:'fa',fixtureScope:'new owned synthetic company only',threeAttachmentsAtomicSaveAndReopen:!failure,threeRealProfileColoredWires:!failure,draftDashedSavedSolid:!failure,portAndTableFocusReadOnly:!failure,openPortsHaveNoWire:!failure,splitterForwardBranchesAndOpenPorts:!failure,reverseOnlyToInput:!failure,detachPreservesOtherBranches:!failure,otdrNotPresentedAsUnique:!failure,cleaned,userAcceptance:'pending',...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Splitter acceptance failed at '+(failure.stage||'cleanup'));assert.equal(cleaned,true);
