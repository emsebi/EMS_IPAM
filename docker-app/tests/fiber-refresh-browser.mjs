import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {fixturePng} from './helpers/fiber-image.mjs';
const base='http://127.0.0.1:18896',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18896'},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);for(const stream of [runner.stdout,runner.stderr])stream.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});});
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
 const errors=[],checks=[],context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1000}});
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 await api('POST','/api/auth/login',{username:'test-admin',password:'Test-Password-01'});
 const other=await api('POST','/api/companies',{name:'Refresh alternative scope'},201);
 const source=(await api('POST',prefix+'/cables?companyId=test-co',{code:'LIVE-SOURCE',name:'Saved source',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]},201)).item;
 const users={};for(const [name,role] of [['editor','admin'],['scope','viewer'],['module','viewer']])users[name]=await api('POST','/api/users',{username:'refresh-'+name,password:'Refresh-Test-123',role,companyIds:['test-co',other.id],moduleIds:['fiber-planner']},201);
 const prepare=async(ctx)=>{const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto('/');await p.locator('#languageSelect').waitFor();if(await p.locator('#languageSelect').inputValue()!=='en')await Promise.all([p.waitForEvent('load'),p.locator('#languageSelect').selectOption('en')]);return p;};
 const page=await prepare(context),nav=p=>p.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 const cables=async(p=page)=>{await nav(p).click();await p.locator('[data-fp-tab=fibers]').click();await p.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpCompany').selectOption('test-co');await p.locator('[data-cable-id="'+source.id+'"]').click();await p.locator('#fpCoreInfo').waitFor();};
 const modal=()=>page.locator('dialog[open]'),submit=()=>modal().locator('button[type=submit]');
 const cancel=()=>modal().getByRole('button',{name:'Cancel',exact:true}).click();
 // Wait through the real shell bootstrap AND its subsequent module access read.
 const afterShellRefresh=p=>{let boot=false;return p.waitForResponse(r=>{if(r.url()===base+'/api/bootstrap')boot=true;return boot&&r.url()===base+prefix+'/companies'&&r.status()===200;}).then(r=>r.finished());};
 const emit=async label=>{const refreshed=afterShellRefresh(page),company=await api('POST','/api/companies',{name:label},201);await refreshed;return company;};
 await cables();await page.locator('#fpCopy').click();await page.locator('#fpCopyCode').fill('PRESERVED-COPY');await page.locator('#fpCopyName').fill('Draft survives live refresh');await page.locator('#fpOperationConfirm').check();
 const extra=await emit('Unrelated company during copy');await page.locator('#fpCompany option[value="'+extra.id+'"]').waitFor({state:'attached'});
 assert.equal(await page.locator('#fpCopyCode').inputValue(),'PRESERVED-COPY');assert.equal(await page.locator('#fpOperationConfirm').isChecked(),true);assert.equal(await page.locator('#fpCompany').inputValue(),'test-co');
 assert.equal((await api('GET',prefix+'/cables?companyId=test-co')).items.length,1);
 await page.screenshot({path:'../docs/test-results/fiber-refresh-copy-preserved-en.png',fullPage:true});
 await submit().click();await modal().waitFor({state:'detached'});await page.locator('#fpDetails h3').filter({hasText:'PRESERVED-COPY'}).waitFor();
 const copy=(await api('GET',prefix+'/cables?companyId=test-co&q=PRESERVED-COPY')).items[0];assert.equal(copy.name,'Draft survives live refresh');assert.notEqual(copy.id,source.id);checks.push('Real SSE preserves copy fields, review confirmation and scope; explicit submit persists an independent copy');
 // Preserving a draft must not silently adopt a newer server revision.
 await cables();await page.locator('#fpEdit').click();await page.locator('#fpField-name').fill('Unsaved competing edit');
 const updated=(await api('PUT',prefix+'/cables/'+source.id,{code:source.code,name:'Concurrent saved name',fiberType:source.fiberType,routeColor:source.routeColor,notes:'',revision:source.revision})).item;
 await emit('Unrelated company after concurrent cable edit');await submit().click();await page.waitForFunction(()=>document.querySelector('dialog[open] [role=alert]')?.textContent.includes('Reload'));
 assert.equal(await page.locator('#fpField-name').inputValue(),'Unsaved competing edit');assert.equal((await api('GET',prefix+'/cables/'+source.id)).item.name,updated.name);await cancel();checks.push('Preserved edits retain original revision and expose a real concurrent-write conflict without overwriting data');
 await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('LIVE-POINT');await page.locator('#fpPlantName').fill('Point draft');await emit('Unrelated company during point creation');assert.equal(await page.locator('#fpPlantCode').inputValue(),'LIVE-POINT');await submit().click();await modal().waitFor({state:'detached'});assert.equal((await api('GET',prefix+'/points?companyId=test-co&q=LIVE-POINT')).items.length,1);checks.push('Point editor survives SSE and persists only on submit');
 await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpNewMap').click();await page.locator('#fpMapCode').fill('LIVE-MAP');await page.locator('#fpMapName').fill('Map draft');await page.locator('#fpMapImage').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:fixturePng(320,200)});await page.waitForFunction(()=>!document.querySelector('dialog[open] button[type=submit]').disabled);
 await emit('Unrelated company during map upload');assert.equal(await page.locator('#fpMapImage').evaluate(n=>n.files[0].name),'fixture.png');assert.equal(await page.locator('#fpMapCode').inputValue(),'LIVE-MAP');await submit().click();await modal().waitFor({state:'detached'});assert.equal((await api('GET',prefix+'/maps?companyId=test-co&q=LIVE-MAP')).items.length,1);checks.push('Map name, selected PNG and decoded background survive SSE and save');
 await nav(page).click();await page.locator('#fpGeoCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpGeoCompany').selectOption('test-co');await page.getByPlaceholder('Route code',{exact:true}).fill('UNSAVED-ROUTE');await page.getByPlaceholder('Route name',{exact:true}).fill('Keep route text');await emit('Unrelated company during geographic draft');assert.equal(await page.getByPlaceholder('Route code',{exact:true}).inputValue(),'UNSAVED-ROUTE');assert.equal(await page.getByPlaceholder('Route name',{exact:true}).inputValue(),'Keep route text');checks.push('Geographic draft fields stay in their owned view through SSE');
 // A failed check is fail-closed and explicitly explains the discarded draft.
 await cables();await page.locator('#fpCopy').click();await page.locator('#fpCopyCode').fill('NOT-SAVED');await page.route('**/api/fiber-planner/companies',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic access service failure'})}));await api('POST','/api/companies',{name:'Access check failure'},201);
 await page.locator('#fpAccessChanged').waitFor();assert.match(await page.locator('#fpAccessChanged').innerText(),/could not be verified/);assert.equal(await page.locator('#page dialog').count(),0);assert.equal((await api('GET',prefix+'/cables?companyId=test-co&q=NOT-SAVED')).items.length,0);await page.unroute('**/api/fiber-planner/companies');await page.locator('#fpAccessReload').click();await page.locator('#fpGeoCompany option[value="test-co"]').waitFor({state:'attached'});checks.push('Unavailable authorization check removes old content and draft; explicit reload recovers without a write');
 // A real shell event while a replacement subsection's initial access read
 // is held must not reopen the geographic default and lose the Fibers click.
 {
  let release,signal,held=false;const pending=new Promise(r=>{signal=r;});
  await page.route('**/api/fiber-planner/companies',async r=>{if(held)return r.continue();held=true;const response=await r.fetch();release=()=>r.fulfill({response});signal();});
  await page.locator('[data-fp-tab=fibers]').click();await pending;
  const boot=page.waitForResponse(r=>r.url()===base+'/api/bootstrap'&&r.status()===200);
  const added=await api('POST','/api/companies',{name:'Refresh during pending subsection'},201);await (await boot).finished();
  await release();await page.locator('#fpCompany option[value="'+added.id+'"]').waitFor({state:'attached'});
  await page.locator('#fpCompany').selectOption('test-co');await page.locator('[data-cable-id="'+source.id+'"]').click();await page.locator('#fpCoreInfo').waitFor();
  assert.equal(await page.locator('#fpGeoCompany').count(),0);
  await page.unroute('**/api/fiber-planner/companies');
  checks.push('SSE during initial subsection access read preserves navigation and revalidates the new scope');
 }
 // A late denied access response cannot clear a new Fiber view or another module.
 for(const leaveModule of [false,true]){
  await cables();let release,signal;const pending=new Promise(r=>{signal=r;});let held=false;
  await page.route('**/api/fiber-planner/companies',async r=>{if(held)return r.continue();held=true;release=()=>r.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:'Late denied check'})});signal();});
  await api('POST','/api/companies',{name:'Delayed check '+leaveModule},201);await pending;
  if(leaveModule){await page.locator('#companiesButton').click();await page.locator('#fpDetails').waitFor({state:'detached'});}
  else{await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('NEXT-VIEW');}
  await release();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await page.locator('#fpAccessChanged').count(),0);
  if(!leaveModule){assert.equal(await page.locator('#fpPlantCode').inputValue(),'NEXT-VIEW');await cancel();}
  else assert.equal(await page.locator('.fp-shell').count(),0);
  await page.unroute('**/api/fiber-planner/companies');
 }
 checks.push('Late denial cannot clear a replacement Fiber view or the non-Fiber page');
 const sessions=[];
 for(const name of ['editor','scope','module']){
  const ctx=await browser.newContext({baseURL:base,viewport:{width:1440,height:1000}});sessions.push(ctx);await api('POST','/api/auth/login',{username:'refresh-'+name,password:'Refresh-Test-123'},200,ctx.request);const p=await prepare(ctx);await cables(p);
  if(name==='editor'){await p.locator('#fpCopy').click();await p.locator('#fpCopyCode').fill('REVOKED-WRITE');}
  if(name==='module'){
   // Direct URL initialization starts before the core event stream exists.
   await p.reload();await p.locator('#fpGeoCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpGeoCompany').selectOption('test-co');
  }
  await api('PUT','/api/users/'+users[name].id,{role:'viewer',active:true,companyIds:name==='scope'?[other.id]:['test-co',other.id],moduleIds:name==='module'?['ipam']:['fiber-planner']});
  await p.locator('#fpAccessChanged').waitFor();assert.match(await p.locator('#fpAccessChanged').innerText(),/Access changed/);assert.equal(await p.locator('#page dialog').count(),0);assert.equal(await p.locator('#fpDetails,#fpGeoCompany').count(),0);
  if(name==='editor'){
   await api('POST',prefix+'/cables/'+source.id+'/copy',{revision:updated.revision,code:'REVOKED-WRITE',name:'Denied'},403,ctx.request);
   await p.locator('#fpAccessReload').click();await cables(p);assert.equal(await p.locator('#fpCopy,#fpEdit,#fpDelete').count(),0);
  }else if(name==='scope')await api('GET',prefix+'/cables/'+source.id,null,404,ctx.request);
  else await api('GET',prefix+'/companies',null,403,ctx.request);
  checks.push('Real '+name+' revocation clears old content and is also denied by the API');
 }
 await cables();await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await cables();await page.locator('#fpCopy').click();await page.locator('#fpCopyCode').fill('پیش‌نویس');await emit('Persian live refresh');assert.equal(await page.locator('#fpCopyCode').inputValue(),'پیش‌نویس');await page.setViewportSize({width:430,height:920});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await page.screenshot({path:'../docs/test-results/fiber-refresh-copy-preserved-fa-dark.png',fullPage:true});checks.push('Persian dark mobile form retains typed text through real SSE');
 assert.deepEqual(errors,[]);await writeFile('../docs/test-results/fiber-refresh-browser-result.json',JSON.stringify({status:'passed',checks,errors},null,2));console.log('PASS Fiber live refresh: preserved drafts, saved data, revisions, revocations and late responses');for(const ctx of sessions)await ctx.close();
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
