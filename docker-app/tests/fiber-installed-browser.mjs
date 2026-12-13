// Actual VM panel, GET/read-only UI except normal login/logout. Never save a
// Fiber record or call another module's API. Credentials stay in this process.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

const output=process.env.FIBER_EVIDENCE;
assert.ok(output,'Evidence directory is required');
const source=process.env.FIBER_SOURCE_SHA;
assert.match(source||'',/^[a-f0-9]{40}$/,'Reviewed source SHA is required');
const inspect=JSON.parse(execFileSync('docker',['inspect','ems-ipam-app-1'],{encoding:'utf8'}))[0];
const env=Object.fromEntries(inspect.Config.Env.map(v=>{const i=v.indexOf('=');return [v.slice(0,i),v.slice(i+1)];}));
const base='http://127.0.0.1:8888';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1040}});
const page=await context.newPage(),errors=[],writes=[];
page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/**',route=>{
 const r=route.request(),pathname=new URL(r.url()).pathname;
 if(!['GET','HEAD'].includes(r.method())&&!['/api/auth/login','/api/auth/logout'].includes(pathname)){
  writes.push(r.method());return route.abort();
 }
 return route.continue();
});
const masks=()=>['#companySelect','#spaceSelect','#loggedInUserName','#fpCompany','#fpMapsCompany','#fpPlantCompany','.fp-cable strong','.fp-cable > span:not([aria-hidden])','.fp-detail h3','.fp-notes','#fpCablePhysicalRoutes button','[data-map-id]'].map(s=>page.locator(s));
const nav=()=>page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
await mkdir(output,{recursive:true});
let stage='login',loggedIn=false,screenshots=0,savedTableChecks=0;
try{
 await page.goto('/');
 await page.locator('#loginUsername').fill(env.EMS_ADMIN_USERNAME);
 await page.locator('#loginPassword').fill(env.EMS_ADMIN_PASSWORD);
 await page.locator('#loginForm [type=submit]').click();
 await nav().waitFor();
 loggedIn=true;
 stage='module-version';
 const catalog=await (await context.request.get('/api/modules')).json();
 assert.equal(catalog.modules.find(m=>m.id==='fiber-planner')?.version,'0.5.3-lab.10');
 for(const lang of ['fa','en']){
  stage=lang+'-cables';
  if(await page.locator('#languageSelect').inputValue()!==lang){
   await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(lang)]);
   await nav().waitFor();
  }
  await nav().click();
  await page.locator('#fpCompany').waitFor();
  await page.waitForFunction(()=>document.querySelector('#fpCompany').options.length>1);
  const first=await page.locator('#fpCompany option').evaluateAll(nodes=>nodes.find(n=>n.value)?.value);
  assert.ok(first,'Existing company is needed for read-only module check');
  await page.locator('#fpCompany').selectOption(first);
  await page.waitForFunction(()=>!document.querySelector('#fpNew').disabled);
  await page.screenshot({path:path.join(output,'fiber-installed-'+lang+'.png'),fullPage:true,mask:masks()});screenshots++;
  const saved=await (await context.request.get('/api/fiber-planner/cables?'+new URLSearchParams({companyId:first}))).json();
  const optical=saved.items.find(c=>Array.isArray(c.profile?.tubes)&&c.profile.tubes.length);
  if(optical){
   stage=lang+'-saved-tube-table';
   const selectedIndex=await page.locator('[data-cable-id]').evaluateAll((buttons,id)=>buttons.findIndex(b=>b.dataset.cableId===id),optical.id);
   assert.ok(selectedIndex>=0);
   await page.locator('[data-cable-id]').nth(selectedIndex).click();
   await page.locator('#fpTubeOverview').waitFor();
   assert.equal(await page.locator('[data-tube-row]').count(),optical.profile.tubes.length);
   const last=optical.profile.tubes.length,start=1+optical.profile.tubes.slice(0,-1).reduce((a,b)=>a+b,0);
   await page.locator('[data-tube-select="'+last+'"]').click();
   assert.equal(await page.locator('#fpCoreNumber').inputValue(),String(start));
   assert.equal(await page.locator('[data-core="'+start+'"]').getAttribute('aria-pressed'),'true');
   assert.equal(await page.locator('[data-tube-row="'+last+'"] td').first().getAttribute('dir'),'ltr');
   await page.screenshot({path:path.join(output,'fiber-installed-tube-table-'+lang+'.png'),fullPage:true,mask:masks()});screenshots++;savedTableChecks++;
  }
  stage=lang+'-profile-preview';
  await page.locator('#fpNew').click();
  await page.locator('#fpField-code').fill('PREVIEW-96');
  await page.locator('#fpField-name').fill(lang==='fa'?'پیش‌نمایش کابل ۹۶ کور':'96-core cable preview');
  await page.locator('#fpPreset').selectOption(Array(8).fill(12).join(','));
  await page.locator('#fpPreviewProfile').click();
  assert.match(await page.locator('#fpPreviewSummary').innerText(),/96/);
  assert.equal(await page.locator('[data-preview-tube]').count(),8);
  assert.equal(await page.locator('[data-preview-tube="2"] td').nth(1).getAttribute('dir'),'ltr');
  assert.equal(await page.locator('[data-preview-tube="2"] td').nth(1).innerText(),'13–24');
  await page.locator('#fpPreviewCoreNumber').fill('15');
  await page.locator('#fpPreviewCoreNumber').dispatchEvent('input');
  assert.match(await page.locator('#fpPreviewCoreInfo').innerText(),/15/);
  await page.screenshot({path:path.join(output,'fiber-installed-preview-'+lang+'.png'),fullPage:true,mask:masks()});screenshots++;
  await page.keyboard.press('Escape');
  stage=lang+'-network-cable-form';
  await page.locator('#fpNewNetwork').click();
  await page.locator('#fpField-code').fill('PREVIEW-CAT6');
  await page.locator('#fpField-name').fill(lang==='fa'?'پیش‌نمایش کابل شبکه':'Network cable preview');
  assert.equal(await page.locator('#fpField-fiberType').inputValue(),'Cat6');
  assert.equal(await page.locator('#fpPreset').count(),0);
  await page.screenshot({path:path.join(output,'fiber-installed-network-'+lang+'.png'),fullPage:true,mask:masks()});screenshots++;
  await page.keyboard.press('Escape');
  stage=lang+'-maps';
  await page.locator('[data-fp-tab="maps"]').click();
  await page.locator('#fpMapsCompany').waitFor();
  await page.screenshot({path:path.join(output,'fiber-installed-maps-'+lang+'.png'),fullPage:true,mask:masks()});screenshots++;
 }
 const session=await context.cookies();
 assert.ok(session.length,'Logged-in panel session is required');
 stage='logout';const logout=await context.request.post('/api/auth/logout',{headers:{'X-EMS-CSRF':'1'}});
 assert.equal(logout.status(),200);
 loggedIn=false;
 assert.deepEqual(errors,[]);
 assert.deepEqual(writes,[]);
 await writeFile(path.join(output,'browser-result.json'),JSON.stringify({status:'passed',source,version:'0.5.3-lab.10',target:'existing VM panel :8888',languages:['fa','en'],screenshots,savedTableChecks,savedTableStatus:savedTableChecks?'existing optical cable checked':'no optical cable in selected company; no fixture written',recordWrites:0,errors:[]},null,2));
 console.log('PASS actual VM Fiber menu, bilingual UI, 96F preview with LTR ranges / core 15, Cat6 form, maps and zero record writes');
}catch(error){
 await writeFile(path.join(output,'browser-result.json'),JSON.stringify({status:'failed',source,stage,errorType:error.name},null,2));
 throw new Error('Installed browser check failed at '+stage+' ('+error.name+')');
}finally{
 if(loggedIn)await context.request.post('/api/auth/logout',{headers:{'X-EMS-CSRF':'1'}}).catch(()=>{});
 await context.close();await browser.close();
}
