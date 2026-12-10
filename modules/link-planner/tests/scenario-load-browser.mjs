import assert from 'node:assert/strict';

// Fetch actual saved scenarios from the isolated server, then control delivery
// order in the browser. No planner state or successful response is fabricated.
export async function assertScenarioLoadOwnership({page,context,nav,downloadReport}) {
 const saved=await (await context.request.get('/api/link-planner/scenarios')).json();
 const a=saved.items.find(s=>s.name==='Fixture hill path'),b=saved.items.find(s=>s.name==='Published RF reference');
 assert.ok(a&&b);
 const pattern='**/api/link-planner/scenarios/*',pending=new Set(),writes=[];
 let nextRoute;
 const handler=async route=>{
   if(!nextRoute)return route.continue();
   const resolve=nextRoute;nextRoute=null;pending.add(route);
   const response=await route.fetch();assert.equal(response.status(),200);
   resolve({route,response});
 };
 const record=req=>{if(req.url().includes('/api/link-planner/')&&req.method()!=='GET')writes.push(req.url());};
 const button=()=>page.locator('.lp-card').last().getByRole('button',{name:/^(Load|بازکردن)$/});
 const status=()=>page.locator('#lpScenarioLoadStatus');
 const report=async()=>JSON.parse((await downloadReport(/Download calculation report|دریافت گزارش محاسبات/)).body);
 const snapshot=async()=>{const r=await report();return {name:r.name,config:r.config,budget:r.budget,rfReference:r.rfReference,terrain:r.terrain};};
 const reload=async scenario=>{
   await page.waitForFunction(id=>Array.from(document.querySelectorAll('#lpScenarioSelect option')).some(o=>o.value===id),scenario.id);
   await page.locator('#lpScenarioSelect').selectOption(scenario.id);
   const old=await page.locator('#lpScenarioSelect').elementHandle();
   await button().click();await page.waitForFunction(node=>!node.isConnected,old);await old.dispose();
   assert.equal(await page.locator('#lpScenarioSelect').inputValue(),scenario.id);
 };
 const begin=async scenario=>{
   await page.locator('#lpScenarioSelect').selectOption(scenario.id);
   const routed=new Promise(resolve=>{nextRoute=resolve;});
   await button().click();const request=await routed;
   assert.equal(await status().getAttribute('data-state'),'loading');return request;
 };
 const finish=async({route,response},error=null,invalid=false)=>{
   const finished=page.waitForEvent('requestfinished',req=>req===route.request());
   if(error)await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error})});
   else if(invalid){const body=await response.json();body.item.config.a.latitude=null;await route.fulfill({response,json:body});}
   else await route.fulfill({response});
   pending.delete(route);await finished;
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 };
 await page.route(pattern,handler);page.on('request',record);
 try{
   for(const language of ['en','fa']){
     if(await page.locator('#languageSelect').inputValue()!==language){
       await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);
       await nav.click();await page.locator('.lp-header h1').waitFor();
     }
     await reload(b);
     // Newer success wins even after the older real response arrives.
     const old=await begin(a),latest=await begin(b);
     await finish(latest);const expected=await snapshot();
     assert.deepEqual(expected.config,b.config);assert.equal(expected.name,b.name);
     await finish(old);assert.deepEqual(await snapshot(),expected);
     assert.equal(await page.locator('#lpScenarioSelect').inputValue(),b.id);
     // An obsolete failure cannot release a newer pending load or show a toast.
     const oldFailure=await begin(a),waiting=await begin(b);
     await finish(oldFailure,'obsolete-scenario-error');
     assert.equal(await status().getAttribute('data-state'),'loading');
     assert.doesNotMatch(await page.locator('body').textContent(),/obsolete-scenario-error/);
     await page.locator('.lp-card').last().screenshot({path:`../docs/test-results/link-planner-scenario-pending-${language}.png`});
     await finish(waiting);assert.deepEqual(await snapshot(),expected);
     const lateFailure=await begin(a),newer=await begin(b);
     await finish(newer);await finish(lateFailure,'late-scenario-error');
     assert.deepEqual(await snapshot(),expected);assert.equal(await status().getAttribute('data-state'),'idle');
     assert.doesNotMatch(await page.locator('body').textContent(),/late-scenario-error/);

     // Coordinate, RF and name edits express a new intent without a new load.
     for(const [selector,value] of [['input[data-path="b.longitude"]',String(b.config.b.longitude+.001)],['input[data-path="txDbm"]','14'],['#lpScenarioName','Unsaved '+language]]){
       const request=await begin(a);await page.locator(selector).fill(value);
       const edited=await snapshot();assert.equal(await status().getAttribute('data-state'),'idle');
       await finish(request);assert.deepEqual(await snapshot(),edited);
     }
     const roundTrip=await begin(a),tower=page.locator('input[data-path="siteA.tower"]'),value=await tower.inputValue();
     await tower.fill('36');await tower.fill(value);const unchanged=await snapshot();
     await finish(roundTrip);assert.deepEqual(await snapshot(),unchanged);
     // Choosing away and back without loading must not revive the first load.
     const selectedAgain=await begin(a);
     await page.locator('#lpScenarioSelect').selectOption(b.id);await page.locator('#lpScenarioSelect').selectOption(a.id);
     await finish(selectedAgain);assert.deepEqual(await snapshot(),unchanged);

     const beforeReopen=await begin(a);
     await page.locator('button.module-nav-link[data-module-id="reports"]').click();
     await page.locator('.lp-header').waitFor({state:'detached'});await nav.click();await page.locator('.lp-header h1').waitFor();
     const reopened=await snapshot();await finish(beforeReopen);assert.deepEqual(await snapshot(),reopened);
     await reload(b);
     await page.getByRole('button',{name:/Go to site B|برو به سایت B/}).click();
     await page.locator('.lp-pick[data-site="b"]').click();
     const longitude=await page.locator('input[data-path="b.longitude"]').inputValue(),beforePick=await begin(a);
     await page.frameLocator('#lpMap').locator('#map').click({position:{x:200,y:210}});
     await page.waitForFunction(v=>document.querySelector('input[data-path="b.longitude"]').value!==v,longitude);
     const picked=await snapshot();await finish(beforePick);assert.deepEqual(await snapshot(),picked);

     // A failed/malformed *current* load keeps the complete current plan,
     // including a completed terrain profile and its JSON/printable report.
     await reload(b);await page.locator('#lpTerrainButton').click();
     // A flat elevation path has a zero-height SVG box even when painted.
     await page.locator('[data-line="ground"]').waitFor({state:'attached'});
     await page.locator('.lp-terrain-profile-header h4').waitFor({state:'visible'});
     const withTerrain=await snapshot();assert.ok(withTerrain.terrain?.samples.length);
     const failure=await begin(a);assert.deepEqual(await snapshot(),withTerrain);
     await finish(failure,'current-scenario-failure');
     assert.equal(await status().getAttribute('data-state'),'error');
     assert.match(await status().textContent(),/current-scenario-failure/);
     assert.deepEqual(await snapshot(),withTerrain);
     await page.locator('.lp-card').last().screenshot({path:`../docs/test-results/link-planner-scenario-error-${language}.png`});
     const malformed=await begin(a);await finish(malformed,null,true);
     assert.equal(await status().getAttribute('data-state'),'error');assert.deepEqual(await snapshot(),withTerrain);
     const html=(await downloadReport(/Printable report|گزارش چاپی/)).body;
     assert.ok(html.includes(b.name));assert.ok(html.includes(withTerrain.terrain.source));
     // Explicit retry is still usable and only successful loading clears terrain.
     const recovery=await begin(a);await finish(recovery);
     const loaded=await snapshot();assert.deepEqual(loaded.config,a.config);assert.equal(loaded.name,a.name);assert.equal(loaded.terrain,null);
     assert.equal(await page.locator('#lpScenarioSelect').inputValue(),a.id);
     assert.equal(await status().getAttribute('data-state'),'idle');
   }
   assert.deepEqual(writes,[],'loading races must never save/delete scenarios');
   assert.deepEqual(await (await context.request.get('/api/link-planner/scenarios')).json(),saved);
 }finally{
   page.off('request',record);await Promise.allSettled([...pending].map(route=>route.abort()));
   await page.unroute(pattern,handler);
 }
}
