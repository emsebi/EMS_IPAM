import assert from 'node:assert/strict';

// Hold actual browser HTTP responses; do not mock the planner or its state.
export async function assertTerrainRequestOwnership({page,context,nav,downloadReport}) {
 const pattern='**/api/link-planner/terrain?**',pending=new Set(),writes=[];
 let nextRoute;
 const handler=route=>{pending.add(route);assert.ok(nextRoute,'terrain must be requested explicitly');const resolve=nextRoute;nextRoute=null;resolve(route);};
 const record=request=>{if(request.url().includes('/api/link-planner/')&&request.method()!=='GET')writes.push(request.url());};
 const saved=await (await context.request.get('/api/link-planner/scenarios')).json();
 const scenario=saved.items.find(item=>item.name==='Published RF reference');assert.ok(scenario);
 const button=()=>page.locator('#lpTerrainButton');
 const status=()=>page.locator('#lpTerrainStatus');
 const report=async()=>JSON.parse((await downloadReport(/Download calculation report|دریافت گزارش محاسبات/)).body);
 const reload=async()=>{
   await page.waitForFunction(id=>Array.from(document.querySelectorAll('#lpScenarioSelect option')).some(o=>o.value===id),scenario.id);
   await page.locator('#lpScenarioSelect').selectOption(scenario.id);
   const previous=await button().elementHandle();
   await page.locator('.lp-card').last().getByRole('button',{name:/^(Load|بازکردن)$/}).click();
   await page.waitForFunction(node=>!node.isConnected,previous);await previous.dispose();
   assert.equal(await button().isDisabled(),false);
 };
 const begin=async()=>{
   assert.equal(await button().isDisabled(),false,'the current path must allow an explicit request');
   const routed=new Promise(resolve=>{nextRoute=resolve;});
   await button().click();const route=await routed;
   assert.equal(await button().isDisabled(),true);return route;
 };
 const finish=async(route,height,source)=>{
   const finished=page.waitForEvent('requestfinished',request=>request===route.request());
   await route.fulfill(height===null?{status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:source})}:
     {status:200,contentType:'application/json',body:JSON.stringify({ok:true,dataset:'synthetic-race-fixture',sampleCount:81,missing:0,
       source,retrievedAt:'2026-01-01T00:00:00Z',elevations:Array(81).fill(height)})});
   pending.delete(route);await finished;
   // Let response JSON handling and the map's postMessage render complete.
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 };
 const noTerrain=async()=>{
   assert.equal((await report()).terrain,null);
   assert.equal(await page.locator('[data-line="ground"]').count(),0);
   await page.waitForFunction(()=>!document.getElementById('lpMap')?.contentDocument?.querySelector('[data-profile="terrain-ribbon"]'));
 };
 const hasTerrain=async(height,source)=>{
   await page.waitForFunction(h=>document.querySelector('.lp-terrain-metrics')?.textContent.includes(h+'.0'),height);
   const result=await report();assert.equal(result.terrain.source,source);
   assert.ok(result.terrain.samples.every(n=>n===height));
   assert.equal(result.terrain.clearance.samples[0].groundM,height);
   assert.equal(await button().isDisabled(),false);
   await page.frameLocator('#lpMap').locator('[data-profile="terrain-ribbon"]').waitFor({state:'attached'});
   return result;
 };
 await page.route(pattern,handler);page.on('request',record);
 try{
   for(const language of ['en','fa']){
     if(await page.locator('#languageSelect').inputValue()!==language){
       await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);
       await nav.click();await page.locator('.lp-header h1').waitFor();
     }
     await reload();await noTerrain();
     const longitude=page.locator('input[data-path="b.longitude"]');
     const original=Number(await longitude.inputValue());
     // Newer success wins even when the previous route responds afterwards.
     const old=await begin();await longitude.fill(String(original+.001));
     assert.doesNotMatch(await status().textContent(),/Loading|در حال دریافت/);
     const fresh=await begin();await finish(fresh,200,'current-'+language);
     const expected=await hasTerrain(200,'current-'+language);
     await finish(old,900,'obsolete-success');
     const after=await hasTerrain(200,'current-'+language);
     assert.deepEqual(after.terrain,expected.terrain);
     assert.equal(after.config.b.longitude,original+.001);
     // Obsolete catch/finally must not unlock a newer in-flight request.
     const oldError=await begin();await longitude.fill(String(original+.002));
     const waiting=await begin();await finish(oldError,null,'obsolete-error');
     assert.equal(await button().isDisabled(),true);
     assert.match(await status().textContent(),/Loading|در حال دریافت/);
     await noTerrain();
     await page.locator('.lp-map-card').screenshot({path:`../docs/test-results/link-planner-terrain-pending-${language}.png`});
     await finish(waiting,300,'newer-'+language);await hasTerrain(300,'newer-'+language);
     // A late failure cannot erase a successfully loaded newer profile.
     const lateError=await begin();await longitude.fill(String(original+.003));
     const newest=await begin();await finish(newest,400,'newest-'+language);
     await hasTerrain(400,'newest-'+language);await finish(lateError,null,'late-failure');
     await hasTerrain(400,'newest-'+language);assert.doesNotMatch(await status().textContent(),/late-failure/);
     // Returning to identical coordinates is a new intent, not the old request.
     await reload();const roundTrip=await begin();
     await longitude.fill(String(original+.004));await longitude.fill(String(original));
     await finish(roundTrip,900,'round-trip-obsolete');await noTerrain();
     assert.equal(await button().isDisabled(),false);
     // Loading a scenario with the same coordinates still invalidates terrain.
     const beforeLoad=await begin();await reload();
     await finish(beforeLoad,900,'pre-scenario');await noTerrain();
     // Leaving and reopening the module cannot attach an earlier response.
     const beforeReopen=await begin();
     await page.locator('button.module-nav-link[data-module-id="reports"]').click();
     await page.locator('.lp-header').waitFor({state:'detached'});
     await nav.click();await page.locator('.lp-header h1').waitFor();
     await finish(beforeReopen,900,'pre-reopen');await noTerrain();
     // Map-picked coordinates invalidate a pending request just like typed ones.
     await page.getByRole('button',{name:/Go to site B|برو به سایت B/}).click();
     await page.locator('.lp-pick[data-site="b"]').click();
     const mapLongitude=await longitude.inputValue(),beforePick=await begin();
     await page.frameLocator('#lpMap').locator('#map').click({position:{x:200,y:210}});
     await page.waitForFunction(value=>document.querySelector('input[data-path="b.longitude"]').value!==value,mapLongitude);
     assert.equal(await button().isDisabled(),false);
     await finish(beforePick,900,'pre-map-pick');await noTerrain();await reload();
     // Height/RF edits do not change the terrain path; use their latest values.
     const heightEdit=await begin();await page.locator('input[data-path="siteA.tower"]').fill('35');
     assert.equal(await button().isDisabled(),true);
     await finish(heightEdit,500,'height-edit-'+language);
     const heightResult=await hasTerrain(500,'height-edit-'+language);
     assert.equal(heightResult.config.siteA.tower,35);
     assert.equal(heightResult.terrain.clearance.endpointAmslM,500+35+heightResult.config.siteA.building+heightResult.config.siteA.mount);
     // Current errors remain visible, and an explicit retry can recover.
     const failure=await begin();await finish(failure,null,'current-terrain-failure');
     assert.match(await status().textContent(),/current-terrain-failure/);await noTerrain();
     const recovery=await begin();await finish(recovery,600,'recovered-'+language);
     await hasTerrain(600,'recovered-'+language);
     const frequency=page.locator('input[data-path="frequencyGHz"]'),originalFrequency=await frequency.inputValue();
     await frequency.fill('0');
     assert.match(await status().textContent(),/invalid|نامعتبر/);
     assert.equal(await page.locator('[data-line="ground"]').count(),0);
     await frequency.fill(originalFrequency);await hasTerrain(600,'recovered-'+language);
     const html=(await downloadReport(/Printable report|گزارش چاپی/)).body;
     assert.ok(html.includes('recovered-'+language));assert.doesNotMatch(html,/obsolete-success|pre-scenario|pre-reopen|round-trip-obsolete/);
     await page.locator('.lp-summary').screenshot({path:`../docs/test-results/link-planner-terrain-current-${language}.png`});
   }
   assert.deepEqual(writes,[],'request races must not save or change a scenario');
   assert.deepEqual(await (await context.request.get('/api/link-planner/scenarios')).json(),saved);
 }finally{
   page.off('request',record);
   await Promise.allSettled([...pending].map(route=>route.abort()));
   await page.unroute(pattern,handler);
 }
}
