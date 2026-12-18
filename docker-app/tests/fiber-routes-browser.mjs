import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const port='18890',base='http://127.0.0.1:'+port;
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:port},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);
  for(const s of [runner.stdout,runner.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});
 });
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1360,height:1000}}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{
  const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();
 };
 const prefix='/api/fiber-planner',save=()=>page.locator('.fp-plant-dialog button[type=submit]');
 // Plain point/route labels must use the card width, not the cable swatch column.
 const compactList=async()=>assert.ok(await page.locator('[data-plant-id]').evaluateAll(nodes=>nodes.length>0&&nodes.every(node=>{
  const range=document.createRange();range.selectNodeContents(node);
  return range.getClientRects().length<=2&&node.getBoundingClientRect().height<=85;
 })),'Short point/route labels must remain readable within two lines');
 const meta=item=>({code:item.code,name:item.name,notes:item.notes,revision:item.revision,allowRepeatedPoints:item.allowRepeatedPoints,steps:item.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:item.cables.map(c=>c.id)});
 await context.route('https://tile.openstreetmap.org/**',r=>r.fulfill({status:200,contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhYQAAAAASUVORK5CYII=','base64')}));
 await page.goto('/');await page.locator('#loginUsername').fill('test-admin');await page.locator('#loginPassword').fill('Test-Password-01');await page.locator('#loginForm [type=submit]').click();
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');await nav.waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 await nav.click();await page.locator('#fpGeoCompany').waitFor();assert.equal(await page.locator('.fp-geo-frame').count(),1);await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');
 async function createPoint(code,kind){
  await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill(code);await page.locator('#fpPlantName').fill('Location '+code);await page.locator('#fpPlantKind').selectOption(kind);await page.locator('#fpPlantLocation').fill('Synthetic campus');
  await save().click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});await page.locator('#fpPlantDetails h3').filter({hasText:code}).waitFor();
  return (await api('GET',prefix+'/points?companyId=test-co&q='+code)).items[0];
 }
 const a=await createPoint('P-A','manhole'),b=await createPoint('P-B','closure'),c=await createPoint('P-C','building');
 await page.locator('#fpPlantFilter').selectOption('closure');await page.locator('.fp-shell > form button[type=submit]').click();
 await page.waitForFunction(()=>document.querySelectorAll('[data-plant-id]').length===1);assert.match(await page.locator('[data-plant-id]').innerText(),/P-B/);
 await compactList();
 const cables=[];for(const code of ['F-A','F-B'])cables.push((await api('POST',prefix+'/cables?companyId=test-co',{code,name:'Cable '+code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(8).fill(12)},201)).item);
 const cableBefore=await api('GET',prefix+'/cables?companyId=test-co');
 await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});
 await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('R-01');await page.locator('#fpPlantName').fill('Campus route');
 await page.locator('#fpPointFilter').selectOption('manhole');await page.locator('#fpFindPoints').click();
 await page.waitForFunction(()=>document.querySelectorAll('[data-add-point]').length===1);assert.equal(await page.locator('[data-add-point]').getAttribute('data-add-point'),a.id);
 await page.locator('#fpPointFilter').selectOption('');await page.locator('#fpFindPoints').click();
 for(const p of [a,b,c])await page.locator('[data-add-point="'+p.id+'"]').click();
 await page.getByRole('button',{name:'Move up P-C',exact:true}).click();
 const order=()=>page.locator('#fpRouteSteps [data-point-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.pointId));
 assert.deepEqual(await order(),[a.id,c.id,b.id]);
 await page.locator('#fpRouteSteps [data-point-id="'+b.id+'"]').dragTo(page.locator('#fpRouteSteps [data-point-id="'+a.id+'"]'));
 assert.deepEqual(await order(),[b.id,a.id,c.id]);
 const afterA=await page.locator('#fpRouteSteps [data-point-id="'+a.id+'"]').getAttribute('data-route-step');
 await page.locator('#fpInsertAfter').selectOption(afterA);await page.locator('[data-add-point="'+b.id+'"]').click();
 assert.deepEqual(await order(),[b.id,a.id,b.id,c.id]);await save().click();
 assert.match(await page.locator('.fp-plant-dialog [role=alert]').innerText(),/intentional repeated/);assert.equal((await api('GET',prefix+'/routes?companyId=test-co')).items.length,0);
 await page.locator('#fpRouteSteps li').nth(2).getByRole('button',{name:'Remove P-B',exact:true}).click();
 for(const cable of cables)await page.locator('[data-add-cable="'+cable.id+'"]').click();
 assert.equal(await page.locator('[data-chosen-cable]').count(),2);await page.locator('.fp-plant-dialog').evaluate(el=>{el.scrollTop=0;});
 await page.screenshot({path:'../docs/test-results/fiber-routes-editor-en.png',fullPage:true});
 await save().click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
 await page.locator('#fpSavedSteps li').nth(2).waitFor();let route=(await api('GET',prefix+'/routes?companyId=test-co')).items[0];route=(await api('GET',prefix+'/routes/'+route.id)).item;
 assert.deepEqual(route.steps.map(s=>s.pointId),[b.id,a.id,c.id]);assert.equal(route.cables.length,2);
 await compactList();await page.screenshot({path:'../docs/test-results/fiber-routes-en.png',fullPage:true});
 // The same physical point is referenced by two routes and renamed once.
 await api('POST',prefix+'/routes?companyId=test-co',{code:'R-02',name:'Shared branch',notes:'',steps:[{pointId:b.id},{pointId:c.id}],cableIds:[],allowRepeatedPoints:false},201);
 await page.locator('[data-fp-tab=points]').click();await page.locator('[data-plant-id="'+b.id+'"]').click();await page.locator('#fpPlantEdit').click();
 await page.locator('#fpPlantName').fill('Shared closure');await save().click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
 await page.locator('[data-point-route="'+route.id+'"]').click();await page.locator('#fpSavedSteps li').nth(2).waitFor();assert.match(await page.locator('#fpSavedSteps').innerText(),/Shared closure/);
 assert.equal((await api('GET',prefix+'/points?companyId=test-co')).items.length,3);
 // Cancel/undo are local; a saved reorder keeps all occurrence and cable IDs.
 await page.locator('#fpPlantEdit').click();await page.getByRole('button',{name:'Move down P-B',exact:true}).click();
 await page.getByRole('button',{name:'Restore saved selection and order',exact:true}).click();assert.deepEqual(await order(),[b.id,a.id,c.id]);
 await page.getByRole('button',{name:'Move down P-B',exact:true}).click();await save().click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
 let current=(await api('GET',prefix+'/routes/'+route.id)).item;assert.deepEqual(current.steps.map(s=>s.id),[route.steps[1].id,route.steps[0].id,route.steps[2].id]);
 assert.deepEqual(await api('GET',prefix+'/cables?companyId=test-co'),cableBefore);
 await page.locator('#fpPlantEdit').click();await api('PUT',prefix+'/routes/'+route.id,{...meta(current),name:'Concurrent route'});
 await page.locator('#fpPlantName').fill('Stale route');await save().click();await page.waitForFunction(()=>document.querySelector('.fp-plant-dialog [role=alert]')?.textContent.includes('Reload'));
 assert.equal((await api('GET',prefix+'/routes/'+route.id)).item.name,'Concurrent route');await page.getByRole('button',{name:'Cancel',exact:true}).click();
 // A referenced point cannot be deleted; cancelling the guarded operation preserves it.
 await page.locator('[data-fp-tab=points]').click();await page.locator('[data-plant-id="'+b.id+'"]').click();await page.locator('#fpPlantDelete').click();await page.getByRole('button',{name:'Confirm delete',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('.fp-plant-dialog [role=alert]')?.textContent.includes('in use'));await page.getByRole('button',{name:'Cancel',exact:true}).click();
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await nav.click();await page.locator('[data-fp-tab=routes]').click();
 await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');await page.locator('[data-plant-id="'+route.id+'"]').click();
 await page.locator('#fpSavedSteps li').nth(2).waitFor();assert.match(await page.locator('#fpPlantDetails').innerText(),/نقاط مشترک به‌ترتیب/);
 await compactList();await page.screenshot({path:'../docs/test-results/fiber-routes-fa.png',fullPage:true});
 await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await page.setViewportSize({width:430,height:920});
 assert.ok(await page.locator('.fp-shell').evaluate(el=>el.scrollWidth<=el.clientWidth+1));await compactList();await page.screenshot({path:'../docs/test-results/fiber-routes-fa-dark-mobile.png',fullPage:true});await page.setViewportSize({width:1360,height:1000});
 // Scope changes invalidate a delayed detail response, including names and cable references.
 const other=await api('POST','/api/companies',{name:'Private route company'},201);
 await page.reload();await nav.click();await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');
 let release,readyResolve;const ready=new Promise(r=>{readyResolve=r;});
 await page.route('**/api/fiber-planner/routes/'+route.id,async handler=>{const response=await handler.fetch();release=()=>handler.fulfill({response});readyResolve();});
 await page.locator('[data-plant-id="'+route.id+'"]').click();await ready;await page.locator('#fpPlantCompany').selectOption(other.id);await release();
 await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await page.locator('#fpPlantDetails').innerText(),'');assert.equal(await page.locator('[data-route-cable]').count(),0);
 await page.unroute('**/api/fiber-planner/routes/'+route.id);
 await api('POST','/api/users',{username:'route-reader',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base});await api('POST','/api/auth/login',{username:'route-reader',password:'ReadOnly-Test-123'},200,viewer.request);
 const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');await vp.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await vp.locator('[data-fp-tab=routes]').click();
 await vp.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});assert.equal(await vp.locator('#fpPlantCompany option').count(),2);
 await vp.locator('#fpPlantCompany').selectOption('test-co');await vp.locator('[data-plant-id="'+route.id+'"]').click();await vp.locator('#fpSavedSteps').waitFor();
 assert.equal(await vp.locator('#fpPlantEdit, #fpPlantDelete').count(),0);assert.equal(await vp.locator('#fpPlantNew').isDisabled(),true);
 await api('GET',prefix+'/routes?companyId='+other.id,null,404,viewer.request);await api('PUT',prefix+'/routes/'+route.id,meta(current),403,viewer.request);
 // Real map-first browser flow, using fixture coordinates and intercepted tiles only.
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 for(const [i,p] of [a,b,c].entries())await api('POST',prefix+'/geographic?companyId=test-co',{pointId:p.id,revision:0,latitude:35.7+i*.001,longitude:51.4+i*.002},200);
 await nav.click();await page.locator('#fpGeoCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpGeoCompany').selectOption('test-co');
 const frame=page.frameLocator('.fp-geo-frame');const pin=code=>frame.getByRole('button',{name:new RegExp('^'+code+' · ')});
 await page.locator('#fpGeoFrameStatus').waitFor({state:'hidden'});
 await page.locator('#fpGeoCablePicker option[value="'+cables[0].id+'"]').waitFor({state:'attached'});
 await page.locator('#fpGeoCablePicker').selectOption(cables[0].id);
 await page.getByRole('button',{name:'Draw route',exact:true}).click();
 // Click the actual saved map markers, not a mocked parent postMessage.
 for(const code of ['P-A','P-B','P-C'])await pin(code).click();
 const draft=page.locator('#fpGeoDraftRows li');
 await draft.nth(2).waitFor();
 assert.deepEqual(await draft.evaluateAll(n=>n.map(x=>x.dataset.geoDraftPoint)),[a.id,b.id,c.id]);
 await page.getByRole('button',{name:'Move up 3',exact:true}).click();
 assert.deepEqual(await draft.evaluateAll(n=>n.map(x=>x.dataset.geoDraftPoint)),[a.id,c.id,b.id]);
 await page.getByRole('button',{name:'Remove point 3',exact:true}).click();
 await draft.nth(1).locator('select').selectOption(b.id);
 await pin('P-C').click();await draft.nth(2).waitFor();
 assert.deepEqual(await draft.evaluateAll(n=>n.map(x=>x.dataset.geoDraftPoint)),[a.id,b.id,c.id]);
 await page.getByPlaceholder('Route code',{exact:true}).fill('MAP-R');await page.getByPlaceholder('Route name',{exact:true}).fill('Map route fixture');
 await page.screenshot({path:'../docs/test-results/fiber-routes-geographic-draft.png',fullPage:true});
 const [geoSaved]=await Promise.all([page.waitForResponse(r=>r.url().includes('/api/fiber-planner/routes?')&&r.request().method()==='POST'),page.locator('#fpGeoSaveRoute').click()]);
 assert.equal(geoSaved.status(),201,await geoSaved.text());const savedRoute=(await geoSaved.json()).item;
 assert.deepEqual(savedRoute.steps.map(x=>x.pointId),[a.id,b.id,c.id]);assert.deepEqual(savedRoute.cables.map(x=>x.id),[cables[0].id]);
 await page.waitForFunction(()=>document.querySelector('#fpGeoDraftRows')?.children.length===0);
 await pin('P-A').click();await page.locator('#fpGeoEditPoint').click();
 await page.locator('.fp-dialog').getByLabel('Name',{exact:true}).fill('Renamed on map');await page.locator('.fp-dialog button[type=submit]').click();await page.locator('.fp-dialog').waitFor({state:'detached'});
 assert.equal((await api('GET',prefix+'/points/'+a.id)).item.name,'Renamed on map');
 await page.locator('#fpGeoDeletePoint').waitFor();page.once('dialog',d=>d.accept());await page.locator('#fpGeoDeletePoint').click();
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('.fp-geo-tools [role=status]')).some(n=>n.textContent.includes('in use')));
 assert.equal((await api('GET',prefix+'/points/'+a.id)).item.name,'Renamed on map');
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-routes-browser-result.json',JSON.stringify({status:'passed',checks:['Create canonical points, type filtering and reuse','Route builder inserts, drags and keyboard-reorders points; unconfirmed repeats rejected without writes','Two existing cables share one persisted route without changed cable data','One point rename appears on both referencing routes','Undo and persisted reorder preserve occurrence IDs','Stale route write and referenced-point deletion rejected','Persian/English, existing dark theme and narrow layout','Late detail cannot expose previous company data','Module-only viewer and cross-company/write denial','Map-first entry, cable selection, actual map clicks, row reorder/replace/remove, persisted route, direct point edit and guarded delete'],errors},null,2));
 console.log('PASS Fiber routes UI: shared points, ordered routes, cable reuse, conflicts and scoped reads');await viewer.close();
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
