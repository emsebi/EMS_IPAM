import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';

const base='http://127.0.0.1:18918',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18918'},stdio:['ignore','pipe','pipe']});
let output='',browser,page;
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);for(const s of [runner.stdout,runner.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});});
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),errors=[];page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 await context.route('https://tile.openstreetmap.org/**',r=>r.abort());
 await page.goto('/');await page.locator('#loginUsername').fill('test-admin');await page.locator('#loginPassword').fill('Test-Password-01');await page.locator('#loginForm [type=submit]').click();await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 const points=[];for(const [code,kind,name] of [['SOURCE','rack','مبدأ'],['MH-01','manhole','منهول'],['ODC-01','odc','مقصد']])points.push((await api('POST',prefix+'/points?companyId=test-co',{code,name,kind,status:'as-built',location:'',notes:''},201)).item);
 const cable=(await api('POST',prefix+'/cables?companyId=test-co',{code:'FD-A',name:'کابل آزمایشی',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]},201)).item;
 const route=(await api('POST',prefix+'/routes?companyId=test-co',{code:'FD-R',name:'مسیر آزمایشی',notes:'',allowRepeatedPoints:false,steps:points.map(p=>({pointId:p.id})),cableIds:[cable.id]},201)).item;
 const path=prefix+'/routes/'+route.id+'/distances/'+cable.id;
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 async function routeView(p=page){
  await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=routes]').click();await p.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpPlantCompany').selectOption('test-co');await p.locator('[data-plant-id="'+route.id+'"]').click();await p.locator('[data-route-distance="'+cable.id+'"]').click();const d=p.locator('[data-distance-editor]');await expect(d.locator('[data-distance-row]')).toHaveCount(2);return d;
 }
 let d=await routeView();
 const field=(i,k)=>d.locator('[data-distance-row="'+i+'"] [data-distance-field="'+k+'"]');
 for(const [i,length,end] of [[0,180,20],[1,50,5]]){
  await field(i,'lengthM').fill(String(length));await field(i,'startSlackM').fill('0');await field(i,'endSlackM').fill(String(end));
 }
 await expect(d.locator('[data-distance-total]')).toContainText('255 m');await d.locator('[data-distance-save]').click();await expect(d.locator('[role=status]')).toContainText('ذخیره شد');
 assert.equal((await api('GET',path)).item.spans[0].endSlackM,20);
 await page.screenshot({path:'../docs/test-results/fiber-distance-entry-fa.png'});await d.getByRole('button',{name:'بستن',exact:true}).click();await page.reload();d=await routeView();await expect(field(0,'lengthM')).toHaveValue('180');await expect(field(0,'endSlackM')).toHaveValue('20');await d.getByRole('button',{name:'بستن',exact:true}).click();
 async function traceView(){
  await nav.click();await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');await page.locator('[data-plant-id="'+points[0].id+'"]').click();
  await page.locator('[data-open-visual-connections]').click();const v=page.locator('[data-visual-point]');await v.locator('[data-visual-cable-select=a]').selectOption(cable.id+':start');await v.locator('[data-visual-role=a][data-visual-core="1"]').click();await v.locator('[data-visual-run-trace]').click();
  const locator=v.locator('[data-distance-locator]');await expect(locator).toHaveCount(1);await locator.locator('summary').click();return locator;
 }
 const loc=await traceView(),result=loc.locator('[data-distance-location]');
 await loc.locator('[data-distance-event]').fill('200');await loc.locator('[data-distance-locate]').click();await expect(result).toHaveAttribute('data-location-status','located');await expect(result).toContainText('MH-01');await expect(result).toContainText('200 m');
 await loc.locator('[data-distance-reference]').selectOption('instrument');await loc.locator('[data-distance-event]').fill('300');await loc.locator('[data-distance-launch]').fill('100');await loc.locator('[data-distance-locate]').click();await expect(result).toHaveAttribute('data-location-status','located');await expect(result).toContainText('MH-01');await expect(result).toContainText('200 m');
 await page.screenshot({path:'../docs/test-results/fiber-distance-location-fa.png'});
 const current=(await api('GET',path)).item;
 await api('PUT',path,{revision:current.revision,routeRevision:route.revision,spans:current.spans.map((s,i)=>i? s:{...s,lengthM:null})});
 // The locator refreshes authoritative measurements and must not reuse the older 180m snapshot.
 await loc.locator('[data-distance-locate]').click();await expect(result).toHaveAttribute('data-location-status','unknown-length');await expect(result).not.toContainText('MH-01');
 await page.screenshot({path:'../docs/test-results/fiber-distance-unknown-fa.png'});
 await page.locator('[data-visual-close]').click();
 await api('POST','/api/users',{username:'distance-reader',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});await api('POST','/api/auth/login',{username:'distance-reader',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();await vp.goto('/');
 const vd=await routeView(vp);await expect(vd.locator('[data-distance-save]')).toHaveCount(0);await expect(vd.locator('[data-distance-row="0"] [data-distance-field="lengthM"]')).toBeDisabled();
 assert.deepEqual((await api('GET',prefix+'/routes/'+route.id)).item,route);assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-distance-browser-result.json',JSON.stringify({status:'passed',checks:['Persian measured-length editor save/reload','200m link and 300m OTDR with 100m launch locate manhole','missing recorded length invalidates live result','read-only viewer','route revision unchanged']},null,2));
} catch(e){if(page)await page.screenshot({path:'../docs/test-results/fiber-distance-failure.png'}).catch(()=>{});throw e;}finally{await browser?.close();runner.kill('SIGTERM');}
