import assert from 'node:assert/strict';

export async function assertOfflineTerrainReport({page,context,nav,downloadReport}) {
 const saved=await (await context.request.get('/api/link-planner/scenarios')).json();
 const target=saved.items.find(s=>s.name==='Published RF reference');assert.ok(target);
 const report=async()=>JSON.parse((await downloadReport(/Download calculation report|دریافت گزارش محاسبات/)).body);
 const snapshot=async()=>{const r=await report();return {name:r.name,config:r.config,terrain:r.terrain,budget:r.budget};};
 const upload=async(data,state='preview',name='terrain.json')=>{
   const details=page.locator('#lpTerrainImport');if(!await details.evaluate(el=>el.open))await details.locator('summary').click();
   await page.locator('#lpTerrainReportFile').setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(typeof data==='string'?data:JSON.stringify(data))});
   await page.waitForFunction(value=>document.querySelector('#lpTerrainImportPreview').dataset.state===value,state);
 };
 const load=async()=>{
   await page.waitForFunction(id=>Array.from(document.querySelectorAll('#lpScenarioSelect option')).some(o=>o.value===id),target.id);
   await page.locator('#lpScenarioSelect').selectOption(target.id);
   const old=await page.locator('#lpScenarioSelect').elementHandle();
   await page.locator('.lp-card').last().getByRole('button',{name:/^(Load|بازکردن)$/}).click();
   await page.waitForFunction(el=>!el.isConnected,old);await old.dispose();
 };
 let track=false;const calls=[];
 const record=req=>{if(track&&/\/api\/link-planner\/(terrain|scenarios)/.test(req.url()))calls.push([req.method(),req.url()]);};
 page.on('request',record);
 try{
   for(const language of ['en','fa']){
     if(await page.locator('#languageSelect').inputValue()!==language){
       await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);
       await nav.click();await page.locator('.lp-header h1').waitFor();
     }
     await load();await page.locator('#lpTerrainButton').click();
     await page.locator('[data-line="ground"]').waitFor({state:'attached'});
     const original=await report();assert.equal(original.terrain.samples.length,81);
     await load();const before=await snapshot();assert.equal(before.terrain,null);
     track=true;
     // A real exported report is previewed without loading its radio settings,
     // and explicitly applied without any terrain API call or scenario write.
     await upload(original);assert.deepEqual(await snapshot(),before);
     await page.locator('#lpTerrainImport').screenshot({path:`../docs/test-results/link-planner-offline-preview-${language}.png`});
     await page.locator('#lpApplyTerrainReport').click();
     const restored=await snapshot();assert.deepEqual(restored.config,before.config);assert.deepEqual(restored.budget,before.budget);
     assert.equal(restored.terrain.loadedFrom,'report-file');assert.equal(restored.terrain.source,original.terrain.source);
     assert.equal(restored.terrain.retrievedAt,original.terrain.retrievedAt);
     assert.deepEqual(restored.terrain.samples,original.terrain.samples);assert.deepEqual(restored.terrain.clearance,original.terrain.clearance);
     assert.match(await page.locator('#lpTerrainStatus').textContent(),/Offline|آفلاین/);
     const html=(await downloadReport(/Printable report|گزارش چاپی/)).body;
     assert.match(html,/Offline report file|فایل گزارش آفلاین/);assert.ok(html.includes(original.terrain.retrievedAt));
     // Bad files, cancellation and another path preserve the applied profile.
     await upload('{','error');assert.deepEqual(await snapshot(),restored);
     const missing=structuredClone(original);delete missing.terrain.source;
     await upload(missing,'error');assert.deepEqual(await snapshot(),restored);
     const other=structuredClone(original);other.config.b.longitude+=.01;
     await upload(other);assert.equal(await page.locator('#lpApplyTerrainReport').isDisabled(),true);
     assert.deepEqual(await snapshot(),restored);
     await page.locator('#lpTerrainImport').screenshot({path:`../docs/test-results/link-planner-offline-mismatch-${language}.png`});
     await page.getByRole('button',{name:/Cancel import|لغو ورود/}).click();assert.deepEqual(await snapshot(),restored);
     // Recheck endpoint ownership at apply time, not just file selection time.
     await upload(original);await page.locator('input[data-path="b.longitude"]').fill(String(original.config.b.longitude+.01));
     assert.equal(await page.locator('#lpApplyTerrainReport').isDisabled(),true);
     await page.locator('input[data-path="b.longitude"]').fill(String(original.config.b.longitude));
     assert.equal(await page.locator('#lpApplyTerrainReport').isEnabled(),true);
     await page.getByRole('button',{name:/Cancel import|لغو ورود/}).click();
     // Null samples stay unknown, even if a file lies about computed clearance.
     const incomplete=structuredClone(original);incomplete.terrain.samples[1]=null;incomplete.terrain.clearance={status:'clear'};
     await upload(incomplete);await page.locator('#lpApplyTerrainReport').click();
     assert.equal((await report()).terrain.clearance.status,'unavailable');
     assert.equal(await page.locator('[data-line="ground"]').count(),0);
     assert.match(await page.locator('#lpTerrainStatus').textContent(),/missing|موجود نیستند/);
     // Old File.text completion cannot replace a more recently picked file.
     await page.evaluate(()=>{
       const read=File.prototype.text;
       window.restoreTerrainFileReader=()=>{File.prototype.text=read;};
       File.prototype.text=async function(){const content=await read.call(this);if(this.name==='delayed.json')await new Promise(resolve=>{window.releaseTerrainFile=resolve;});return content;};
     });
     await page.locator('#lpTerrainReportFile').setInputFiles({name:'delayed.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(original))});
     await page.waitForFunction(()=>typeof window.releaseTerrainFile==='function');
     const latest=structuredClone(original);latest.terrain.source='Newest offline fixture';latest.terrain.samples=Array(81).fill(210);
     await upload(latest);await page.evaluate(()=>{window.releaseTerrainFile();window.restoreTerrainFileReader();});
     await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
     assert.match(await page.locator('#lpTerrainImportPreview').textContent(),/Newest offline fixture/);
     await page.locator('#lpApplyTerrainReport').click();assert.deepEqual((await report()).terrain.samples,latest.terrain.samples);
     assert.deepEqual(calls,[],'offline preview/apply must not fetch terrain or write/read scenarios');
     track=false;
     // Applying offline samples supersedes an already-running online request.
     let hold;const pending=new Promise(resolve=>{hold=resolve;});
     const pattern='**/api/link-planner/terrain?**',handler=route=>hold(route);
     await page.route(pattern,handler);await page.locator('#lpTerrainButton').click();const route=await pending;
     try{
       await upload(original);await page.locator('#lpApplyTerrainReport').click();const applied=await snapshot();
       const done=page.waitForEvent('requestfinished',req=>req===route.request());
       await route.fulfill({status:200,json:{ok:true,elevations:Array(81).fill(999),missing:0,source:'Obsolete online response'}});await done;
       await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
       assert.deepEqual(await snapshot(),applied);
     }finally{await page.unroute(pattern,handler);}
     // Reopening retains applied data in the live session, but not a stale preview.
     await upload(original);
     await page.locator('button.module-nav-link[data-module-id="reports"]').click();await nav.click();
     assert.equal(await page.locator('#lpApplyTerrainReport').count(),0);
     assert.equal((await report()).terrain.loadedFrom,'report-file');
   }
   assert.deepEqual(await (await context.request.get('/api/link-planner/scenarios')).json(),saved);
 }finally{page.off('request',record);}
}
