// Actual installed panel. Only this invocation's synthetic Fiber maps/points
// are written and removed. Existing company/accounts and other modules are read-only.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';
import fixture from '../../scripts/fiber-installed-fixture.cjs';
const source=process.env.FIBER_SOURCE_SHA,output=process.env.FIBER_EVIDENCE;
assert.equal(source,'06d0666ebe7590d50d504805e543924a3fd18610');assert.ok(output);
const obj=JSON.parse(execFileSync('docker',['inspect','ems-ipam-app-1'],{encoding:'utf8'}))[0];
const env=Object.fromEntries(obj.Config.Env.map(v=>{const i=v.indexOf('=');return [v.slice(0,i),v.slice(i+1)];}));
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const context=await browser.newContext({baseURL:'http://127.0.0.1:8888',viewport:{width:1440,height:1100}});
const page=await context.newPage(),errors=[],state={points:[],maps:[]};let stage='login',cookie=false,cleaned=false,screenshots=0,failure;
page.on('pageerror',e=>errors.push(e.name));
const api=async(method,url,body,status=200)=>{const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected fixture API status');return r.json();};
const nav=()=>page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
const masks=()=>['#companySelect','#spaceSelect','#loggedInUserName','#fpGeoCompany','#fpMapsCompany','#fpMapPointPicker','#fpMapRoutePicker','[data-map-id]'].map(s=>page.locator(s));
await mkdir(output,{recursive:true});
try{
 await api('POST','/api/auth/login',{username:env.EMS_ADMIN_USERNAME,password:env.EMS_ADMIN_PASSWORD});cookie=true;
 stage='version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.8.0-lab.15');
 const companies=(await api('GET','/api/fiber-planner/companies')).items;assert.ok(companies.length);const company=companies[0].id;
 stage='fixture';await fixture.createFixture(api,company,fixture.background,'maps',state);
 const [campus,floor]=state.maps,[a,b]=state.points;
 const open=async()=>{await nav().click();await page.locator('#fpGeoCompany').waitFor();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+company+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(company);await page.locator('[data-map-id="'+campus.id+'"]').click();await page.locator('[data-map-point="'+a.id+'"]').click();await page.locator('#fpMapLinkNew').waitFor();};
 await page.goto('/');await nav().waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 stage='save-link-through-UI';await open();await page.locator('#fpMapLinkNew').click();await page.locator('#fpMapLinkName').fill('VM acceptance entrance');
 await page.locator('#fpMapLinkTarget option[value="'+floor.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapLinkTarget').selectOption(floor.id);
 await page.locator('#fpMapLinkAnchor option[value="'+b.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapLinkAnchor').selectOption(b.id);
 await page.screenshot({path:path.join(output,'fiber-installed-link-editor-en.png'),fullPage:true,mask:masks()});screenshots++;
 const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/links')&&r.request().method()==='POST'),page.locator('.fp-dialog button[type=submit]').click()]);assert.equal(saved.status(),201);
 const link=(await saved.json()).item;await page.locator('.fp-dialog').waitFor({state:'detached'});
 for(const language of ['en','fa']){
  stage=language+'-saved-link-reload';
  if(await page.locator('#languageSelect').inputValue()!==language)await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);else await page.reload();
  await open();await page.locator('[data-open-map-link="'+link.id+'"]').click();
  await page.locator('[data-map-back="'+campus.id+'"]').waitFor();assert.equal(await page.locator('[data-map-point="'+b.id+'"]').getAttribute('aria-pressed'),'true');
  await page.screenshot({path:path.join(output,'fiber-installed-linked-map-'+language+'.png'),fullPage:true,mask:masks()});screenshots++;
  await page.locator('[data-map-back="'+campus.id+'"]').focus();await page.keyboard.press('Enter');
  await page.locator('[data-map-point="'+a.id+'"][aria-pressed=true]').waitFor();
 }
 stage='browser-errors';assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};}
finally{
 try{stage='fixture-cleanup';await fixture.cleanupFixture(api,state);cleaned=true;}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});
 await context.close();await browser.close();
}
await writeFile(path.join(output,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.8.0-lab.15',target:'existing VM panel :8888',languages:['en','fa'],screenshots,fixtureMaps:state.maps.length,fixturePoints:state.points.length,fixtureCleanup:cleaned,persistedLinkChecked:!failure,errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Installed Fiber acceptance failed at '+(failure.stage||'cleanup'));
console.log('PASS actual installed Fiber: save, reload, anchor navigation, keyboard return, bilingual screenshots and fixture cleanup');
