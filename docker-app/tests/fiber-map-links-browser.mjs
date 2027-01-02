import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
const base='http://127.0.0.1:18895',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18895'},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);for(const stream of [runner.stdout,runner.stderr])stream.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});});
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 await api('POST','/api/auth/login',{username:'test-admin',password:'Test-Password-01'});
 const points=[];for(const code of ['CAMPUS-ENTRY','FLOOR-ENTRY','ROOM-ENTRY'])points.push((await api('POST',prefix+'/points?companyId=test-co',{code,name:code+' ورودی',kind:'building',status:'planned',location:'Synthetic location',notes:''},201)).item);
 const maps=[];for(const [i,code] of ['CAMPUS','FLOOR','ROOM'].entries()){
  const m=(await api('POST',prefix+'/maps?companyId=test-co',{code,name:'نقشه '+code,notes:'Fixture navigation only',background:dataUrl(fixturePng(800,500,i))},201)).item;
  maps.push((await api('PUT',prefix+'/maps/'+m.id+'/placements',{revision:m.revision,placements:points.map((p,n)=>({pointId:p.id,x:.2+n*.3,y:.3+i*.15}))})).item);
 }
 const [campus,floor,room]=maps,[a,b,c]=points;
 const cable=(await api('POST',prefix+'/cables?companyId=test-co',{code:'NAV-96',name:'Unchanged cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:Array(8).fill(12)},201)).item;
 const route=(await api('POST',prefix+'/routes?companyId=test-co',{code:'NAV-R',name:'Unchanged route',notes:'',steps:[{pointId:a.id},{pointId:b.id}],cableIds:[cable.id],allowRepeatedPoints:false},201)).item;
 await page.goto('/');const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');await nav.waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 const ready=async(p=page)=>p.waitForFunction(()=>document.querySelector('.fp-map-plane')?.style.transform.includes('scale'));
 async function open(m,point,p=page){await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=maps]').click();await p.locator('#fpMapsCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpMapsCompany').selectOption('test-co');await p.locator('[data-map-id="'+m.id+'"]').click();await ready(p);await p.locator('[data-map-point="'+point.id+'"]').click();await p.locator('#fpMapLinks').waitFor();}
 async function beginLink(target,anchor,name){await page.locator('#fpMapLinkNew').click();await page.locator('#fpMapLinkName').fill(name);await page.locator('#fpMapLinkTarget option[value="'+target.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapLinkTarget').selectOption(target.id);await page.locator('#fpMapLinkAnchor option[value="'+anchor.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapLinkAnchor').selectOption(anchor.id);}
 async function saveLink(){const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/links')&&r.request().method()==='POST'),page.locator('.fp-dialog button[type=submit]').click()]);assert.equal(response.status(),201,await response.text());await page.locator('.fp-dialog').waitFor({state:'detached'});return (await response.json()).item;}
 await open(campus,a);await beginLink(floor,b,'Building entrance');await page.screenshot({path:'../docs/test-results/fiber-map-links-editor-en.png',fullPage:true});
 const first=await saveLink();await page.locator('[data-open-map-link="'+first.id+'"]').waitFor();
 // Saved links survive reload and select the explicit destination anchor, not a coincident point.
 await page.reload();await open(campus,a);await page.locator('[data-open-map-link="'+first.id+'"]').click();await ready();
 await page.locator('[data-map-back="'+campus.id+'"]').waitFor();assert.equal(await page.locator('[data-map-point="'+b.id+'"]').getAttribute('aria-pressed'),'true');
 assert.match(await page.locator('#fpMapPointInfo > strong').innerText(),/FLOOR-ENTRY/);
 await beginLink(room,c,'Floor to room');const second=await saveLink();await page.locator('[data-open-map-link="'+second.id+'"]').click();await ready();
 assert.equal(await page.locator('[data-map-back]').count(),2);assert.equal(await page.locator('[data-map-point="'+c.id+'"]').getAttribute('aria-pressed'),'true');
 await page.screenshot({path:'../docs/test-results/fiber-map-links-path-en.png',fullPage:true});
 await page.locator('[data-map-back="'+floor.id+'"]').focus();await page.keyboard.press('Enter');await ready();
 assert.equal(await page.locator('[data-map-point="'+b.id+'"]').getAttribute('aria-pressed'),'true');assert.equal(await page.locator('[data-map-back]').count(),1);
 // Two entrances between the same maps retain independent anchors.
 await open(campus,b);await beginLink(floor,a,'Second entrance');const alternate=await saveLink();
 await page.locator('[data-open-map-link="'+alternate.id+'"]').click();await ready();assert.equal(await page.locator('[data-map-point="'+a.id+'"]').getAttribute('aria-pressed'),'true');
 // Reject stale destination changes without closing or clearing the review form.
 await open(campus,a);await beginLink(room,b,'Stale draft');
 await api('PUT',prefix+'/maps/'+room.id,{code:room.code,name:'Changed room',notes:room.notes,revision:room.revision});
 await page.locator('.fp-dialog button[type=submit]').click();await page.waitForFunction(()=>document.querySelector('.fp-dialog [role=alert]')?.textContent.includes('Reload both maps'));
 assert.equal(await page.locator('#fpMapLinkName').inputValue(),'Stale draft');await page.getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal((await api('GET',prefix+'/maps/'+room.id+'/links')).items.length,1);
 // An entry anchor cannot disappear under a link; the unsaved position draft can be restored.
 await page.locator('#fpRemovePlacement').click();await page.locator('#fpMapSave').click();await page.waitForFunction(()=>document.querySelector('#fpMapDraftStatus')?.textContent.includes('Remove its map links'));
 page.once('dialog',d=>d.accept());await page.locator('#fpMapRestore').click();await ready();assert.equal((await api('GET',prefix+'/maps/'+campus.id)).item.placements.length,3);
 await page.locator('[data-map-point="'+a.id+'"]').click();
 // Cancelled unlink is read-only; transient failure preserves the link and permits retry.
 page.once('dialog',d=>d.dismiss());await page.locator('[data-remove-map-link="'+first.id+'"]').click();assert.equal((await api('GET',prefix+'/maps/'+campus.id+'/links')).items.length,2);
 const unlinkUrl='**/api/fiber-planner/maps/'+campus.id+'/links/'+first.id;
 await page.route(unlinkUrl,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic retry'})}));page.once('dialog',d=>d.accept());await page.locator('[data-remove-map-link="'+first.id+'"]').click();await page.waitForFunction(()=>document.querySelector('#fpMapLinks [role=status]')?.textContent.includes('Synthetic retry'));assert.equal(await page.locator('[data-open-map-link="'+first.id+'"]').count(),1);await page.unroute(unlinkUrl);
 // Actual FA / dark / narrow UI, with retained navigation and no duplicate physical assets.
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await open(campus,a);await page.locator('[data-open-map-link="'+first.id+'"]').click();await ready();
 await page.screenshot({path:'../docs/test-results/fiber-map-links-fa.png',fullPage:true});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await page.setViewportSize({width:430,height:1000});assert.ok(await page.locator('.fp-shell').evaluate(el=>el.scrollWidth<=el.clientWidth+1));await page.screenshot({path:'../docs/test-results/fiber-map-links-fa-dark-mobile.png',fullPage:true});await page.setViewportSize({width:1440,height:1100});
 assert.deepEqual((await api('GET',prefix+'/routes/'+route.id)).item,route);assert.deepEqual((await api('GET',prefix+'/cables/'+cable.id)).item,cable);assert.deepEqual((await api('GET',prefix+'/maps/'+campus.id)).item,campus);assert.deepEqual((await api('GET',prefix+'/maps/'+floor.id)).item,floor);
 await api('POST','/api/users',{username:'map-link-reader',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);const viewer=await browser.newContext({baseURL:base});await api('POST','/api/auth/login',{username:'map-link-reader',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');await open(campus,a,vp);await vp.locator('[data-open-map-link="'+first.id+'"]').waitFor();assert.equal(await vp.locator('#fpMapLinkNew,[data-remove-map-link]').count(),0);await vp.locator('[data-open-map-link="'+first.id+'"]').click();await ready(vp);assert.equal(await vp.locator('[data-map-point="'+b.id+'"]').getAttribute('aria-pressed'),'true');await api('DELETE',prefix+'/maps/'+campus.id+'/links/'+first.id,{revision:1},403,viewer.request);await viewer.close();
 // Delayed link reads are discarded after the selected company is cleared.
 await open(campus,a);await page.locator('[data-open-map-link="'+first.id+'"]').waitFor();let release,signal;const held=new Promise(r=>signal=r),linkUrl='**/api/fiber-planner/maps/'+campus.id+'/links';
 await page.route(linkUrl,async handler=>{const response=await handler.fetch();const data=await response.json();data.items[0].name='LATE-PRIVATE-LINK';release=()=>handler.fulfill({response,json:data});signal();});
 await page.locator('#fpMapLinksRefresh').click();await held;await page.locator('#fpMapsCompany').selectOption('');await release();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await page.locator('#fpMapLinks').count(),0);assert.doesNotMatch(await page.locator('body').innerText(),/LATE-PRIVATE-LINK/);await page.unroute(linkUrl);
 await open(campus,a);page.once('dialog',d=>d.accept());await page.locator('[data-remove-map-link="'+first.id+'"]').click();await page.locator('[data-open-map-link="'+first.id+'"]').waitFor({state:'detached'});assert.equal((await api('GET',prefix+'/maps/'+campus.id+'/links')).items.length,1);
 assert.deepEqual((await api('GET',prefix+'/maps/'+floor.id)).item,floor);assert.deepEqual((await api('GET',prefix+'/routes/'+route.id)).item,route);assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-map-links-browser-result.json',JSON.stringify({status:'passed',checks:['Create named links between explicit saved anchors','Reload retains links and selects the correct destination point','Three-map breadcrumb and keyboard return preserve navigation context','Multiple entrances retain distinct point identities','Stale map revision preserves review form without a partial link','Used anchor removal rejects and permits explicit draft restore','Unlink cancel/error/retry retains physical maps, points, routes and cables','Persian/English and narrow dark UI','Viewer can navigate but cannot create or remove links','Late link response cannot leak the previous company'],errors},null,2));
 console.log('PASS Fiber map links: saved anchors, three-map navigation, scoped access and guarded deletion');
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
