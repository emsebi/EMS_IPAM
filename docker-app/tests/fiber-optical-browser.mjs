import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';
import {checkPanelManagement} from './helpers/fiber-panel-management-browser.mjs';

const base='http://127.0.0.1:18896',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18896'},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);
  for(const stream of [runner.stdout,runner.stderr])stream.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});
 });
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{
  const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();
 };
 await api('POST','/api/auth/login',{username:'test-admin',password:'Test-Password-01'});
 const points=[];for(const code of ['ORIGIN','SPLICE','RACK'])points.push((await api('POST',prefix+'/points?companyId=test-co',{code,name:code+' نمونه',kind:'closure',status:'planned',location:'Synthetic fixture',notes:''},201)).item);
 const cables=[];for(const code of ['A','B'])cables.push((await api('POST',prefix+'/cables?companyId=test-co',{code,name:'Cable '+code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(8).fill(12)},201)).item);
 for(let i=0;i<2;i++)await api('POST',prefix+'/routes?companyId=test-co',{code:'R'+i,name:'Route '+i,notes:'',allowRepeatedPoints:false,steps:points.slice(i,i+2).map(p=>({pointId:p.id})),cableIds:[cables[i].id]},201);
 const point=points[1],path=prefix+'/optical/'+point.id,here=await api('GET',path);
 const spec=(x,first,last)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,x[k]]),['first',first],['last',last]]);
 await page.goto('/');await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 const open=async(id=point.id,p=page)=>{
  await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=points]').click();
  await p.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpPlantCompany').selectOption('test-co');
  await p.locator('[data-plant-id="'+id+'"]').click();await p.locator('[data-optical-point] > button').click();
  await p.locator('[data-optical-point] select[aria-label="Source cable"],[data-optical-point] select[aria-label="کابل مبدأ"]').waitFor();
 };
 await open();const root=page.locator('[data-optical-point]'),save=root.locator('[data-optical-save]'),check=root.locator('[data-optical-confirm]'),preview=root.locator('[data-optical-preview]');
 const selectRanges=async(first='13',last='24',destFirst='1',destLast='12')=>{
  await root.getByRole('combobox',{name:'Source cable',exact:true}).selectOption(String(here.ends.findIndex(e=>e.cableId===cables[0].id)));
  await root.getByRole('combobox',{name:'Destination cable / panel',exact:true}).selectOption('c'+here.ends.findIndex(e=>e.cableId===cables[1].id));
  await root.getByRole('spinbutton',{name:'First core',exact:true}).fill(first);await root.getByRole('spinbutton',{name:'Last core',exact:true}).fill(last);
  await root.getByRole('spinbutton',{name:'First destination core/port',exact:true}).fill(destFirst);await root.getByRole('spinbutton',{name:'Last destination core/port',exact:true}).fill(destLast);
 };
 await selectRanges();await expect(save).toBeDisabled();assert.equal((await api('GET',path)).links.length,0);
 await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(preview.locator('tbody tr')).toHaveCount(12);
 await expect(preview).toContainText('Tube 2 orange');await expect(save).toBeDisabled();await check.check();await expect(save).toBeEnabled();
 // Editing any range removes old rows and confirmation; no request is sent.
 await root.getByRole('spinbutton',{name:'Last core',exact:true}).fill('23');await expect(preview.locator('tr')).toHaveCount(0);await expect(check).not.toBeChecked();await expect(save).toBeDisabled();
 await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(root.locator('[data-optical-review-status]')).toContainText('equal counts');
 await selectRanges('0','11');await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(root.locator('[data-optical-review-status]')).toContainText('valid core/port');await expect(check).toBeDisabled();
 await selectRanges();await root.getByRole('button',{name:'Preview rows',exact:true}).click();await check.check();
 // Even a programmatic value change without an input event cannot submit a stale review.
 await root.getByRole('spinbutton',{name:'First core',exact:true}).evaluate(el=>{el.value='25';});await save.click();await expect(save).toBeDisabled();assert.equal((await api('GET',path)).links.length,0);
 await selectRanges();await root.getByRole('button',{name:'Preview rows',exact:true}).click();await check.check();
 // Failed writes retain the draft but require a new explicit review before retry.
 await page.route('**'+path+'/links',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic save retry'})}));
 await save.click();await expect(root.locator('> [role=status]')).toContainText('Synthetic save retry');await expect(save).toBeDisabled();await expect(check).not.toBeChecked();
 await expect(root.getByRole('spinbutton',{name:'First core',exact:true})).toHaveValue('13');assert.equal((await api('GET',path)).links.length,0);await page.unroute('**'+path+'/links');
 await root.getByRole('button',{name:'Preview rows',exact:true}).click();await check.check();
 await page.screenshot({path:'../docs/test-results/fiber-optical-review-en.png',fullPage:true});
 const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/links')&&r.request().method()==='POST'),save.click()]);assert.equal(saved.status(),201,await saved.text());
 await expect(save).toBeDisabled();assert.equal((await api('GET',path)).links.length,12);
 await page.reload();await open();assert.equal((await api('GET',path)).links.length,12);
 await selectRanges();await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(root.locator('[data-optical-review-status]')).toContainText('already connected');await expect(save).toBeDisabled();
 // Remove one core pair, never the surrounding group; cancellation and errors are read-only.
 const originalLinks=(await api('GET',path)).links,selectedLink=originalLinks.find(l=>l.a.core===13);
 const disconnect=()=>root.locator('[data-optical-disconnect="'+selectedLink.id+'"]');
 page.once('dialog',async d=>{assert.match(d.message(),/only this recorded connection/);assert.match(d.message(),/13/);await d.dismiss();});
 await disconnect().click();assert.deepEqual((await api('GET',path)).links,originalLinks);
 const deleteUrl='**'+path+'/connections/'+selectedLink.id;
 await page.route(deleteUrl,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic disconnect retry'})}));
 page.once('dialog',d=>d.accept());await disconnect().click();await expect(root.locator('> [role=status]')).toContainText('Synthetic disconnect retry');assert.deepEqual((await api('GET',path)).links,originalLinks);await page.unroute(deleteUrl);
 page.once('dialog',d=>d.accept());const [removed]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/connections/'+selectedLink.id)&&r.request().method()==='DELETE'),disconnect().click()]);assert.equal(removed.status(),200);
 await expect(root.locator('[data-optical-link="'+selectedLink.id+'"]')).toHaveCount(0);
 const retained=originalLinks.filter(l=>l.id!==selectedLink.id);assert.deepEqual((await api('GET',path)).links,retained);
 const disconnected=await api('GET',prefix+'/optical/'+points[0].id+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'start',core:'13'}));assert.deepEqual(disconnected.directions[0].hops.map(h=>h.kind),['cable']);assert.equal(disconnected.directions[0].reason,'unconnected');
 await page.reload();await open();await expect(root.locator('[data-optical-link]')).toHaveCount(11);assert.deepEqual((await api('GET',path)).links,retained);
 await page.screenshot({path:'../docs/test-results/fiber-optical-single-disconnect-en.png',fullPage:true});
 // Reconnection is an explicit new reviewed operation, with a different immutable ID.
 await selectRanges('13','13','1','1');await root.getByRole('button',{name:'Preview rows',exact:true}).click();await check.check();
 const [reconnected]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/links')&&r.request().method()==='POST'),save.click()]);assert.equal(reconnected.status(),201);
 await expect(root.locator('[data-optical-link]')).toHaveCount(12);const restored=(await api('GET',path)).links;assert.notEqual(restored.find(l=>l.a.core===13).id,selectedLink.id);
 await api('DELETE',path+'/connections/'+selectedLink.id,null,404);assert.deepEqual((await api('GET',path)).links,restored);
 // Another writer occupies one end after preview. Server rejection must be atomic.
 await selectRanges('25','36','13','24');await root.getByRole('button',{name:'Preview rows',exact:true}).click();await check.check();
 await api('POST',path+'/links',{a:spec(here.ends.find(e=>e.cableId===cables[0].id),30,30),b:spec(here.ends.find(e=>e.cableId===cables[1].id),30,30)},201);
 const [conflict]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/links')&&r.request().method()==='POST'),save.click()]);assert.equal(conflict.status(),409);
 await expect(save).toBeDisabled();await expect(check).not.toBeChecked();await expect(root.getByRole('spinbutton',{name:'First core',exact:true})).toHaveValue('25');assert.equal((await api('GET',path)).links.length,13);
 // A panel review shows the actual duplex positions and saves the reviewed ports.
 const rack=points[2],rackPath=prefix+'/optical/'+rack.id;
 const rackPanel=await api('POST',rackPath+'/panels',{code:'ODF3',name:'Rack panel',adapters:12,duplex:true},201);
 await open(rack.id);await root.getByRole('combobox',{name:'Destination cable / panel',exact:true}).selectOption('p0');
 await root.getByRole('spinbutton',{name:'First core',exact:true}).fill('1');await root.getByRole('spinbutton',{name:'Last core',exact:true}).fill('12');
 await root.getByRole('spinbutton',{name:'First destination core/port',exact:true}).fill('3');await root.getByRole('spinbutton',{name:'Last destination core/port',exact:true}).fill('14');
 await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(preview).toContainText('Adapter 2 · Port 3 · upper');await check.check();
 const [panelSave]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(rackPath+'/links')&&r.request().method()==='POST'),save.click()]);assert.equal(panelSave.status(),201);
  // Wait for the post-save reload to replace the details DOM before opening it.
  await expect(root.locator('[data-optical-link]')).toHaveCount(12);
 const trace=await api('GET',prefix+'/optical/'+points[0].id+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'start',core:'13'}));
 assert.deepEqual(trace.directions[0].hops.map(h=>h.kind),['cable','splice','cable','panel']);assert.equal(trace.directions[0].hops.at(-1).port,3);
 // Read-only panel ports start the reverse trace from an exact duplex position.
 const panelDetails=()=>root.locator('[data-optical-panel="'+rackPanel.id+'"]');
 const panelPort=n=>panelDetails().locator('[data-panel-port="'+n+'"]'),traceOut=root.locator('[data-optical-trace]');
 await panelDetails().locator(':scope > summary').click();await expect(panelPort(3)).toContainText('upper');await expect(panelPort(4)).toContainText('lower');
 let panelSnapshot=await api('GET',rackPath);
 await panelPort(3).click();await expect(traceOut.locator('[data-trace-kind]')).toHaveCount(4);await expect(traceOut).toContainText('Core 13');await expect(traceOut.locator('[data-trace-reason]')).toHaveAttribute('data-trace-reason','unconnected');await expect(panelPort(3)).toHaveAttribute('aria-pressed','true');
 await page.screenshot({path:'../docs/test-results/fiber-optical-panel-trace-en.png',fullPage:true});
 await panelPort(1).click();await expect(traceOut.locator('[data-trace-kind]')).toHaveCount(1);await expect(panelPort(3)).toHaveAttribute('aria-pressed','false');
 // A failed read is retryable; an obsolete failure cannot replace a newer port's result.
 const traceUrl='**'+rackPath+'/trace?*';
 await page.route(traceUrl,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic panel trace retry'})}));
 await panelPort(3).click();await expect(root.locator('> [role=status]')).toContainText('Synthetic panel trace retry');await expect(traceOut.locator('[data-trace-kind]')).toHaveCount(0);await page.unroute(traceUrl);
 await panelPort(3).click();await expect(traceOut.locator('[data-trace-kind]')).toHaveCount(4);
 let releaseTrace,traceReadyResolve;const traceReady=new Promise(r=>{traceReadyResolve=r;});
 await page.route(traceUrl,async r=>{if(new URL(r.request().url()).searchParams.get('port')==='3'){releaseTrace=()=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Obsolete panel failure'})});traceReadyResolve();}else await r.continue();});
 await panelPort(3).click();await traceReady;await panelPort(4).click();await expect(traceOut).toContainText('Core 14');await releaseTrace();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await expect(root.locator('> [role=status]')).toHaveText('');await expect(traceOut).toContainText('Core 14');await expect(panelPort(4)).toHaveAttribute('aria-pressed','true');await page.unroute(traceUrl);
 // Reload derives the same path from saved records; tracing never writes anything.
 await page.reload();await open(rack.id);await panelDetails().locator(':scope > summary').click();await panelPort(3).click();await expect(traceOut).toContainText('Core 13');assert.deepEqual(await api('GET',rackPath),panelSnapshot);
 // Recording an explicit front/rear face preserves every endpoint and adjacent port.
 const faceLink=panelSnapshot.links.find(l=>l.b.port===3),faceChoice=root.locator('[data-face-choice="'+faceLink.id+'"]'),faceSave=root.locator('[data-face-save="'+faceLink.id+'"]'),faceText=root.locator('[data-termination-face="'+faceLink.id+'"]');
 await expect(faceChoice).toHaveValue('unknown');await expect(faceSave).toBeDisabled();await faceChoice.selectOption('rear');
 page.once('dialog',async d=>{assert.match(d.message(),/Record this termination face/);await d.dismiss();});await faceSave.click();assert.deepEqual(await api('GET',rackPath),panelSnapshot);
 const faceUrl='**'+rackPath+'/connections/'+faceLink.id;
 await page.route(faceUrl,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic face retry'})}));
 page.once('dialog',d=>d.accept());await faceSave.click();await expect(root.locator('> [role=status]')).toContainText('Synthetic face retry');await expect(faceChoice).toHaveValue('rear');await expect(faceSave).toBeEnabled();assert.deepEqual(await api('GET',rackPath),panelSnapshot);await page.unroute(faceUrl);
 page.once('dialog',d=>d.accept());const [faceSaved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/connections/'+faceLink.id)&&r.request().method()==='PUT'),faceSave.click()]);assert.equal(faceSaved.status(),200);await expect(faceText).toHaveText('Rear');await expect(faceSave).toBeDisabled();
 const afterFace=await api('GET',rackPath),savedFace=afterFace.links.find(l=>l.id===faceLink.id);assert.equal(savedFace.faceRevision,1);assert.deepEqual(savedFace.a,faceLink.a);assert.deepEqual(savedFace.b,faceLink.b);assert.deepEqual(afterFace.links.filter(l=>l.id!==faceLink.id),panelSnapshot.links.filter(l=>l.id!==faceLink.id));
 await panelDetails().locator(':scope > summary').click();await panelDetails().locator('[data-panel-view-face]').selectOption('rear');await panelPort(3).click();await expect(traceOut).toContainText('Rear');await page.screenshot({path:'../docs/test-results/fiber-optical-faces-en.png',fullPage:true});
 await page.reload();await open(rack.id);await expect(faceChoice).toHaveValue('rear');
 // A concurrent review is never overwritten by the old face revision.
 await api('PUT',rackPath+'/connections/'+faceLink.id,{panelFace:'front',faceRevision:1});await faceChoice.selectOption('unknown');page.once('dialog',d=>d.accept());
 const [faceConflict]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/connections/'+faceLink.id)&&r.request().method()==='PUT'),faceSave.click()]);assert.equal(faceConflict.status(),409);await expect(root.locator('> [role=status]')).toContainText('Termination face changed');await expect(faceChoice).toHaveValue('unknown');await expect(faceSave).toBeEnabled();
 await root.locator('> button').click();await expect(faceChoice).toHaveValue('front');panelSnapshot=await api('GET',rackPath);assert.equal(panelSnapshot.links.find(l=>l.id===faceLink.id).panelFace,'front');
 const panelManagementChecks=await checkPanelManagement({page,api,root,rackPath,rackPanel,open,rack});panelSnapshot=await api('GET',rackPath);
 // Persian / narrow dark review still requires keyboard confirmation.
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await open(rack.id);
 await root.getByRole('combobox',{name:'کابل مقصد / پچ پنل',exact:true}).selectOption('p0');await root.getByRole('spinbutton',{name:'کور ابتدا',exact:true}).fill('13');await root.getByRole('spinbutton',{name:'کور انتها',exact:true}).fill('14');
 await root.getByRole('spinbutton',{name:'کور/پورت ابتدا',exact:true}).fill('15');await root.getByRole('spinbutton',{name:'کور/پورت انتها',exact:true}).fill('16');
 await root.getByRole('button',{name:'پیش‌نمایش ردیف‌ها',exact:true}).click();await expect(preview.locator('tbody tr')).toHaveCount(2);await check.focus();await page.keyboard.press('Space');await expect(save).toBeEnabled();
 const panelConnection=(await api('GET',rackPath)).links.find(l=>l.b.port===3);page.once('dialog',async d=>{assert.match(d.message(),/فقط همین اتصال ثبت‌شده/);await d.dismiss();});await root.locator('[data-optical-disconnect="'+panelConnection.id+'"]').click();assert.equal((await api('GET',rackPath)).links.length,12);await expect(save).toBeEnabled();
 await page.screenshot({path:'../docs/test-results/fiber-optical-review-fa.png',fullPage:true});
 await panelDetails().locator(':scope > summary').click();await panelPort(4).focus();await page.keyboard.press('Enter');await expect(traceOut).toContainText('کور 14');await expect(traceOut).toContainText('پورت 4');await expect(save).toBeEnabled();
 await page.screenshot({path:'../docs/test-results/fiber-optical-panel-trace-fa.png',fullPage:true});
 await expect(faceText).toHaveText('جلو');await panelPort(3).focus();await page.keyboard.press('Enter');await expect(traceOut).toContainText('جلو');await expect(traceOut).toContainText('کور 13');await page.screenshot({path:'../docs/test-results/fiber-optical-faces-fa.png',fullPage:true});await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));
 await page.screenshot({path:'../docs/test-results/fiber-optical-review-mobile.png',fullPage:true});
 await page.screenshot({path:'../docs/test-results/fiber-optical-panel-trace-mobile.png',fullPage:true});
 await page.screenshot({path:'../docs/test-results/fiber-optical-faces-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1100});
 // A delayed successful trace cannot appear after switching company.
 let scopeRelease,scopeReadyResolve;const scopeReady=new Promise(r=>{scopeReadyResolve=r;});
 await page.route(traceUrl,async r=>{const response=await r.fetch();scopeRelease=()=>r.fulfill({response});scopeReadyResolve();});
 await panelPort(3).click();await scopeReady;
 // Switching company discards the reviewed request instead of carrying it across scopes.
 await page.locator('#fpPlantCompany').selectOption('');await expect(root).toHaveCount(0);assert.equal((await api('GET',rackPath)).links.length,12);await scopeRelease();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await expect(page.locator('[data-optical-trace]')).toHaveCount(0);await page.unroute(traceUrl);
 await api('POST','/api/users',{username:'optical-viewer',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base});await api('POST','/api/auth/login',{username:'optical-viewer',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');await open(point.id,vp);await expect(vp.locator('[data-optical-save],[data-optical-confirm],[data-optical-disconnect]')).toHaveCount(0);
 await api('POST',path+'/links',{a:spec(here.ends[0],40,40),b:spec(here.ends[1],40,40)},403,viewer.request);await api('DELETE',path+'/connections/'+restored[0].id,null,403,viewer.request);
 await open(rack.id,vp);await vp.locator('[data-optical-panel="'+rackPanel.id+'"] > summary').click();await vp.locator('[data-panel-port="3"]').click();await expect(vp.locator('[data-optical-trace] [data-trace-kind]')).toHaveCount(4);await expect(vp.locator('[data-optical-save],[data-optical-disconnect]')).toHaveCount(0);
 await expect(vp.locator('[data-face-choice],[data-face-save]')).toHaveCount(0);await expect(vp.locator('[data-termination-face="'+faceLink.id+'"]')).toHaveText(/Front|جلو/);await api('PUT',rackPath+'/connections/'+faceLink.id,{panelFace:'rear',faceRevision:2},403,viewer.request);
 await expect(vp.locator('[data-panel-edit],[data-panel-delete],[data-panel-editor]')).toHaveCount(0);
 const viewedPanel=panelSnapshot.panels.find(p=>p.id===rackPanel.id);await api('PUT',rackPath+'/panels/'+rackPanel.id,{code:'DENIED',name:'Denied edit',revision:viewedPanel.revision},403,viewer.request);await api('DELETE',rackPath+'/panels/'+rackPanel.id+'?revision='+viewedPanel.revision,null,403,viewer.request);
 // Viewer-only controls also invalidate a trace when the origin changes.
 await vp.getByRole('spinbutton',{name:/^(First core|کور ابتدا)$/}).fill('2');await expect(vp.locator('[data-optical-trace] [data-trace-kind]')).toHaveCount(0);assert.deepEqual(await api('GET',rackPath),panelSnapshot);await viewer.close();
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-optical-browser-result.json',JSON.stringify({status:'passed',checks:['Exact 12-row review and explicit confirmation','Changed or programmatically modified inputs invalidate review','Bounds and unequal counts cannot be confirmed','Failed save retains draft and requires renewed review','Saved splice survives reload; occupied ends rejected','Concurrent endpoint conflict is atomic','Panel adapter positions and saved trace match preview','Persian/English, keyboard and narrow dark review','Company switch discards review; viewer cannot write','Single disconnect cancel/error/retry preserves the other 11 pairs','Disconnect survives reload and trace stops at the selected core','Explicit reviewed reconnection uses a fresh ID; stale delete cannot remove it','Duplex panel port starts a reverse persisted trace; free port stays unconnected','Panel trace retry, newer-selection ownership and scope change discard stale responses','Persian keyboard and scoped viewer panel trace without record writes','Explicit termination face cancel/error/retry/reload preserves endpoints and neighbours','Stale face review rejected; Persian trace and viewer show only the saved face',...panelManagementChecks,'Panel management controls and direct writes denied to scoped viewer'],errors},null,2));
 console.log('PASS Fiber optical review and panel trace: confirmation, individual disconnect, reverse trace, stale responses, persistence and scopes');
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
