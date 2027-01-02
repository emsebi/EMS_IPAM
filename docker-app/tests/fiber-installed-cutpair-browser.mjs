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
assert.equal(source,'e33fe31f1c7ced276b33be4089d6191b21197b93');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.34.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);

 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت برش میانی '+token,code='CUT-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE','endpoint','مبدأ'],['PASS','manhole','منهول عبوری'],['DEST','odf','پنل مقصد'],['SPUR','building','ساختمان انشعاب']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; no physical geometry',notes:token},201)).item);
 const [origin,pass,destination,spur]=state.points;
 const c=(await api('POST',prefix+'/cables'+query,{code:'C72',name:'کابل آزمایشی ۷۲ کور',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:Array(6).fill(12)},201)).item;state.cables.push(c);
 const route=(await api('POST',prefix+'/routes'+query,{code:'R-C72',name:'ترتیب نقاط آزمایشی',notes:'Geometry unknown',steps:[origin,pass,destination].map(p=>({pointId:p.id})),cableIds:[c.id],allowRepeatedPoints:false},201)).item;state.routes.push(route);
 const drop=(await api('POST',prefix+'/cables'+query,{code:'PEER-4',name:'کابل عبوری چهار کور مستقیم',fiberType:'SM',routeColor:'#1257d5',notes:token,construction:'direct',total:4,coreColors:['blue','orange','green','brown']},201)).item;state.cables.push(drop);
 const dropRoute=(await api('POST',prefix+'/routes'+query,{code:'R-DROP',name:'انشعاب مستقل',notes:'Geometry unknown',steps:[origin,pass,spur].map(p=>({pointId:p.id})),cableIds:[drop.id],allowRepeatedPoints:false},201)).item;state.routes.push(dropRoute);
 const panel=await api('POST',optical(destination)+'/panels',{code:'PP-2',name:'پنل مستقل مقصد',adapters:2,duplex:false},201);state.panels.push({...panel,pointId:destination.id});
 let map=(await api('POST',prefix+'/maps'+query,{code:'CUT-72',name:'برش میانی کابل ـ نمونه مستقل',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:i===3?.45:.1+i*.35,y:i===3?.76:.4}))})).item;state.maps[0]=map;
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]'),d=page.locator('[data-visual-point]');
 const open=async(point,mode='splice')=>{await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption(mode);};
 const close=()=>d.locator('[data-visual-close]').click(),core=n=>d.locator('[data-visual-role="a"][data-visual-core="'+n+'"]');
 const trace=async(point,n,cable=point===spur?drop:c)=>{await open(point);const sel=d.locator('[data-visual-cable-select=a]');const value=cable.id+':'+(point===origin?'start':'end');await sel.selectOption(value);await core(n).click();await d.locator('[data-visual-run-trace]').click();};
 stage='explicit-end-termination';await open(destination,'termination');
 await d.locator('[data-connection-text=a]').fill('C72/end/1');await d.locator('[data-connection-text=b]').fill('PP-2/rear/1');await d.locator('[data-connection-text-add]').click();
 await d.locator('[data-connection-text=a]').fill('C72/end/3');await d.locator('[data-connection-text=b]').fill('PP-2/rear/2');await d.locator('[data-connection-text-add]').click();
 const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(destination)+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(saved.status(),201);const batch=await saved.json();state.groups.add(batch.id);assert.equal(batch.count,2);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);
 await close();const links=(await api('GET',optical(destination))).links;
 stage='Persian-open-core-range';await open(pass);await expect(d.locator('[data-midspan-editor]')).toBeVisible();await expect(d.locator('[data-midspan-cable] option')).toHaveCount(2);const cutPicker=d.locator('[data-midspan-cable]');const cutOption=async cable=>{const value=await cutPicker.locator('option').filter({hasText:cable.code}).getAttribute('value');await cutPicker.selectOption(value);};await cutOption(c);await d.locator('[data-midspan-last]').fill('2');
 page.once('dialog',x=>x.accept());const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(pass)+'/midspan')&&r.request().method()==='POST'),d.locator('[data-midspan-add]').click()]);assert.equal(response.status(),201);const record=await response.json();for(const id of record.ids)state.cuts.add(id);assert.equal(record.count,2);assert.equal(record.atomic,true);
 await expect(d.locator('[data-midspan-row]')).toHaveCount(2);
 await cutOption(drop);await d.locator('[data-midspan-first]').fill('1');await d.locator('[data-midspan-last]').fill('2');
 page.once('dialog',x=>x.accept());const [peerResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(pass)+'/midspan')&&r.request().method()==='POST'),d.locator('[data-midspan-add]').click()]);assert.equal(peerResponse.status(),201);const peerRecord=await peerResponse.json();for(const id of peerRecord.ids)state.cuts.add(id);assert.equal(peerRecord.count,2);assert.equal(peerRecord.atomic,true);
 await expect(d.locator('[data-midspan-row]')).toHaveCount(4);await close();await page.reload();await open(pass);await expect(d.locator('[data-midspan-row]')).toHaveCount(4);
 
 const current=(await api('GET',optical(pass)+'/midspan')).cuts;assert.deepEqual(current.filter(x=>x.cableId===c.id).map(x=>x.core),[1,2]);assert.equal(current.length,4);
 stage='occupied-range-no-partial-write';const candidate=(await api('GET',optical(pass)+'/midspan')).candidates.find(x=>x.cableId===c.id),req={...Object.fromEntries(['cableId','routeId','routeRevision','stepId'].map(k=>[k,candidate[k]])),first:2,last:3};
 await api('POST',optical(pass)+'/midspan',req,409);assert.deepEqual((await api('GET',optical(pass)+'/midspan')).cuts,current);await close();
 stage='trace-both-directions';await trace(origin,1);await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toContainText('برش میانی');await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(1);await expect(d.locator('[data-visual-hop=cable]')).toContainText('SOURCE → PASS');await close();
 await trace(destination,1);await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toBeVisible();await expect(d.locator('[data-visual-hop=cable]')).toContainText('DEST → PASS');await close();
 await trace(origin,3);await expect(d.locator('[data-visual-hop=cable]')).toContainText('SOURCE → PASS → DEST');await expect(d.locator('[data-visual-hop=panel]')).toContainText('PP-2');await close();
 stage='cutpair-clicks-save';await open(pass);
 await d.locator('[data-midsplice-cut]').selectOption(current.find(x=>x.cableId===c.id&&x.core===1).id);await expect(d.locator('[data-midsplice-end] option')).toHaveCount(2);await d.locator('[data-midsplice-end]').selectOption('cut:'+dropRoute.steps[1].id+':'+drop.id+':after');await d.locator('[data-midsplice-side]').selectOption('before');
 const mcore=(role,n)=>d.locator('[data-midsplice-bank='+role+'][data-midsplice-core="'+n+'"]');
 await expect(d.locator('[data-midsplice-direct=b]')).toBeVisible();await expect(d.locator('[data-midsplice-tube][data-midsplice-bank=a]')).toHaveCount(6);
 await expect(mcore('a',3)).toBeDisabled();await expect(mcore('b',3)).toBeDisabled();await mcore('a',1).click();await mcore('b',2).click();
 await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);await mcore('a',2).click();await mcore('b',1).click();
 await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(2);await expect(d.locator('[data-midsplice-draft]')).toHaveCount(2);
 await d.locator('[data-midsplice-undo]').click();await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);
 await mcore('a',2).click();await mcore('b',1).click();await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(2);
 stage='two-independent-wire-anchors-and-focus';
 const wireGeometryProof=async kind=>{
  // spliceActions rebuilds the SVG on requestAnimationFrame; after resetting
  // focus, its temporary empty state is not a geometry failure.
  await expect(d.locator('[data-midsplice-wire='+kind+']')).toHaveCount(2);
  const proof=await d.locator('[data-midsplice-board]').evaluate((board,kind)=>{
   const svg=board.querySelector('.fp-midsplice-wires'),sr=svg.getBoundingClientRect();
   const a=[...board.querySelectorAll('[data-midsplice-core][data-midsplice-bank=a]')],b=[...board.querySelectorAll('[data-midsplice-core][data-midsplice-bank=b]')];
   const lo=Math.max(...a.map(e=>e.getBoundingClientRect().right))-sr.left,hi=Math.min(...b.map(e=>e.getBoundingClientRect().left))-sr.left;
   const wires=[...svg.querySelectorAll('[data-midsplice-wire='+kind+']')];
   const paths=wires.map(w=>{const len=w.getTotalLength(),start=w.getPointAtLength(0),end=w.getPointAtLength(len);return {startY:start.y,endY:end.y,d:w.getAttribute('d'),inGutter:Array.from({length:51},(_,i)=>w.getPointAtLength(len*i/50)).every(p=>p.x>=lo-1&&p.x<=hi+1)}});
   return {gutter:hi-lo,paths};
  },kind);
  assert.ok(proof.gutter>=20,'gutter width');assert.equal(proof.paths.length,2,'two visible paths');
  assert.ok(proof.paths.every(p=>p.inGutter),'wire leaves gutter');assert.notEqual(proof.paths[0].d,proof.paths[1].d,'duplicate wire geometry');
  assert.ok(Math.abs(proof.paths[0].startY-proof.paths[1].startY)>=20,'independent starts');
  assert.ok(Math.abs(proof.paths[0].endY-proof.paths[1].endY)>=20,'independent ends');
 };
 const focused=()=>d.locator('[data-midsplice-wire-focused=true]');
 const focusProof=async()=>{await expect(focused()).toHaveCount(1);await expect(d.locator('[data-midsplice-wire-focused=false]')).toHaveAttribute('opacity','.15');await expect(d.locator('[data-midsplice-core][data-midsplice-focused=true]')).toHaveCount(2);};
 stage='draft-wire-gutter';await wireGeometryProof('draft');
 stage='draft-wire-focus';await d.locator('[data-midsplice-draft-inspect]').first().click();await focusProof();
 await expect(d.locator('[data-midsplice-draft]')).toHaveCount(2);
 await d.locator('[data-midsplice-show-all]').click();await expect(focused()).toHaveCount(0);
 await mcore('a',2).click();await focusProof();
 await d.locator('[data-midsplice-show-all]').click();await expect(focused()).toHaveCount(0);
 assert.equal((await api('GET',optical(pass)+'/midspan-splices')).splices.length,0);
 await d.locator('[data-midsplice-editor]').screenshot({path:path.join(out,'fiber-installed-cutpair-drafts-fa.png')});
 const [spliceResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(pass)+'/midspan-splices')&&r.request().method()==='POST'),d.locator('[data-midsplice-save]').click()]);
 assert.equal(spliceResponse.status(),201);const result=await spliceResponse.json();assert.equal(result.count,2);assert.equal(result.atomic,true);for(const id of result.ids)state.splices.add(id);
 await expect(d.locator('[data-midsplice-row]')).toHaveCount(2);await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(2);await expect(d.locator('[data-midspan-restore]').first()).toBeDisabled();await close();await page.reload();await open(pass);await expect(d.locator('[data-midsplice-row]')).toHaveCount(2);await d.locator('[data-midsplice-cut]').selectOption(current.find(x=>x.cableId===c.id&&x.core===1).id);await d.locator('[data-midsplice-end]').selectOption('cut:'+dropRoute.steps[1].id+':'+drop.id+':after');
 stage='saved-wire-gutter';await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(2);await wireGeometryProof('saved');
 stage='saved-wire-focus';await d.locator('[data-midsplice-inspect]').first().click();await focusProof();
 await d.locator('[data-midsplice-editor]').screenshot({path:path.join(out,'fiber-installed-cutpair-focus-fa.png')});
 await d.locator('[data-midsplice-show-all]').click();await expect(focused()).toHaveCount(0);
 stage='saved-wire-show-all-gutter';await wireGeometryProof('saved');await d.locator('[data-midsplice-editor]').screenshot({path:path.join(out,'fiber-installed-cutpair-saved-fa.png')});
 const persisted=(await api('GET',optical(pass)+'/midspan-splices')).splices;
 assert.deepEqual(persisted.map(l=>[l.a.core,l.a.cutSide,l.b.core,l.b.cutSide]).sort((a,b)=>a[0]-b[0]),[[1,'before',2,'after'],[2,'before',1,'after']]);
 stage='midsplice-bidirectional-trace';
 await close();await trace(origin,2);await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-hop=cable]').last()).toContainText('PASS → SPUR');await d.locator('[data-visual-trace]').screenshot({path:path.join(out,'fiber-installed-cutpair-trace-fa.png')});await close();
 await trace(spur,2);await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-hop=cable]').last()).toContainText('PASS → SOURCE');await close();
 await trace(destination,1);await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toBeVisible();await close();
 // The opposite cable side is still independent; a second claim on an occupied cut is rejected.
 await trace(origin,2,drop);await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toBeVisible();await close();
 const a1=current.find(x=>x.cableId===c.id&&x.core===1),b1=current.find(x=>x.cableId===drop.id&&x.core===1);
 await api('POST',optical(pass)+'/midspan-splices',{pairs:[{cutId:a1.id,cutSide:'after',end:{cutId:b1.id,cutSide:'after'}}]},409);
 assert.deepEqual((await api('GET',optical(pass)+'/midspan-splices')).splices,persisted);
 await api('DELETE',optical(pass)+'/midspan/'+record.ids[0],null,409);
 stage='unlink-keeps-cut';await open(pass);for(const id of result.ids){page.once('dialog',x=>x.accept());await d.locator('[data-midsplice-remove="'+id+'"]').click();await expect(d.locator('[data-midsplice-row="'+id+'"]')).toHaveCount(0);}
 await expect(d.locator('[data-midspan-row]')).toHaveCount(4);await close();await trace(origin,1);await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toBeVisible();await close();
 stage='restore-explicit-continuity';await open(pass);
 for(const id of [...record.ids,...peerRecord.ids]){page.once('dialog',x=>x.accept());await d.locator('[data-midspan-restore="'+id+'"]').click();await expect(d.locator('[data-midspan-row="'+id+'"]')).toHaveCount(0);}
 await expect(d.locator('[data-midspan-row]')).toHaveCount(0);assert.equal((await api('GET',optical(pass)+'/midspan')).cuts.length,0);await close();
 await trace(origin,1);await expect(d.locator('[data-visual-hop=cable]')).toContainText('SOURCE → PASS → DEST');await expect(d.locator('[data-visual-hop=panel]')).toContainText('PP-2');await close();
 assert.deepEqual((await api('GET',optical(destination))).links,links);assert.deepEqual((await api('GET',prefix+'/routes/'+route.id)).item,route);assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.34.0-lab.1',phase,language:'fa',fixtureScope:'new owned synthetic company only',cutpairClicksUndoAtomicSaveAndReopen:!failure,distinctIndependentAnchorGeometryAndInspection:!failure,sharedCutSideConflictNoPartialWrite:!failure,bidirectionalSelectedSide:!failure,unlinkKeepsCut:!failure,unaffectedCoreAndLinks:!failure,restoreContinuity:!failure,cleaned,userAcceptance:'pending',...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Midspan splice acceptance failed at '+(failure.stage||'cleanup'));assert.equal(cleaned,true);
