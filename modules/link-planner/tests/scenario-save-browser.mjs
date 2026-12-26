import assert from 'node:assert/strict';

// Only the delivery of real isolated-server responses is delayed. POSTs commit
// to the disposable PostgreSQL fixture; no production scenario/device is used.
export async function assertScenarioSaveOwnership({page,context,nav,downloadReport}) {
 const path='/api/link-planner/scenarios',pattern='**/api/link-planner/scenarios';
 const list=async()=>{const r=await context.request.get(path);assert.equal(r.status(),200);return (await r.json()).items;};
 const original=await list(),target=original.find(s=>s.name==='Published RF reference');
 assert.ok(target);
 const held=new Set(),created=new Set();let captureSave,captureList,rejectSave;
 const handler=async route=>{
   if(route.request().method()==='POST'&&rejectSave){
     rejectSave=false;return route.fulfill({status:503,contentType:'application/json',json:{error:'fixture-save-rejected'}});
   }
   const resolve=route.request().method()==='POST'?captureSave:route.request().method()==='GET'?captureList:null;
   if(!resolve)return route.continue();
   if(route.request().method()==='POST')captureSave=null;else captureList=null;
   held.add(route);const response=await route.fetch();
   assert.ok(response.ok());
   const body=await response.json();if(body.item)created.add(body.item.id);
   resolve({route,response,body});
 };
 const save=()=>page.locator('#lpSaveScenario'),status=()=>page.locator('#lpScenarioSaveStatus');
 const report=async()=>{const r=JSON.parse((await downloadReport(/Download calculation report|دریافت گزارش محاسبات/)).body);return {name:r.name,config:r.config,terrain:r.terrain};};
 const finish=async request=>{
   const done=page.waitForEvent('requestfinished',r=>r===request.route.request());
   await request.route.fulfill({response:request.response});held.delete(request.route);await done;
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 };
 const begin=async name=>{
   await page.locator('#lpScenarioName').fill(name);
   const pending=new Promise(resolve=>{captureSave=resolve;});await save().click();
   const request=await pending;
   assert.equal(await save().isDisabled(),true);assert.equal(await status().getAttribute('data-state'),'saving');
   assert.equal(request.body.item.name,name);return request;
 };
 const reopen=async()=>{
   await page.locator('button.module-nav-link[data-module-id="reports"]').click();
   await page.locator('.lp-header').waitFor({state:'detached'});await nav.click();await page.locator('.lp-header h1').waitFor();
 };
 const loadTarget=async()=>{
   await page.locator('#lpScenarioSelect').selectOption(target.id);
   const old=await page.locator('#lpScenarioSelect').elementHandle();
   await page.locator('.lp-card').last().getByRole('button',{name:/^(Load|بازکردن)$/}).click();
   await page.waitForFunction(el=>!el.isConnected,old);await old.dispose();
   assert.equal(await page.locator('#lpScenarioSelect').inputValue(),target.id);
 };
 await page.route(pattern,handler);
 try{
   for(const language of ['en','fa']){
     if(await page.locator('#languageSelect').inputValue()!==language){
       await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);
       await nav.click();await page.locator('.lp-header h1').waitFor();
     }
     await page.waitForFunction(id=>Array.from(document.querySelectorAll('#lpScenarioSelect option')).some(o=>o.value===id),target.id);
     await loadTarget();
     const baseline=(await list()).length;
     // A second handler invocation cannot submit a duplicate snapshot.
     const normal=await begin('Single save '+language);
     await save().dispatchEvent('click');await save().dispatchEvent('click');
     assert.equal((await list()).length,baseline+1);
     await finish(normal);
     assert.equal(await save().isEnabled(),true);assert.equal(await status().getAttribute('data-state'),'saved');
     assert.equal(await page.locator('#lpScenarioSelect').inputValue(),normal.body.item.id);
     await page.locator('input[data-path="txDbm"]').fill('11');
     await page.locator('.lp-card').last().getByRole('button',{name:/^(Load|بازکردن)$/}).click();
     await page.waitForFunction(v=>document.querySelector('input[data-path="txDbm"]').value===String(v),normal.body.item.config.txDbm);
     assert.deepEqual((await report()).config,normal.body.item.config);

     // Edits, including a change away and back, cannot give an old save
     // ownership over the selected scenario or overwrite the draft name.
     for(const roundTrip of [false,true]){
       await loadTarget();const pending=await begin('Snapshot '+language+' '+roundTrip);
       const field=page.locator('input[data-path="siteA.tower"]'),value=await field.inputValue();
       await field.fill('37');if(roundTrip)await field.fill(value);
       await page.locator('#lpScenarioName').fill('Current draft '+language);
       const expected=await report();await finish(pending);
       assert.deepEqual(await report(),expected);
       assert.equal(await page.locator('#lpScenarioSelect').inputValue(),target.id);
       assert.equal(await status().getAttribute('data-state'),'snapshot');
       const stored=(await list()).find(s=>s.id===pending.body.item.id);
       assert.deepEqual(stored.config,pending.body.item.config);assert.equal(stored.name,pending.body.item.name);
     }
     await page.locator('.lp-card').last().screenshot({path:`../docs/test-results/link-planner-save-draft-${language}.png`});
     // Loading a different scenario while a save is in flight keeps the new
     // plan and selection; the committed snapshot remains available separately.
     const loading=await begin('Before load '+language);await loadTarget();
     const loaded=await report();await finish(loading);assert.deepEqual(await report(),loaded);
     assert.equal(await page.locator('#lpScenarioSelect').inputValue(),target.id);
     // Re-entry must retain the write lock and preserve the current name.
     const returning=await begin('Before re-entry '+language);
     await page.locator('#lpScenarioName').fill('Re-entry draft '+language);await reopen();
     assert.equal(await save().isDisabled(),true);assert.equal(await page.locator('#lpScenarioName').inputValue(),'Re-entry draft '+language);
     const reopened=await report();await finish(returning);assert.deepEqual(await report(),reopened);
     assert.equal(await save().isEnabled(),true);

     // A list GET captured before the POST must not remove its new option.
     const oldList=new Promise(resolve=>{captureList=resolve;});await reopen();const stale=await oldList;
     const latest=await begin('New list member '+language);await finish(latest);await finish(stale);
     assert.equal(await page.locator('#lpScenarioSelect').inputValue(),latest.body.item.id);
     assert.ok((await page.locator('#lpScenarioSelect option').evaluateAll(nodes=>nodes.map(n=>n.value))).includes(latest.body.item.id));
     // A rejected write leaves the report untouched, releases the lock, and
     // visibly asks to check stored scenarios before an explicit retry.
     await page.locator('#lpScenarioName').fill('Retry '+language);
     const before=await report(),count=(await list()).length;rejectSave=true;
     await save().click();await page.waitForFunction(()=>document.querySelector('#lpScenarioSaveStatus').dataset.state==='error');
     assert.deepEqual(await report(),before);assert.equal((await list()).length,count);assert.equal(await save().isEnabled(),true);
     await page.locator('.lp-card').last().screenshot({path:`../docs/test-results/link-planner-save-error-${language}.png`});
     const retry=await begin('Retry '+language);await finish(retry);assert.equal((await list()).length,count+1);
     assert.equal(await status().getAttribute('data-state'),'saved');
   }
   // Original scenarios are byte-for-byte unchanged; only explicit snapshots
   // were added, each exactly once. No update/delete was sent by the new UI.
   const final=await list();assert.equal(final.length,original.length+created.size);
   for(const item of original)assert.deepEqual(final.find(s=>s.id===item.id),item);
 }finally{
   await Promise.allSettled([...held].map(route=>route.abort()));await page.unroute(pattern,handler);
   for(const id of created){const r=await context.request.delete(path+'/'+id,{headers:{'X-EMS-CSRF':'1'}});assert.equal(r.status(),200);}
 }
}
