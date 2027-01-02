import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';
const base='http://127.0.0.1:18898',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18898'},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);
  for(const s of [runner.stdout,runner.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});
 });
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 await api('POST','/api/auth/login',{username:'test-admin',password:'Test-Password-01'});
 const point=(await api('POST',prefix+'/points?companyId=test-co',{code:'RACK',name:'Patch cord fixture',kind:'rack',status:'planned',location:'Synthetic fixture',notes:''},201)).item,path=prefix+'/optical/'+point.id,panels=[];
 for(const code of ['ODF2','ODF3'])panels.push(await api('POST',path+'/panels',{code,name:code+' نمونه',adapters:3,duplex:true},201));
 await page.goto('/');await page.locator('#languageSelect').waitFor();if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 const open=async(p=page)=>{
  await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=points]').click();await p.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpPlantCompany').selectOption('test-co');
  await p.locator('[data-plant-id="'+point.id+'"]').click();await p.locator('[data-optical-point] > button').click();await p.locator('[data-panel-view-face]').first().waitFor({state:'attached'});
 };
 await open();const root=page.locator('[data-optical-point]'),form=root.locator('[data-patch-cord-form]'),preview=form.locator('[data-cord-preview]'),confirm=form.locator('[data-cord-confirm]'),save=form.locator('[data-cord-save]');
 const field=k=>form.locator('[data-cord-field="'+k+'"]');
 const reveal=async()=>{if(!await form.evaluate(e=>e.open))await form.locator('> summary').click();};
 const fill=async(code='PC-SC',aPort=3,bPort=5)=>{
  await reveal();await field('code').fill(code);await field('name').fill('Rack patch · نمونه');await field('fiberType').selectOption('SM');await field('lengthM').fill('2.5');await field('connectorA').selectOption('SC/UPC');await field('connectorB').selectOption('SC/UPC');
  await field('aPanel').selectOption(panels[0].id);await field('aFace').selectOption('front');await field('aPort').fill(String(aPort));await field('bPanel').selectOption(panels[1].id);await field('bFace').selectOption('rear');await field('bPort').fill(String(bPort));
 };
 const review=async()=>{await form.locator('[data-cord-show]').click();await expect(confirm).toBeEnabled();await confirm.check();await expect(save).toBeEnabled();};
 const submit=async(status=201)=>{const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/patch-cords')&&r.request().method()==='POST'),save.click()]);assert.equal(r.status(),status,await r.text());return r.json();};
 // No routed cable is required to document a panel-to-panel patch cord.
 assert.deepEqual((await api('GET',path)).ends,[]);await fill();await review();await expect(preview).toContainText('Adapter 2 · Port 3 · upper');await expect(preview).toContainText('Adapter 3 · Port 5 · upper');await expect(preview).toContainText('SC/UPC → SC/UPC');
 await field('bFace').selectOption('front');await expect(save).toBeDisabled();await expect(confirm).not.toBeChecked();await expect(preview).toBeEmpty();await field('bFace').selectOption('rear');await review();
 await field('lengthM').evaluate(e=>{e.value='3';});await save.click();await expect(save).toBeDisabled();assert.equal((await api('GET',path)).links.length,0);await field('lengthM').fill('2.5');await review();
 // A failed save keeps the exact draft but requires another explicit review.
 await page.route('**'+path+'/patch-cords',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic retry'})}),{times:1});await submit(503);await expect(save).toBeDisabled();await expect(field('code')).toHaveValue('PC-SC');await expect(field('bPort')).toHaveValue('5');await review();
 await form.scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-cords-preview-en.png',fullPage:true});
 const first=await submit();await expect(root.locator('[data-recorded-cord="'+first.id+'"]')).toContainText('2.5 m');
 const selectSocket=async(panel,port,face,p=page)=>{const d=p.locator('[data-optical-panel="'+panel.id+'"]');if(!await d.evaluate(e=>e.open))await d.locator('> summary').click();await d.locator('[data-panel-view-face]').selectOption(face);await d.locator('[data-panel-port="'+port+'"]').click();return d;};
 const trace=root.locator('[data-optical-trace]');
 for(const [panel,port,face,remote] of [[panels[0],3,'front','ODF3'],[panels[1],5,'rear','ODF2']]){
  const d=await selectSocket(panel,port,face);await expect(trace.locator('[data-trace-kind]')).toHaveCount(3);await expect(trace.locator('[data-trace-kind="patch-cord"]')).toContainText('PC-SC');await expect(trace.locator('[data-trace-kind="panel"]').last()).toContainText(remote);await expect(d.locator('[data-socket-count="connected"]')).toHaveText('Connected: 1');await expect(d.locator('[data-panel-delete]')).toBeDisabled();
 }
 await selectSocket(panels[0],3,'rear');await expect(trace.locator('[data-trace-kind]')).toHaveCount(1);await expect(trace.locator('[data-trace-reason]')).toHaveAttribute('data-trace-reason','unconnected');
 await selectSocket(panels[0],3,'front');await trace.scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-cords-trace-en.png',fullPage:true});
 // A concurrent writer after review is rejected without partial persistence.
 await fill('PC2',4,6);await review();const payload={code:'OTHER',name:'Competing fixture',fiberType:'SM',lengthM:null,connectorA:'SC/UPC',connectorB:'SC/UPC',a:{panelId:panels[0].id,port:4,panelFace:'front',panelRevision:1},b:{panelId:panels[1].id,port:6,panelFace:'rear',panelRevision:1}};
 const concurrent=await api('POST',path+'/patch-cords',payload,201);await submit(409);await expect(save).toBeDisabled();await expect(field('code')).toHaveValue('PC2');assert.equal((await api('GET',path)).links.length,2);await api('DELETE',path+'/connections/'+concurrent.id);
 // Re-enter from a real page reload: the code, connector details and faces persist.
 await page.reload();await open();await expect(root.locator('[data-recorded-cord="'+first.id+'"]')).toContainText('SC/UPC → SC/UPC');await fill('BLOCK',3,5);await form.locator('[data-cord-show]').click();await expect(form.locator('[data-cord-status]')).toContainText('already connected');await expect(save).toBeDisabled();
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await open();await selectSocket(panels[0],3,'front');await expect(trace).toContainText('پچ‌کورد PC-SC');await trace.scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-cords-trace-fa.png',fullPage:true});
 await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await fill('PC2',4,6);await review();await form.scrollIntoViewIfNeeded();assert.ok(await form.evaluate(e=>e.scrollWidth<=e.clientWidth+1));await page.screenshot({path:'../docs/test-results/fiber-cords-mobile.png',fullPage:true});
 // Viewer can see and trace saved cords but has no write form or disconnect.
 const before=await api('GET',path);await api('POST','/api/users',{username:'cord-viewer',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base});await api('POST','/api/auth/login',{username:'cord-viewer',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');await open(vp);await expect(vp.locator('[data-patch-cord-form],[data-optical-disconnect]')).toHaveCount(0);await selectSocket(panels[0],3,'front',vp);await expect(vp.locator('[data-trace-kind="patch-cord"]')).toContainText('PC-SC');await api('POST',path+'/patch-cords',payload,403,viewer.request);assert.deepEqual(await api('GET',path),before);await viewer.close();
 // Cancel, then explicitly disconnect only this immutable ID and reconnect.
 const disconnect=root.locator('[data-optical-disconnect="'+first.id+'"]');page.once('dialog',d=>d.dismiss());await disconnect.click();assert.equal((await api('GET',path)).links.length,1);
 page.once('dialog',d=>d.accept());await disconnect.click();await expect(root.locator('[data-recorded-cord]')).toHaveCount(0);assert.equal((await api('GET',path)).links.length,0);
 await fill();await review();const second=await submit();assert.notEqual(first.id,second.id);await expect(root.locator('[data-recorded-cord="'+second.id+'"]')).toBeVisible();await api('DELETE',path+'/connections/'+first.id,null,404);assert.equal((await api('GET',path)).links[0].id,second.id);
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-cords-browser-result.json',JSON.stringify({status:'passed',checks:['Patch cord creation without routed cables','Exact review shows duplex identity and connector/length details; changed or silent input invalidates confirmation','Failed save retains draft and requires fresh confirmation','Persisted opposite faces, per-face counts and bidirectional cord-only trace','No inferred adapter pass-through','Concurrent conflict rejects without partial records and retains draft','Page reload preserves identity and occupied preview blocks reuse','Persian trace and narrow dark preview render without form overflow','Scoped viewer reads/traces but cannot write; data unchanged','Cancelled/confirmed disconnect and fresh-ID reconnection reject stale deletion'],errors},null,2));
 console.log('PASS Fiber patch cords: reviewed create, persistence, conflicts, socket trace, viewer and disconnect/reconnect');
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
