// Test only the owned temporary synthetic scope; never edit a user's records.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from 'playwright/test';
const source=process.env.FIBER_SOURCE_SHA,app=process.env.FIBER_BROWSER_APP,phase=process.env.FIBER_BROWSER_PHASE;
assert.equal(source,'aa26ae057648d08d586a652e9a2889ec94b6ed04');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
let base,env;
if(phase==='fixture'){
 assert.equal(app,'fixture');base='http://127.0.0.1:18927';env={EMS_ADMIN_USERNAME:'test-admin',EMS_ADMIN_PASSWORD:'Test-Password-01'};
}else{
 assert.ok(app==='ems-ipam-app-1'||/^ems-fiber-check-[a-f0-9]{12}-app$/.test(app));
 const obj=JSON.parse(execFileSync('docker',['inspect',app],{encoding:'utf8'}))[0];
 base='http://127.0.0.1:8888';
 if(phase==='installed')assert.equal(app,'ems-ipam-app-1');
 else{const tag=app.replace(/-app$/,'');assert.equal(obj.Config.Labels['ems.fiber-check'],tag);const net=obj.NetworkSettings.Networks[tag+'-net'];assert.ok(net&&/^(172\.|192\.168\.|10\.)/.test(net.IPAddress));base='http://'+net.IPAddress+':8080';}
 env=Object.fromEntries(obj.Config.Env.map(v=>{const i=v.indexOf('=');return[v.slice(0,i),v.slice(i+1)];}));
}
const out=path.join(process.env.FIBER_EVIDENCE,phase),prefix='/api/fiber-planner';
await mkdir(out,{recursive:true});
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']}),context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});
await context.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
const page=await context.newPage(),errors=[],state={company:null,cables:[],ids:new Set()};let stage='login',failure,cleaned=false,cookie=false;
page.on('pageerror',e=>errors.push(e.name));
const api=async(method,url,body,status=200)=>{const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected owned-fixture API result');return r.json();};
const cablePath=c=>prefix+'/cables/'+c.id,corePath=c=>cablePath(c)+'/cores';
async function cleanup(){
 if(!state.company){cleaned=true;return;}
 const detail=await api('GET','/api/companies/'+state.company.id);assert.equal(detail.company.name,state.company.name);assert.equal(detail.company.code,state.company.code);
 for(const field of ['contacts','connections','spaces','personnel'])assert.equal(detail[field].length,0,'Unexpected company data');
 for(const type of ['points','cables','routes','maps']){
  const actual=(await api('GET',prefix+'/'+type+'?companyId='+state.company.id)).items;
  assert.deepEqual(actual.map(x=>x.id).sort(),(type==='cables'?state.cables:[]).map(x=>x.id).sort(),'Unowned fixture asset');
 }
 for(const c of state.cables){
  const current=(await api('GET',cablePath(c))).item;assert.equal(current.revision,c.revision);assert.equal(current.code,c.code);
  const records=await api('GET',corePath(c));assert.equal(records.connections.length+records.cuts.length,0);
  assert.ok(records.reservations.every(r=>state.ids.has(r.id)),'Unowned reservation');
  for(const r of records.reservations)await api('DELETE',corePath(c)+'/'+r.id);
  await api('DELETE',cablePath(c),{revision:c.revision});
 }
 await api('DELETE','/api/companies/'+state.company.id);await api('DELETE','/api/trash/company/'+state.company.id);cleaned=true;
}
try{
 await page.goto('/');await page.locator('#loginUsername').fill(env.EMS_ADMIN_USERNAME);await page.locator('#loginPassword').fill(env.EMS_ADMIN_PASSWORD);await page.locator('#loginForm [type=submit]').click();await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').waitFor();cookie=true;
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.30.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت رزرو '+token,code='RES-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const c=(await api('POST',prefix+'/cables?companyId='+state.company.id,{code:'C144',name:'کابل آزمایشی ۱۴۴ کور',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:Array(12).fill(12)},201)).item;state.cables.push(c);
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]'),view=page.locator('#fpCoreReservations'),filter=page.locator('#fpCoreStateFilter');
 const open=async()=>{await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption(state.company.id);await page.locator('[data-cable-id="'+c.id+'"]').click();await expect(view.locator('[data-core-state="1"]')).toBeVisible();};
 stage='Persian-reservation-range';await open();
 await page.locator('#fpReserveFirst').fill('13');await page.locator('#fpReserveLast').fill('14');await page.locator('#fpReservePurpose').fill('آزمایش مسیر مستقل');
 const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(corePath(c))&&r.request().method()==='POST'),page.locator('#fpReserveSave').click()]);
 assert.equal(response.status(),201);const saved=await response.json();for(const id of saved.ids)state.ids.add(id);assert.equal(saved.count,2);assert.equal(saved.atomic,true);
 await expect(view.locator('[data-reservation-status]')).toHaveText('رزرو ذخیره شد.');await filter.selectOption('reserved');await expect(view.locator('[data-core-state]')).toHaveCount(2);
 stage='conflict-no-partial-write';await page.locator('#fpReserveFirst').fill('14');await page.locator('#fpReserveLast').fill('15');await page.locator('#fpReserveSave').click();
 await expect(view.locator('[data-reservation-status]')).toContainText('هیچ تغییری');assert.deepEqual((await api('GET',corePath(c))).reservations.map(r=>r.core),[13,14]);
 stage='reload-filter-and-release';await page.reload();await open();await filter.selectOption('reserved');
 await expect(view.locator('[data-core-state="13"]')).toContainText('آزمایش مسیر مستقل');await expect(view.locator('[data-core-state]')).toHaveCount(2);
 await view.locator('[data-core-state="13"] .fp-core').click();await expect(page.locator('#fpCoreNumber')).toHaveValue('13');await expect(page.locator('#fpCoreInfo')).toContainText('تیوب 2');
 await view.screenshot({path:path.join(out,'fiber-installed-reservation-saved-fa.png')});
 await view.locator('[data-core-release="13"]').click();await expect(view.locator('[data-reservation-status]')).toHaveText('رزرو آزاد شد.');await expect(view.locator('[data-core-state]')).toHaveCount(1);
 await filter.selectOption('free');await page.locator('#fpCoreStateNumber').fill('13');await expect(view.locator('[data-core-state="13"]')).toContainText('آزاد در مستندات');
 await view.screenshot({path:path.join(out,'fiber-installed-reservation-free-fa.png')});
 assert.deepEqual((await api('GET',corePath(c))).reservations.map(r=>r.core),[14]);
 assert.deepEqual(errors,[]);
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.30.0-lab.1',phase,language:'fa',fixtureScope:'new owned synthetic company only',rangeAndReopen:!failure,occupiedRangeNoPartialWrite:!failure,filterAndRelease:!failure,cleaned,userAcceptance:'pending',...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Reservation acceptance failed at '+(failure.stage||'cleanup'));assert.equal(cleaned,true);
