import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const port='18889',base='http://127.0.0.1:'+port;
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:port},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);
  for(const s of [runner.stdout,runner.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});
 });
 await mkdir('../docs/test-results',{recursive:true});
 browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],...(process.env.EMS_TEST_CHROMIUM?{executablePath:process.env.EMS_TEST_CHROMIUM}:{})});
 const context=await browser.newContext({baseURL:base,viewport:{width:1360,height:1000}}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{
  const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});
  assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();
 };
 await page.goto('/');await page.locator('#loginUsername').fill('test-admin');await page.locator('#loginPassword').fill('Test-Password-01');await page.locator('#loginForm [type=submit]').click();
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');await nav.waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption('test-co');
 await page.locator('#fpNew').click();await page.locator('#fpField-code').fill('F-96');await page.locator('#fpField-name').fill('کابل شمال');
 const save=page.locator('.fp-dialog button[type=submit]');assert.equal(await save.isDisabled(),true);
 // Preview is read-only and an explicit grouping review is required, even for equal totals.
 await page.locator('#fpPreset').selectOption(Array(4).fill(24).join(','));
 await page.locator('#fpPreviewProfile').click();assert.equal(await page.locator('#fpConfirmProfile').isDisabled(),true);
 await page.locator('input[aria-label="core group 2 marking"]').fill('black ring');await page.locator('input[aria-label="core group 2 black marking"]').fill('white ring');
 await page.locator('#fpPreviewProfile').click();assert.equal(await page.locator('#fpPreviewSummary').innerText(),'96 cores · 4 tubes');
 assert.equal(await page.locator('[data-preview-tube]').count(),4);await page.locator('#fpPreviewCoreNumber').fill('13');
 assert.match(await page.locator('#fpPreviewCoreInfo').innerText(),/Tube 1 · blue · Local core 13 · blue · black ring/);
 await page.locator('#fpConfirmProfile').check();assert.equal(await save.isDisabled(),false);
 await page.locator('#fpPreset').selectOption(Array(8).fill(12).join(','));
 assert.equal(await save.isDisabled(),true);assert.equal(await page.locator('#fpConfirmProfile').isChecked(),false);assert.equal(await page.locator('#fpPreviewSummary').count(),0);
 await page.locator('#fpPreviewProfile').click();assert.equal(await page.locator('#fpPreviewSummary').innerText(),'96 cores · 8 tubes');
 await page.locator('#fpPreviewCoreNumber').fill('13');assert.match(await page.locator('#fpPreviewCoreInfo').innerText(),/Tube 2 · orange · Local core 1 · blue/);
 await page.locator('#fpPreviewCoreNumber').fill('97');assert.match(await page.locator('#fpPreviewCoreInfo').innerText(),/1 to 96/);
 await page.locator('#fpPreviewCoreNumber').fill('13');
 assert.equal((await api('GET','/api/fiber-planner/cables?companyId=test-co')).items.length,0);
 await page.screenshot({path:'../docs/test-results/fiber-cables-profile-preview-en.png',fullPage:true});
 await page.locator('#fpConfirmProfile').check();
 await page.locator('#fpField-notes').fill('<img src=x onerror=alert(1)> documented only');
 await page.locator('.fp-dialog button[type=submit]').click();await page.locator('.fp-dialog').waitFor({state:'detached'});
 await page.locator('#fpCoreNumber').fill('13');await page.locator('#fpCoreNumber').dispatchEvent('change');
 await page.waitForFunction(()=>document.querySelector('#fpCoreInfo')?.textContent.includes('Core 13'));
 assert.match(await page.locator('#fpCoreInfo').innerText(),/Tube 2 · orange/);assert.match(await page.locator('#fpCoreInfo').innerText(),/Local core 1 · blue/);
 // The saved table derives ranges from the actual profile and navigates the
 // same stable core identities as the tree/finder, including keyboard use.
 assert.equal(await page.locator('[data-tube-row]').count(),8);
 assert.deepEqual(await page.locator('[data-tube-row="2"] td').allTextContents(),['13–24','12']);
 assert.equal(await page.locator('[data-tube-select="2"]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-tube-select="8"]').click();
 assert.equal(await page.locator('#fpCoreNumber').inputValue(),'85');
 assert.equal(await page.locator('[data-tube="8"]').getAttribute('open'),'');
 assert.equal(await page.locator('[data-core="85"]').getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('[data-tube-select="2"]').getAttribute('aria-pressed'),'false');
 await page.locator('[data-tube-select="2"]').focus();await page.keyboard.press('Enter');
 assert.equal(await page.locator('#fpCoreNumber').inputValue(),'13');
 assert.equal(await page.locator('.fp-notes img').count(),0);assert.match(await page.locator('.fp-notes').innerText(),/<img/);
 const coreId=await page.locator('#fpCoreInfo').getAttribute('data-core-id');
 const saved=(await api('GET','/api/fiber-planner/cables?companyId=test-co')).items[0];assert.equal(saved.profile.total,96);assert.equal(saved.profile.tubes.length,8);
 await page.locator('#fpEdit').click();await page.locator('#fpField-name').fill('Renamed کابل');await page.locator('#fpField-notes').fill('Updated note');
 assert.equal(await page.locator('#fpField-tubes').count(),0);
 await page.locator('.fp-dialog button[type=submit]').click();await page.locator('.fp-dialog').waitFor({state:'detached'});
 await page.locator('#fpCoreNumber').fill('13');await page.locator('#fpCoreNumber').dispatchEvent('change');assert.equal(await page.locator('#fpCoreInfo').getAttribute('data-core-id'),coreId);
 await page.screenshot({path:'../docs/test-results/fiber-cables-en.png',fullPage:true});
 // Actual server compare-and-swap: stale form must not overwrite a newer update.
 await page.locator('#fpEdit').click();const latest=(await api('GET','/api/fiber-planner/cables/'+saved.id)).item;
 const meta={code:latest.code,name:'Concurrent name',notes:latest.notes,fiberType:latest.fiberType,routeColor:latest.routeColor,revision:latest.revision};
 await api('PUT','/api/fiber-planner/cables/'+saved.id,meta);
 await page.locator('#fpField-name').fill('Stale name');await page.locator('.fp-dialog button[type=submit]').click();
 await page.waitForFunction(()=>document.querySelector('.fp-dialog [role=alert]')?.textContent.includes('Reload'));
 assert.equal((await api('GET','/api/fiber-planner/cables/'+saved.id)).item.name,'Concurrent name');
 await page.locator('.fp-dialog').getByRole('button',{name:'Cancel',exact:true}).click();
 // Explicit repeated group marking: 288 = 12 x 24, including contrast on black.
 await page.locator('#fpNew').click();await page.locator('#fpField-code').fill('F-288');await page.locator('#fpField-name').fill('Marked cable');
 await page.locator('#fpPreset').selectOption(Array(12).fill(24).join(','));
 await page.locator('input[aria-label="core group 2 marking"]').fill('black ring');await page.locator('input[aria-label="core group 2 black marking"]').fill('white ring');
 await page.locator('#fpPreviewProfile').click();await page.locator('#fpConfirmProfile').check();
 // Changing only a manufacturer mark invalidates review; returning to the same value still needs review.
 await page.locator('input[aria-label="core group 2 black marking"]').fill('white stripes');assert.equal(await save.isDisabled(),true);
 await page.locator('input[aria-label="core group 2 black marking"]').fill('white ring');assert.equal(await save.isDisabled(),true);
 await page.locator('#fpPreviewProfile').click();await page.locator('#fpPreviewCoreNumber').fill('20');assert.match(await page.locator('#fpPreviewCoreInfo').innerText(),/black · white ring/);
 await page.locator('#fpConfirmProfile').check();
 await page.locator('.fp-dialog button[type=submit]').click();await page.locator('.fp-dialog').waitFor({state:'detached'});
 await page.locator('#fpCoreNumber').fill('20');await page.locator('#fpCoreNumber').dispatchEvent('change');
 assert.match(await page.locator('#fpCoreInfo').innerText(),/black · white ring/);
 assert.equal(await page.locator('[data-tube-row]').count(),12);
 assert.deepEqual(await page.locator('[data-tube-row="2"] td').allTextContents(),['25–48','24']);
 await page.reload();await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption('test-co');
 const cable=page.locator('.fp-cable').filter({hasText:'F-96'});await cable.click();
 assert.match(await page.locator('#fpDetails h3').innerText(),/Concurrent name/);
 await page.locator('#fpCoreNumber').fill('13');await page.locator('#fpCoreNumber').dispatchEvent('change');assert.equal(await page.locator('#fpCoreInfo').getAttribute('data-core-id'),coreId);
 // Reload the actual same record in Persian and the existing dark theme.
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await nav.click();await page.locator('[data-fp-tab=fibers]').click();
 await page.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption('test-co');await cable.click();
 await page.locator('#fpCoreNumber').fill('13');await page.locator('#fpCoreNumber').dispatchEvent('change');
 assert.match(await page.locator('#fpCoreInfo').innerText(),/تیوب 2 · نارنجی/);assert.match(await page.locator('#fpCoreInfo').innerText(),/کور محلی 1 · آبی/);
 assert.match(await page.locator('#fpTubeOverview caption').innerText(),/جدول تیوب‌ها/);
 assert.match(await page.locator('[data-tube-select="2"]').innerText(),/تیوب 2 · نارنجی/);
 assert.equal(await page.locator('[data-tube-select="2"]').getAttribute('aria-pressed'),'true');
 await page.screenshot({path:'../docs/test-results/fiber-cables-fa.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));
 await page.setViewportSize({width:430,height:920});
 assert.ok(await page.locator('.fp-shell').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 assert.ok(await page.locator('.fp-tube-overview').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 await page.screenshot({path:'../docs/test-results/fiber-cables-fa-dark-mobile.png',fullPage:true});
 // Return to desktop for the next navigation and authorization scenarios.
 await page.setViewportSize({width:1360,height:1000});
 // A custom typed layout invalidates the shortcut and confirmation immediately; cancelling writes nothing.
 await page.locator('#fpNew').click();await page.locator('#fpPreset').selectOption('12,12');await page.locator('#fpPreviewProfile').click();
 assert.equal(await page.locator('#fpPreviewSummary').innerText(),'24 کور · 2 تیوب');await page.locator('#fpConfirmProfile').check();
 await page.locator('#fpField-tubes').fill('12,0');assert.equal(await save.isDisabled(),true);assert.equal(await page.locator('#fpPreset').inputValue(),'');
 await page.locator('#fpPreviewProfile').click();assert.equal(await page.locator('#fpConfirmProfile').isDisabled(),true);
 await page.locator('#fpField-tubes').fill('6,6,12');await page.locator('#fpPreviewProfile').click();
 assert.equal(await page.locator('#fpPreviewSummary').innerText(),'24 کور · 3 تیوب');await page.locator('#fpPreviewCoreNumber').fill('13');
 assert.match(await page.locator('#fpPreviewCoreInfo').innerText(),/تیوب 3 · سبز · کور محلی 1 · آبی/);
 assert.equal(await page.locator('[data-preview-tube="3"] td').nth(1).evaluate(el=>getComputedStyle(el).direction),'ltr');
 await page.screenshot({path:'../docs/test-results/fiber-cables-profile-preview-fa.png',fullPage:true});
 await page.locator('.fp-dialog').getByRole('button',{name:'انصراف',exact:true}).click();
 assert.equal((await api('GET','/api/fiber-planner/cables?companyId=test-co')).items.length,2);
 // Real login without IPAM: explicit module + company grant is sufficient to read.
 const other=await api('POST','/api/companies',{name:'Other fiber company'},201);
 const b=(await api('POST','/api/fiber-planner/cables?companyId='+other.id,{code:'F-96',name:'Private cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[6,6,12,...Array(17).fill(1)],tubeMarkers:[{default:'black ring',black:'white ring'}]},201)).item;
 // A late list from the previous company cannot populate the newly selected one.
 await page.reload();await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option').filter({hasText:'Other fiber company'}).waitFor({state:'attached'});
 let release,held;
 const ready=new Promise(resolve=>{held=resolve;});
 await page.route('**/api/fiber-planner/cables?**',async route=>{
  if(new URL(route.request().url()).searchParams.get('companyId')!=='test-co')return route.continue();
  const response=await route.fetch();release=()=>route.fulfill({response});held();
 });
 await page.locator('#fpCompany').selectOption('test-co');await ready;
 await page.locator('#fpCompany').selectOption(other.id);await page.locator('.fp-cable').filter({hasText:'Private cable'}).waitFor();
 await release();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 assert.equal(await page.locator('.fp-cable').count(),1);assert.match(await page.locator('.fp-cable').innerText(),/Private cable/);
 assert.equal(await page.locator('#fpTubeOverview').count(),0);
 await page.unroute('**/api/fiber-planner/cables?**');
 await page.locator('.fp-cable').click();
 assert.deepEqual(await page.locator('[data-tube-row="3"] td').allTextContents(),['13–24','12']);
 assert.match(await page.locator('[data-tube-select="20"]').innerText(),/white ring/);
 await page.locator('[data-tube-select="20"]').click();
 assert.equal(await page.locator('#fpCoreNumber').inputValue(),'41');
 assert.match(await page.locator('#fpCoreInfo').innerText(),/white ring/);
 await api('POST','/api/fiber-planner/cables?companyId='+other.id,{code:'LAN-CAT6',name:'Copper cable',fiberType:'Cat6',routeColor:'#3157d5',notes:''},201);
 await page.locator('#fpCompany').selectOption('');await page.locator('#fpCompany').selectOption(other.id);
 await page.locator('.fp-cable').filter({hasText:'LAN-CAT6'}).click();
 assert.equal(await page.locator('#fpTubeOverview').count(),0);
 assert.equal(await page.locator('#fpCoreNumber').count(),0);
 await api('POST','/api/users',{username:'fiber-reader',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base});await api('POST','/api/auth/login',{username:'fiber-reader',password:'ReadOnly-Test-123'},200,viewer.request);
 const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');await vp.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await vp.locator('[data-fp-tab=fibers]').click();
 await vp.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});
 assert.equal(await vp.locator('#fpCompany option').count(),2);await vp.locator('#fpCompany').selectOption('test-co');
 await vp.locator('.fp-cable').filter({hasText:'F-96'}).click();assert.equal(await vp.locator('#fpEdit').count(),0);assert.equal(await vp.locator('#fpNew').isDisabled(),true);
 assert.equal(await vp.locator('[data-tube-row]').count(),8);
 await vp.locator('[data-tube-select="2"]').click();
 assert.equal(await vp.locator('#fpCoreInfo').getAttribute('data-core-id'),coreId);
 await api('GET','/api/fiber-planner/cables/'+b.id,null,404,viewer.request);
 await api('GET','/api/fiber-planner/cables?companyId='+other.id,null,404,viewer.request);
 await api('PUT','/api/fiber-planner/cables/'+saved.id,meta,403,viewer.request);
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-cables-browser-result.json',JSON.stringify({status:'passed',checks:['SDK navigation and real cable creation','Explicit 96F 8x12 and 288F 12x24 profiles','Read-only profile preview distinguishes equal totals and requires explicit confirmation','Profile/marker edits invalidate confirmation; invalid/custom layouts and Persian preview; cancel writes nothing','Core 13 orange tube / blue fiber, black repeat marker','Stable identity after metadata edit and reload','Stale revision cannot overwrite concurrent edit','Stored text is not interpreted as HTML','Persian/English, dark mobile rendering','Late company list cannot replace the current scope','Module-only scoped viewer, cross-company denial and write denial','Saved tube table: correct ranges/counts, selected tube and keyboard jump to stable core','Saved tube table: uneven profile and contrast marking on repeated black tube','Saved tube table: Persian reload, mobile bounds, cleared scope and read-only viewer'],errors},null,2));
 console.log('PASS Fiber cable UI: create, profile, edit, core lookup, reload, stale conflict, bilingual/mobile and scoped viewer');
 await viewer.close();
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
