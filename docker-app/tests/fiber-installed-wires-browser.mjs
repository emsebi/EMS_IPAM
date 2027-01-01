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
assert.equal(source,'e93c607947470e6afb72e372ae6def056ba5f6ba');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.20.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت دراپ '+token,code='DIRECT-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+created.id,nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 for(const [code,kind,name] of [['ODC','odc','ODC آزمایشی'],['BUILDING','building','ساختمان آزمایشی']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic',notes:token},201)).item);
 stage='Persian-direct-profile-form';
 await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption(created.id);
 await page.locator('#fpNew').click();await page.locator('#fpField-code').fill('DROP-4');await page.locator('#fpField-name').fill('دراپ آزمایشی چهار کور');await page.locator('#fpField-construction').selectOption('direct');await page.locator('#fpField-directTotal').selectOption('4');
 for(const [i,c] of ['green','blue','orange','brown'].entries())await page.locator('[data-direct-color="'+(i+1)+'"]').selectOption(c);
 await page.locator('#fpPreviewProfile').click();await expect(page.locator('[data-preview-direct-core]')).toHaveCount(4);await expect(page.locator('[data-preview-tube]')).toHaveCount(0);await page.locator('#fpConfirmProfile').check();
 const [resp]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===prefix+'/cables'&&new URL(r.url()).searchParams.get('companyId')===created.id),page.locator('.fp-dialog button[type=submit]').click()]);
 assert.equal(resp.status(),201);const cable=(await resp.json()).item;assert.equal(cable.companyId,created.id);state.cables.push(cable);
 await page.locator('.fp-dialog').waitFor({state:'detached'});await expect(page.locator('[data-direct-cores] [data-core]')).toHaveCount(4);await expect(page.locator('#fpTubeOverview')).toHaveCount(0);assert.deepEqual(cable.profile.tubes,[]);assert.deepEqual(cable.profile.coreColors,['green','blue','orange','brown']);
 stage='route-and-two-physical-panels';
 state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-DROP',name:'مسیر دراپ',notes:'No geometry/length assumption',steps:state.points.map(p=>({pointId:p.id})),cableIds:[cable.id],allowRepeatedPoints:false},201)).item);
 let map=(await api('POST',prefix+'/maps'+query,{code:'DIRECT-MAP',name:'دراپ چهار کور',notes:'Synthetic only',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.2+i*.55,y:.4}))})).item;state.maps[0]=map;
 for(const [i,p] of state.points.entries())await api('POST',optical(p)+'/panels',{code:'P'+i,name:'پنل آزمایشی '+i,adapters:i?2:4,duplex:!!i},201);
 const d=page.locator('[data-visual-point]');
 async function open(i){await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+created.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(created.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+state.points[i].id+'"]').click();await page.getByRole('button',{name:/اتصال تصویری کور و پورت/}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption('termination');await d.locator('[data-visual-face]').selectOption('rear');await expect(d.locator('[data-direct-core-bank=a] [data-visual-core]')).toHaveCount(4);await expect(d.locator('[data-visual-tube-role=a]')).toHaveCount(0);}
 async function pair(i,n){await d.locator('[data-direct-core-bank=a] [data-visual-core="'+n+'"]').click();await d.locator('[data-visual-panel="'+state.panels[i].id+'"] [data-visual-port="'+n+'"]').click();}
 async function save(i,count){const [resp]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===optical(state.points[i])+'/batches'),d.locator('[data-visual-save]').click()]);assert.equal(resp.status(),201);const data=await resp.json();assert.equal(data.atomic,true);assert.equal(data.count,count);await settle();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);}
 stage='four-pairs-one-save-each-end';
 for(let i=0;i<2;i++){await open(i);for(let n=1;n<=4;n++)await pair(i,n);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(4);await save(i,4);await d.locator('[data-visual-close]').click();}
 const trace=(i,n)=>api('GET',optical(state.points[i])+'/trace?'+new URLSearchParams({panelId:state.panels[i].id,port:n,face:'rear'}));
 stage='independent-forward-and-reverse-traces';
 for(let i=0;i<2;i++)for(let n=1;n<=4;n++){const {hops}=(await trace(i,n)).directions[0],h=hops.find(h=>h.kind==='cable');assert.equal(h.cableId,cable.id);assert.equal(h.core,n);assert.equal(h.tube,null);assert.equal(h.coreColor,cable.profile.coreColors[n-1]);assert.equal(hops.at(-1).panelId,state.panels[1-i].id);assert.equal(hops.at(-1).port,n);}
 stage='physical-wire-anchors-and-focus';await page.reload();await open(1);await expect(d.locator('[data-visual-row=saved]')).toHaveCount(4);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);
 await expect(d.locator('[data-visual-cables]')).not.toContainText('null');
 const wireEnds=await d.locator('[data-visual-wire=saved]').evaluateAll(lines=>lines.map(line=>{
  const board=line.closest('.fp-visual-board'),r=board.getBoundingClientRect(),p=[...board.querySelectorAll('[data-visual-key]')].find(e=>e.dataset.visualKey===line.dataset.wireB),pr=p.getBoundingClientRect(),[x,y]=line.dataset.wireEnd.split(',').map(Number);
  return {x:x+r.left,y:y+r.top,l:pr.left,r:pr.right,t:pr.top,b:pr.bottom,port:Number(p.dataset.visualPort),path:line.getAttribute('d')};
 }));
 for(const w of wireEnds){if(w.port%2)assert.ok(Math.abs(w.x-w.l)<1&&w.y>w.t&&w.y<w.b);else assert.ok(Math.abs(w.y-w.b)<1&&w.x>w.l&&w.x<w.r);}
 assert.equal(new Set(wireEnds.map(w=>w.path)).size,4);
 await d.screenshot({path:path.join(out,'fiber-installed-wires-fa.png')});
 await d.locator('[data-direct-core-bank=a] [data-visual-core="1"]').click();await expect(d.locator('[data-wire-focused=true]')).toHaveCount(1);await expect(d.locator('.fp-visual-wires')).toHaveAttribute('data-wire-focus','true');await d.screenshot({path:path.join(out,'fiber-installed-wires-focused-fa.png')});
 await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable][data-visual-core-color=green]')).toHaveCount(1);await d.locator('[data-visual-trace]').screenshot({path:path.join(out,'fiber-installed-wires-trace-fa.png')});
 await d.locator('[data-visual-all-wires]').click();await expect(d.locator('.fp-visual-wires')).toHaveAttribute('data-wire-focus','false');await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);
 await d.locator('[data-visual-close]').click();
 await verifyOwned();assert.deepEqual(errors,[]);checks={noLiteralNull:true,separatedDuplexWireAnchors:true,selectedWireHighlight:true,coloredTrace:true,persistedFourPairs:true,reverseTrace:true};
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.20.0-lab.1',phase,language:'fa',fixtureScope:'new temporary owned company only',checks,cleaned,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Wire installed acceptance failed at '+(failure.stage||'cleanup'));
assert.equal(cleaned,true);console.log('PASS independent physical wire anchors, focused line, recorded core trace color and owned cleanup');
