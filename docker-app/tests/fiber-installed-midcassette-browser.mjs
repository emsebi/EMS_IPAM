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
assert.equal(source,'eb1c068419ed4be85cf981a8b43b4a5570e2101b');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
const page=await context.newPage(),errors=[],state={company:null,points:[],cables:[],routes:[],maps:[],panels:[],groups:new Set(),cuts:new Set(),splices:new Set(),adapters:[],cassettes:[]};let stage='login',failure,cleaned=false,cookie=false;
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.36.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);

 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت کاست '+token,code='CAS-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE','endpoint','مبدأ'],['ODC','odc','کافوی آزمایشی'],['DEST','endpoint','مقصد'],['SPUR','building','ساختمان انشعاب']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; no physical geometry',notes:token},201)).item);
 const [origin,pass,destination,spur]=state.points;
 const addCable=async(code,name,profile,points)=>{
  const c=(await api('POST',prefix+'/cables'+query,{code,name,fiberType:'SM',routeColor:'#3157d5',notes:token,...profile},201)).item;state.cables.push(c);
  const r=(await api('POST',prefix+'/routes'+query,{code:'R-'+code,name:'مسیر '+name,notes:'Geometry unknown',steps:points.map(p=>({pointId:p.id})),cableIds:[c.id],allowRepeatedPoints:false},201)).item;state.routes.push(r);return c;
 };
 const c=await addCable('C72','کابل ۷۲ کور',{tubes:Array(6).fill(12)},[origin,pass,destination]);
 const peer=await addCable('C12','کابل عبوری دوم',{tubes:[12]},[origin,pass,destination]);
 const drop=await addCable('DROP-4','دراپ چهار کور مستقیم',{construction:'direct',total:4,coreColors:['blue','orange','green','brown']},[pass,spur]);
 const feeder=await addCable('FEED','کابل ورودی مستقل',{tubes:[4]},[origin,pass]);
 let map=(await api('POST',prefix+'/maps'+query,{code:'CAS-MAP',name:'کاست فیوژن ـ نمونه مستقل',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:i===3?.45:.1+i*.35,y:i===3?.76:.4}))})).item;state.maps[0]=map;
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]'),d=page.locator('[data-visual-point]');
 const open=async(point,mode='splice')=>{await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption(mode);};
 const close=()=>d.locator('[data-visual-close]').click(),core=(role,n)=>d.locator('[data-visual-role="'+role+'"][data-visual-core="'+n+'"]'),mcore=(role,n)=>d.locator('[data-midsplice-bank='+role+'][data-midsplice-core="'+n+'"]');
 const endPath=optical(pass),cutsPath=endPath+'/midspan',midPath=endPath+'/midspan-splices',casPath=endPath+'/cassettes';
 const candidates=(await api('GET',cutsPath)).candidates;
 const cut=async(cable,first,last)=>{const a=candidates.find(x=>x.cableId===cable.id),body={...Object.fromEntries(['cableId','routeId','routeRevision','stepId'].map(k=>[k,a[k]])),first,last};const r=await api('POST',cutsPath,body,201);for(const id of r.ids)state.cuts.add(id);return r.ids;};
 const cutA=await cut(c,1,2),cutB=await cut(peer,1,1);
 const local=(await api('GET',endPath)).ends,range=(c,n)=>({...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,local.find(e=>e.cableId===c.id)[k]])),first:n,last:n});
 const oldBatch=await api('POST',endPath+'/links',{a:range(feeder,3),b:range(drop,3)},201);state.groups.add(oldBatch.id);
 const ordinary=(await api('GET',endPath)).links.find(l=>l.groupId===oldBatch.id);
 stage='Persian-two-independent-midspan-fusions';await open(pass);
 const selectCut=async(id,side,target)=>{await d.locator('[data-midsplice-cut]').selectOption(id);await d.locator('[data-midsplice-side]').selectOption(side);await d.locator('[data-midsplice-end]').selectOption(target);};
 const saveSplice=async()=>{const [res]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(midPath)&&r.request().method()==='POST'),d.locator('[data-midsplice-save]').click()]);assert.equal(res.status(),201);const result=await res.json();assert.equal(result.atomic,true);assert.equal(result.count,1);state.splices.add(result.ids[0]);return result.ids[0];};
 await selectCut(cutA[0],'before',drop.id+':start');await mcore('a',1).click();await mcore('b',2).click();await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);const endId=await saveSplice();await expect(d.locator('[data-midsplice-row="'+endId+'"]')).toBeVisible();
 const bCandidate=candidates.find(x=>x.cableId===peer.id);
 await selectCut(cutA[1],'before','cut:'+bCandidate.stepId+':'+peer.id+':after');await mcore('a',2).click();await mcore('b',1).click();await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);const pairId=await saveSplice();await expect(d.locator('[data-midsplice-row]')).toHaveCount(2);
 stage='shared-cassette-Persian-create-and-assign';
 await d.locator('[data-cassette-add]').click();await d.locator('[data-cassette-code]').fill('CAS-01');await d.locator('[data-cassette-name]').fill('کاست فیوژن ODC');await d.locator('[data-cassette-capacity]').fill('4');
 const [casResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(casPath)&&r.request().method()==='POST'),d.locator('[data-cassette-commit]').click()]);assert.equal(casResponse.status(),201);const cas=await casResponse.json();state.cassettes.push({...cas,pointId:pass.id});await expect(d.locator('[data-cassette-slot]')).toHaveCount(4);await close();
 const place=(id,pos,revision,ordinary=false,status=200)=>api('PUT',endPath+'/'+(ordinary?'cassette-positions':'midspan-cassette-positions')+'/'+id,{cassetteId:pos===null?null:cas.id,position:pos,revision,cassetteRevision:pos===null?null:1},status);
 await place(ordinary.id,1,0,true);await place(endId,1,0,false,409);
 await open(pass);
 const inspect=async id=>{await d.locator('[data-midsplice-inspect="'+id+'"]').click();await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(1);};
 const slot=n=>d.locator('[data-cassette-slot="'+n+'"]');
 const savePosition=async()=>{await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();};
 await inspect(endId);await expect(d.locator('[data-cassette-selection]')).toContainText('DROP-4');await slot(2).click();await savePosition();await expect(slot(2)).toHaveAttribute('data-cassette-splice-kind','midspan-splice');
 await inspect(pairId);await slot(3).click();await savePosition();await expect(slot(3)).toHaveAttribute('data-cassette-splice-kind','midspan-cut-pair');
 await close();await page.reload();await open(pass);await expect(slot(1)).toHaveAttribute('data-cassette-splice-kind','splice');await expect(slot(2)).toHaveAttribute('data-occupied','true');await expect(slot(3)).toHaveAttribute('data-occupied','true');await expect(slot(4)).toHaveAttribute('data-occupied','false');
 await expect(d.locator('[data-midsplice-row="'+endId+'"]')).toContainText('CAS-01 / 2');await expect(d.locator('[data-midsplice-row="'+pairId+'"]')).toContainText('CAS-01 / 3');
 await slot(3).click();await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(1);await expect(slot(3)).toHaveAttribute('data-selected','true');
 await d.locator('[data-visual-cassettes]').screenshot({path:path.join(out,'fiber-installed-midcassette-saved-fa.png')});
 await d.locator('[data-midsplice-editor]').screenshot({path:path.join(out,'fiber-installed-midcassette-drawing-fa.png')});
 await close();
 stage='shared-slot-conflict-and-trace';
 await place(ordinary.id,2,1,true,409);await place(pairId,1,1,false,409);
 const slots=await api('GET',casPath);assert.equal(slots.positions.find(p=>p.linkId===ordinary.id).position,1);assert.equal(slots.midspanPositions.find(p=>p.linkId===pairId).position,3);
 const trace=(point,cable,side,n)=>api('GET',optical(point)+'/trace?'+new URLSearchParams({cableId:cable.id,endSide:side,core:n}));
 const checkTrace=async(point,cable,side,n,want,position)=>{const r=await trace(point,cable,side,n),d=r.directions.find(d=>d.hops.some(h=>h.kind==='splice'&&h.midspan));assert.ok(d);assert.deepEqual(d.hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core]),want);assert.equal(d.hops.find(h=>h.kind==='splice').cassette?.position,position);};
 await checkTrace(origin,c,'start',1,[['C72',1],['DROP-4',2]],2);
 await checkTrace(spur,drop,'end',2,[['DROP-4',2],['C72',1]],2);
 await checkTrace(origin,c,'start',2,[['C72',2],['C12',1]],3);
 await checkTrace(destination,peer,'end',1,[['C12',1],['C72',2]],3);
 await open(pass);await d.locator('[data-midsplice-trace="'+pairId+'"]').click();await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 3');await d.locator('[data-visual-trace]').screenshot({path:path.join(out,'fiber-installed-midcassette-trace-fa.png')});
 stage='move-release-and-unlink-preserve-optical-graph';await slot(2).click();await slot(4).click();await savePosition();await expect(slot(4)).toHaveAttribute('data-occupied','true');await expect(slot(2)).toHaveAttribute('data-occupied','false');
 await slot(4).click();await d.locator('[data-cassette-release]').click();await savePosition();await expect(slot(4)).toHaveAttribute('data-occupied','false');await expect(d.locator('[data-midsplice-row="'+endId+'"]')).toBeVisible();
 await checkTrace(origin,c,'start',1,[['C72',1],['DROP-4',2]],undefined);
 page.once('dialog',x=>x.accept());await d.locator('[data-midsplice-remove="'+pairId+'"]').click();await expect(d.locator('[data-midsplice-row="'+pairId+'"]')).toHaveCount(0);await expect(slot(3)).toHaveAttribute('data-occupied','false');await expect(d.locator('[data-midspan-row]')).toHaveCount(3);await close();
 assert.equal((await trace(origin,c,'start',2)).directions[0].reason,'midspan-cut');assert.deepEqual((await api('GET',endPath)).links,[ordinary]);assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.36.0-lab.1',phase,language:'fa',fixtureScope:'new owned synthetic company only',independentCutToEndAndCutPair:!failure,sharedCassettePlacement:!failure,reloadedAndSelectedSavedSlots:!failure,ordinaryMidspanConflictBothWays:!failure,bidirectionalTraceWithPhysicalSlot:!failure,moveReleaseAndUnlinkPreserveCut:!failure,cleaned,userAcceptance:'pending',...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Midspan cassette acceptance failed at '+(failure.stage||'cleanup'));assert.equal(cleaned,true);
