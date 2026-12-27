import {cassetteBrowser} from './helpers/fiber-cassette-browser.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
const base='http://127.0.0.1:18906',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18906'},stdio:['ignore','pipe','pipe']});
let output='',browser,page;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);
  for(const s of [runner.stdout,runner.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});
 });
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),errors=[];page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 // The only database is the disposable embedded fixture. No VM/user map or equipment is contacted.
 await page.goto('/');await page.locator('#loginUsername').fill('test-admin');await page.locator('#loginPassword').fill('Test-Password-01');await page.locator('#loginForm [type=submit]').click();await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 const points=[];
 for(const [code,kind,name] of [['SOURCE','rack','پنل مبدأ'],['JOINT','closure','مفصل'],['MH','manhole','منهول عبوری'],['ODC-01','odc','کابینت اول'],['ODC-02','odc','کابینت آخر'],['BUILDING-B','building','ساختمان ب']])points.push((await api('POST',prefix+'/points?companyId=test-co',{code,name,kind,status:'planned',location:'Synthetic fixture only',notes:''},201)).item);
 const [source,joint,mh,odc1,odc2,dest]=points,cables=[],routes=[];
 for(const [code,steps] of [['FEED-A',[source,joint]],['FEED-B',[joint,mh,odc1]],['INCOMING',[odc1,odc2]],['DROP-4',[odc2,dest]]]){
  const c=(await api('POST',prefix+'/cables?companyId=test-co',{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'Synthetic fixture only',tubes:[4]},201)).item;cables.push(c);
  routes.push((await api('POST',prefix+'/routes?companyId=test-co',{code:'R-'+code,name:code,notes:'Fixture',allowRepeatedPoints:false,steps:steps.map(p=>({pointId:p.id})),cableIds:[c.id]},201)).item);
 }
 const path=p=>prefix+'/optical/'+p.id,spec=(e,first=1,last=4)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',first],['last',last]]);
 for(const [p,a,b] of [[odc1,cables[1],cables[2]]]){const {ends}=await api('GET',path(p));await api('POST',path(p)+'/links',{a:spec(ends.find(e=>e.cableId===a.id)),b:spec(ends.find(e=>e.cableId===b.id))},201);}
 assert.equal((await api('GET',path(mh))).links.length,0);assert.equal((await api('GET',path(mh))).ends.length,0);
 const panels=[];
 for(const [p,c,code] of [[source,cables[0],'PP-SOURCE'],[odc2,cables[2],'PP-ODC-02'],[dest,cables[3],'PP-B']]){
  const panel=await api('POST',path(p)+'/panels',{code,name:code,adapters:2,duplex:true},201);panels.push(panel);
  const {ends}=await api('GET',path(p));await api('POST',path(p)+'/links',{a:spec(ends.find(e=>e.cableId===c.id)),b:{panelId:panel.id,panelFace:'rear',first:1,last:4}},201);
 }
 // Each panel position's internal rear/front edge is explicit, never inferred from duplex grouping.
 for(let port=1;port<=4;port++)await api('PUT',path(odc2)+'/adapters/'+panels[1].id,{port,connected:true,revision:0,panelRevision:1});
 let map=(await api('POST',prefix+'/maps?companyId=test-co',{code:'VISUAL-ODC',name:'نقشه آزمایشی اتصال ODC',notes:'Disposable fixture',background:dataUrl(fixturePng(800,500))},201)).item;
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:points.map((p,i)=>({pointId:p.id,x:.1+i*.15,y:i%2?.6:.3}))})).item;
 const beforeMap=structuredClone(map),beforeRoutes=await api('GET',prefix+'/routes?companyId=test-co'),beforeCables=await api('GET',prefix+'/cables?companyId=test-co');
 const open=async(p=page,point=odc2)=>{
  await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=maps]').click();await p.locator('#fpMapsCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpMapsCompany').selectOption('test-co');
  await p.locator('[data-map-id="'+map.id+'"]').click();await p.locator('[data-map-point="'+point.id+'"]').click();await p.locator('[data-open-visual-connections]').click();
  const d=p.locator('[data-visual-point="'+point.id+'"]');await expect(d.locator('[data-visual-core]')).toHaveCount(8);return d;
 };
 // The joint splices are created with actual map UI actions, not fixture API links.
 let jointDialog=await open(page,joint);
 const spliceCore=(role,c,n,p=page)=>p.locator('[data-visual-role="'+role+'"][data-visual-cable="'+c.id+'"][data-visual-core="'+n+'"]');
 const spliceReview=async(n,reverse=false)=>{
  await spliceCore('a',cables[reverse?1:0],n).click();await spliceCore('b',cables[reverse?0:1],n).click();
  await jointDialog.locator('[data-visual-review]').click();await expect(jointDialog.locator('[data-visual-confirm]')).toBeEnabled();await expect(jointDialog.locator('[data-visual-save]')).toBeDisabled();
  await expect(jointDialog.locator('[data-visual-preview]')).toContainText('FEED-A');await expect(jointDialog.locator('[data-visual-preview]')).toContainText('FEED-B');
 };
 const spliceSave=async(n,reverse=false)=>{
  await spliceReview(n,reverse);await jointDialog.locator('[data-visual-confirm]').check();
  const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path(joint)+'/links')&&r.request().method()==='POST'),jointDialog.locator('[data-visual-save]').click()]);assert.equal(r.status(),201,await r.text());
  await expect(spliceCore('a',cables[0],n)).toHaveAttribute('data-connected','true');await expect(spliceCore('b',cables[1],n)).toHaveAttribute('data-connected','true');
 };
 await jointDialog.locator('[data-visual-mode]').selectOption('splice');await expect(jointDialog.locator('[data-visual-face]')).toBeDisabled();
 assert.equal((await api('GET',path(joint))).links.length,0);
 await spliceReview(1);await jointDialog.locator('[data-visual-confirm]').check();
 // Changing connection type cannot submit an earlier approved splice.
 await jointDialog.locator('[data-visual-mode]').selectOption('termination');await expect(jointDialog.locator('[data-visual-save]')).toBeDisabled();await expect(jointDialog.locator('[data-visual-confirm]')).not.toBeChecked();
 await jointDialog.locator('[data-visual-mode]').selectOption('splice');
 await spliceCore('a',cables[0],1).click();await spliceCore('b',cables[0],2).click();await jointDialog.locator('[data-visual-review]').click();
 await expect(jointDialog.locator('[data-visual-status]')).toContainText('کابل دیگری');await expect(jointDialog.locator('[data-visual-save]')).toBeDisabled();assert.equal((await api('GET',path(joint))).links.length,0);
 // A failed write is not painted as a saved line and needs fresh approval.
 await spliceReview(1);await page.screenshot({path:'../docs/test-results/fiber-visual-splice-preview-fa.png'});
 await jointDialog.locator('[data-visual-confirm]').check();
 const failSave=route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic save failure'})});
 await page.route('**'+path(joint)+'/links',failSave);await jointDialog.locator('[data-visual-save]').click();
 await expect(jointDialog.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');await expect(jointDialog.locator('[data-visual-save]')).toBeDisabled();await expect(jointDialog.locator('[data-visual-confirm]')).not.toBeChecked();
 await page.unroute('**'+path(joint)+'/links',failSave);assert.equal((await api('GET',path(joint))).links.length,0);
 for(let n=1;n<=4;n++)await spliceSave(n,n===3);
 await expect(jointDialog.locator('[data-visual-wire="saved"]')).toHaveCount(4);assert.ok((await api('GET',path(joint))).links.every(l=>l.kind==='splice'));
 await jointDialog.locator('[data-visual-close]').click();await page.reload();jointDialog=await open(page,joint);await jointDialog.locator('[data-visual-mode]').selectOption('splice');
 await expect(jointDialog.locator('[data-visual-wire="saved"]')).toHaveCount(4);
 // Inspect either side; the trace origin follows that exact selected cable core.
 for(const c of [cables[0],cables[1]]){await spliceCore('a',c,1).click();await jointDialog.locator('[data-visual-run-trace]').click();await expect(jointDialog.locator('[data-visual-hop="cable"]')).toHaveCount(3);await expect(jointDialog.locator('[data-visual-trace]')).toContainText('PP-SOURCE');await expect(jointDialog.locator('[data-visual-trace]')).toContainText('PP-ODC-02');}
 await page.screenshot({path:'../docs/test-results/fiber-visual-splice-saved-fa.png'});
 await spliceCore('b',cables[1],1).click();await jointDialog.locator('[data-visual-review]').click();await expect(jointDialog.locator('[data-visual-status]')).toContainText('اشغال');await expect(jointDialog.locator('[data-visual-save]')).toBeDisabled();
 page.once('dialog',dialog=>dialog.dismiss());await jointDialog.locator('[data-visual-disconnect]').click();assert.equal((await api('GET',path(joint))).links.length,4);
 page.once('dialog',dialog=>dialog.accept());await jointDialog.locator('[data-visual-disconnect]').click();await expect(jointDialog.locator('[data-visual-wire="saved"]')).toHaveCount(3);
 await spliceCore('a',cables[0],1).click();await jointDialog.locator('[data-visual-run-trace]').click();await expect(jointDialog.locator('[data-visual-hop="cable"]')).toHaveCount(1);await expect(jointDialog.locator('[data-visual-trace-reason="unconnected"]')).toHaveCount(1);
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,beforeMap);assert.deepEqual(await api('GET',prefix+'/routes?companyId=test-co'),beforeRoutes);assert.deepEqual(await api('GET',prefix+'/cables?companyId=test-co'),beforeCables);
 await spliceSave(1);const cassetteId=await cassetteBrowser({page,api,base:path(joint),cables,open:()=>open(page,joint)});await jointDialog.locator('[data-visual-close]').click();
 let d=await open();await expect(d.locator('header')).toContainText('ODC-02');await expect(d.locator('[data-visual-cables]')).toContainText('INCOMING');await expect(d.locator('[data-visual-cables]')).toContainText('DROP-4');
 const core=(n,p=page,c=cables[3])=>p.locator('[data-visual-core="'+n+'"][data-visual-cable="'+c.id+'"]'),port=(n,p=page)=>p.locator('[data-visual-panel="'+panels[1].id+'"] [data-visual-port="'+n+'"]');
 const review=async n=>{await core(n).click();await port(n).click();await d.locator('[data-visual-review]').click();await expect(d.locator('[data-visual-confirm]')).toBeEnabled();await expect(d.locator('[data-visual-save]')).toBeDisabled();};
 // Rear is already occupied. Front is a different physical socket, not an automatic connection.
 await expect(port(1)).toHaveAttribute('data-connected','true');await d.locator('[data-visual-face]').selectOption('front');await expect(port(1)).toHaveAttribute('data-connected','false');
 const beforeLinks=(await api('GET',path(odc2))).links;
 await review(1);await expect(d.locator('[data-visual-wire="preview"]')).toHaveCount(1);await page.screenshot({path:'../docs/test-results/fiber-visual-preview-fa.png'});
 assert.deepEqual((await api('GET',path(odc2))).links,beforeLinks);
 // New selection discards a reviewed/confirmed request before any write.
 await d.locator('[data-visual-confirm]').check();await core(2).click();await expect(d.locator('[data-visual-confirm]')).not.toBeChecked();await expect(d.locator('[data-visual-save]')).toBeDisabled();
 for(let n=1;n<=4;n++){
  await review(n);await d.locator('[data-visual-confirm]').check();const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path(odc2)+'/links')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201,await r.text());
  await expect(core(n)).toHaveAttribute('data-connected','true');await expect(port(n)).toHaveAttribute('data-connected','true');await expect(d.locator('[data-visual-save]')).toBeDisabled();
 }
 await expect(d.locator('[data-visual-wire="saved"]')).toHaveCount(4);assert.equal((await api('GET',path(odc2))).links.length,beforeLinks.length+4);
 const assertTrace=async(n,p=page)=>{
  const dialog=p.locator('[data-visual-point]');await core(n,p).click();await dialog.locator('[data-visual-run-trace]').click();await expect(dialog.locator('[data-visual-trace-reason]')).toHaveCount(2);
  await expect(dialog.locator('[data-visual-hop="cable"]')).toHaveCount(4);await expect(dialog.locator('[data-visual-hop="adapter"]')).toHaveCount(1);
  await expect(dialog.locator('[data-visual-hop="cable"]').filter({hasText:'DROP-4'})).toContainText('/ '+n);await expect(dialog.locator('[data-visual-hop="cable"]').filter({hasText:'FEED-A'})).toContainText('/ '+n);
  await expect(dialog.locator('[data-visual-trace]')).toContainText('PP-B');await expect(dialog.locator('[data-visual-trace]')).toContainText('PP-SOURCE');
 };
 await assertTrace(1);await page.screenshot({path:'../docs/test-results/fiber-visual-trace-fa.png'});
 // Reopen and a full page reload read the saved records, not an in-memory line.
 await d.locator('[data-visual-close]').click();await page.locator('[data-open-visual-connections]').click();await expect(page.locator('[data-visual-core]')).toHaveCount(8);await page.reload();d=await open();await d.locator('[data-visual-face]').selectOption('front');await expect(d.locator('[data-visual-wire="saved"]')).toHaveCount(4);
 for(let n=1;n<=4;n++)await assertTrace(n);
 // Reverse origin follows the same explicitly numbered path in the API used by this UI.
 const sourceEnd=(await api('GET',path(source))).ends[0];const reverse=await api('GET',path(source)+'/trace?'+new URLSearchParams({cableId:sourceEnd.cableId,endSide:sourceEnd.endSide,core:1}));assert.ok(reverse.directions.flatMap(x=>x.hops).some(h=>h.kind==='cable'&&h.code==='DROP-4'&&h.core===1));
 // Occupied previews must never post; it is still possible to inspect and explicitly disconnect.
 let writes=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith(path(odc2)+'/links'))writes++;});await core(1).click();await port(1).click();await d.locator('[data-visual-review]').click();await expect(d.locator('[data-visual-status]')).toContainText('اشغال');await expect(d.locator('[data-visual-save]')).toBeDisabled();assert.equal(writes,0);
 page.once('dialog',dialog=>dialog.accept());const [deleted]=await Promise.all([page.waitForResponse(r=>r.url().includes('/connections/')&&r.request().method()==='DELETE'),d.locator('[data-visual-disconnect]').click()]);assert.equal(deleted.status(),200,await deleted.text());await expect(core(1)).toHaveAttribute('data-connected','false');await expect(d.locator('[data-visual-wire="saved"]')).toHaveCount(3);
 await core(1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-trace-reason="unconnected"]')).toHaveCount(1);await expect(d.locator('[data-visual-hop="cable"]')).toHaveCount(1);await expect(d.locator('[data-visual-hop="cable"]')).toContainText('DROP-4');await assertTrace(2);
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,beforeMap);assert.deepEqual(await api('GET',prefix+'/routes?companyId=test-co'),beforeRoutes);assert.deepEqual(await api('GET',prefix+'/cables?companyId=test-co'),beforeCables);
 await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await expect(d).toBeVisible();assert.ok(await d.evaluate(e=>e.scrollWidth<=e.clientWidth+1));await page.screenshot({path:'../docs/test-results/fiber-visual-dark-mobile-fa.png'});
 await d.locator('[data-visual-close]').click();await expect(page.locator('[data-map-point="'+odc2.id+'"]')).toBeVisible();
 // Server scopes and viewer permissions apply to the visual editor as well as forged requests.
 const other=await api('POST','/api/companies',{name:'Private visual scope'},201),foreign=(await api('POST',prefix+'/points?companyId='+other.id,{code:'PRIVATE',name:'Hidden',kind:'odc',status:'planned',location:'',notes:''},201)).item;
 await api('POST','/api/users',{username:'visual-reader',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);const viewer=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});await api('POST','/api/auth/login',{username:'visual-reader',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');const vd=await open(vp);await vd.locator('[data-visual-face]').selectOption('front');await core(1,vp).click();await port(1,vp).click();await expect(vd.locator('[data-visual-review]')).toBeDisabled();await expect(vd.locator('[data-visual-save]')).toBeDisabled();await expect(vd.locator('[data-visual-disconnect]')).toBeDisabled();await assertTrace(2,vp);
 const end=(await api('GET',path(odc2))).ends.find(e=>e.cableId===cables[3].id);await api('POST',path(odc2)+'/links',{a:spec(end,1,1),b:{panelId:panels[1].id,first:1,last:1,panelFace:'front'}},403,viewer.request);await api('GET',path(foreign),null,404,viewer.request);
 await vd.locator('[data-visual-close]').click();const vj=await open(vp,joint);await vj.locator('[data-visual-mode]').selectOption('splice');
 await spliceCore('a',cables[0],2,vp).click();await expect(vj.locator('[data-visual-review]')).toBeDisabled();await expect(vj.locator('[data-visual-disconnect]')).toBeDisabled();await vj.locator('[data-visual-run-trace]').click();await expect(vj.locator('[data-visual-hop="cable"]')).toHaveCount(4);
 const jointEnds=(await api('GET',path(joint))).ends;await api('POST',path(joint)+'/links',{a:spec(jointEnds[0],1,1),b:spec(jointEnds[1],1,1)},403,viewer.request);
 await expect(vj.locator('[data-cassette-add]')).toBeDisabled();await expect(vj.locator('[data-cassette-edit="'+cassetteId+'"]')).toBeDisabled();await expect(vj.locator('[data-cassette-slot][data-occupied="true"]')).toHaveCount(4);await api('GET',path(foreign)+'/cassettes',null,404,viewer.request);await api('POST',path(joint)+'/cassettes',{code:'FORGED',name:'No',capacity:4},403,viewer.request);
 await viewer.close();
 // The same saved splices remain inspectable in English and a narrow dark view.
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);jointDialog=await open(page,joint);await jointDialog.locator('[data-visual-mode]').selectOption('splice');
 await expect(jointDialog.locator('[data-visual-instructions]')).toContainText('two different cable ends');await expect(jointDialog.locator('[data-visual-wire="saved"]')).toHaveCount(4);
 await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));assert.ok(await jointDialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1));await page.screenshot({path:'../docs/test-results/fiber-visual-splice-dark-en.png'});
 assert.deepEqual(errors,[]);await writeFile('../docs/test-results/fiber-visual-browser-result.json',JSON.stringify({status:'passed',checks:['Visual cassette creation, numbered splice placement, review invalidation, failed/stale save, reload, rename, release/move, occupied deletion refusal and viewer scope','Map joint core-to-core selection, preview, explicit save of four splices and reversed endpoint order','Splice mode change invalidates approval; same-cable endpoints refused','Failed splice write refreshes without a saved line and requires new review','Saved splices survive reload, trace from either cable, cancel/delete/reconnect preserve geometry and other cores','Splice viewer read/trace but no UI or forged API writes; English and dark narrow rendering','Persian map marker opens actual scoped core and panel editor','Preview/confirmation alone do not write; changed selection invalidates approval','Explicitly save cores 1 to 4 onto matching ports, grouped 1–2 and 3–4 without TX/RX inference','Close/reopen and full reload retain connections','Both cable directions and reverse origin traverse only explicit terminations, splices and adapters','Occupied selection cannot be saved','One disconnect stops trace at the gap and preserves the other three connections, cables, routes and map','Manhole passage has no optical connection','Dark narrow Persian UI remains within dialog','Viewer traces but cannot modify; foreign company point denied'],limits:['Manufacturer cassette layout, equipment interfaces, connector compatibility, polarity, drag wiring and bulk edits remain open','Isolated fixture screenshots are not VM acceptance'],errors},null,2));
 console.log('PASS Fiber visual map splices and connections: reviewed persistence, 1–4 pairs, bidirectional trace, gap preservation, Persian, scope and viewer');
}catch(e){if(page)await page.screenshot({path:'../docs/test-results/fiber-visual-failure.png'}).catch(()=>{});throw e;}
finally{if(browser)await browser.close();runner.kill('SIGTERM');}
