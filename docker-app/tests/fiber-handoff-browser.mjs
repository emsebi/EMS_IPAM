import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
const port='18927',base='http://127.0.0.1:'+port,prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:port},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);for(const stream of [runner.stdout,runner.stderr])stream.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});});
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 await page.goto('/');await page.locator('#loginUsername').fill('test-admin');await page.locator('#loginPassword').fill('Test-Password-01');await page.locator('#loginForm [type=submit]').click();await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 const bco=await api('POST','/api/companies',{name:'Handoff peer synthetic'},201);
 const point=code=>({code,name:code,kind:'odc',status:'unknown',location:'',notes:''});
 const a={},b={},path=p=>prefix+'/optical/'+p.id;
 for(const [x,cid,code] of [[a,'test-co','LOCAL-A'],[b,bco.id,'PRIVATE-B']]){
  x.origin=(await api('POST',prefix+'/points?companyId='+cid,point(code+'-ORIGIN'),201)).item;
  x.boundary=(await api('POST',prefix+'/points?companyId='+cid,point('ODC-SAME'),201)).item;
  x.cable=(await api('POST',prefix+'/cables?companyId='+cid,{code,name:code,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]},201)).item;
  await api('POST',prefix+'/routes?companyId='+cid,{code:'R-'+code,name:code,notes:'',allowRepeatedPoints:false,steps:[{pointId:x.origin.id},{pointId:x.boundary.id}],cableIds:[x.cable.id]},201);
  x.panel=await api('POST',path(x.boundary)+'/panels',{code:'P-'+code,name:code,adapters:4,duplex:false},201);
  const e=(await api('GET',path(x.boundary))).ends[0],spec={...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]])),first:1,last:1};
  await api('POST',path(x.boundary)+'/links',{a:spec,b:{panelId:x.panel.id,panelFace:'rear',first:1,last:1}},201);
  await api('PUT',path(x.boundary)+'/adapters/'+x.panel.id,{port:1,connected:true,revision:0,panelRevision:1});
  x.map=(await api('POST',prefix+'/maps?companyId='+cid,{code:'MAP-'+code,name:'Plan '+code,background:dataUrl(fixturePng(800,500))},201)).item;
  x.map=(await api('PUT',prefix+'/maps/'+x.map.id+'/placements',{revision:x.map.revision,placements:[x.origin,x.boundary].map((p,i)=>({pointId:p.id,x:.2+i*.55,y:.4}))})).item;
 }
 // The point connection action is available in the tools, but its actual
 // workspace must occupy the map detail, rather than the narrow tools column.
 const assertWide=async panel=>{
  const dims=await panel.evaluate(el=>({width:el.getBoundingClientRect().width,available:el.closest('.fp-map-optical-workspace').getBoundingClientRect().width,insideTools:!!el.closest('.fp-geo-tools')}));
  assert.equal(dims.insideTools,false);assert.ok(dims.width>=dims.available-2);
  assert.ok(dims.width>=600,JSON.stringify(dims));
 };
 const open=async(target=page,x=a,cid='test-co',p=x.boundary)=>{
  await target.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await target.locator('[data-fp-tab=maps]').click();
  await target.locator('#fpMapsCompany option[value="'+cid+'"]').waitFor({state:'attached'});await target.locator('#fpMapsCompany').selectOption(cid);
  await target.locator('[data-map-id="'+x.map.id+'"]').click();await target.locator('[data-map-point="'+p.id+'"]').click();
  const panel=target.locator('[data-optical-point="'+p.id+'"]');
  await target.locator('[data-open-point-workspace]').click();await expect(panel.locator('[data-fiber-handoffs]')).toBeVisible();await assertWide(panel);return panel;
 };
 // Actual geographic point selection also uses the full-width workspace.
 for(const [i,p] of [a.origin,a.boundary].entries())await api('POST',prefix+'/geographic?companyId=test-co',{pointId:p.id,revision:0,latitude:20+i*.01,longitude:30+i*.01});
 await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();
 await page.locator('#fpGeoCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpGeoCompany').selectOption('test-co');
 await page.frameLocator('.fp-geo-frame').getByRole('button',{name:'ODC-SAME · ODC-SAME'}).click();
 await page.locator('[data-open-point-workspace]').click();
 const geo=page.locator('[data-optical-point="'+a.boundary.id+'"]');await expect(geo.locator('[data-fiber-handoffs]')).toBeVisible();await assertWide(geo);
 await page.frameLocator('.fp-geo-frame').getByRole('button',{name:'LOCAL-A-ORIGIN · LOCAL-A-ORIGIN'}).click();
 await expect(geo).toHaveCount(0);await expect(page.locator('[data-optical-point="'+a.origin.id+'"]')).toHaveCount(1);
 let panel=await open();
 const section=panel.locator('[data-fiber-handoffs]');await section.locator('summary').click();await section.locator('[data-handoff-code-input]').fill('H-01/P01');
 await section.locator('[data-handoff-local-panel]').selectOption(a.panel.id);
 await section.locator('[data-handoff-company] option[value="'+bco.id+'"]').waitFor({state:'attached'});await section.locator('[data-handoff-company]').selectOption(bco.id);
 await section.locator('[data-handoff-point] option[value="'+b.boundary.id+'"]').waitFor({state:'attached'});await section.locator('[data-handoff-point]').selectOption(b.boundary.id);
 await section.locator('[data-handoff-peer-panel] option[value="'+b.panel.id+'"]').waitFor({state:'attached'});await section.locator('[data-handoff-peer-panel]').selectOption(b.panel.id);
 await expect(section.locator('[data-handoff-save]')).toBeEnabled();await section.locator('[data-handoff-save]').click();
 await expect(section.locator('[data-handoff-code="H-01/P01"]')).toBeVisible();let h=(await api('GET',path(a.boundary)+'/handoffs')).items[0];assert.equal(h.canContinue,false);
 await page.screenshot({path:'../docs/test-results/fiber-handoff-registered-fa.png',fullPage:true});
 await section.locator('[data-handoff-allow-local]').check();await section.locator('[data-handoff-allow-peer]').check();await section.locator('[data-handoff-approve]').click();
 await expect(section.locator('[data-handoff-code="H-01/P01"]')).toContainText('ادامه ثبت‌شده و مجاز');
 h=(await api('GET',path(a.boundary)+'/handoffs')).items[0];
 const user=await api('POST','/api/users',{username:'handoff-viewer',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co',bco.id],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});await api('POST','/api/auth/login',{username:'handoff-viewer',password:'ReadOnly-Test-123'},200,viewer.request);
 const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');
 if(await vp.locator('#languageSelect').inputValue()!=='fa')await Promise.all([vp.waitForEvent('load'),vp.locator('#languageSelect').selectOption('fa')]);
 let vpanel=await open(vp,a,'test-co',a.origin);
 await vpanel.getByRole('button',{name:/ردیابی کور انتخابی|Trace selected core/}).click();
 await expect(vpanel.locator('[data-trace-kind=handoff]')).toContainText('ادامه مجاز');
 await expect(vpanel.locator('[data-optical-trace]')).toContainText('PRIVATE-B');
 await vp.screenshot({path:'../docs/test-results/fiber-handoff-authorized-fa.png',fullPage:true});
 await vp.setViewportSize({width:390,height:844});await expect(vpanel.locator('[data-optical-trace]')).toContainText('PRIVATE-B');
 const mobile=await vpanel.locator('[data-optical-trace]').evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,viewport:innerWidth}));
 assert.ok(mobile.width<=mobile.viewport&&mobile.scroll<=mobile.width+2,JSON.stringify(mobile));
 await vp.setViewportSize({width:1440,height:1100});
 // Both companies were authorized. Removing only B must clear the old view,
 // even though A is still accessible. No late response can repopulate it.
 await api('PUT','/api/users/'+user.id,{role:'viewer',active:true,companyIds:['test-co'],moduleIds:['fiber-planner']});
 await expect(vp.locator('#fpAccessChanged')).toBeVisible();await expect(vp.locator('[data-optical-trace]')).toHaveCount(0);
 await vp.locator('#fpAccessReload').click();vpanel=await open(vp,a,'test-co',a.origin);
 await vpanel.getByRole('button',{name:/ردیابی کور انتخابی|Trace selected core/}).click();
 await expect(vpanel.locator('[data-trace-kind=handoff]')).toContainText('ادامه در شرکت دیگر');
 await expect(vpanel.locator('[data-optical-trace]')).not.toContainText('PRIVATE-B');
 await vp.screenshot({path:'../docs/test-results/fiber-handoff-boundary-fa.png',fullPage:true});
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-handoff-browser-result.json',JSON.stringify({status:'passed',checks:['Full-width optical workspace on geographic and image maps; changing points clears prior details; narrow trace has no horizontal overflow','Persian map point: register explicit two-company socket handoff','Separate grants default off, explicit approval','Authorized trace crosses boundary','Revoked peer scope clears previously displayed trace','Retrace stops at neutral boundary without peer metadata'],errors},null,2));
 await viewer.close();
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
