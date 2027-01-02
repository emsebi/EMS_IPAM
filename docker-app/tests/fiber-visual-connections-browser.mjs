import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';
import {fixturePng,dataUrl} from './helpers/fiber-image.mjs';
import {connectionVersion} from '../../modules/fiber-planner/public/connection-replacement.mjs';
import {visualPatchAcceptance} from './helpers/fiber-visual-patch-browser.mjs';
const base='http://127.0.0.1:18906',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18906'},stdio:['ignore','pipe','pipe']});
let output='',browser,page;
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);for(const s of [runner.stdout,runner.stderr])s.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code));});});
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{}),args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),errors=[];page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();};
 let tileRequests=0;await context.route('https://tile.openstreetmap.org/**',r=>{tileRequests++;return r.abort();});
 await page.goto('/');await page.locator('#loginUsername').fill('test-admin');await page.locator('#loginPassword').fill('Test-Password-01');await page.locator('#loginForm [type=submit]').click();await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');await nav.click();
 const points=[];
 for(const [code,kind] of [['SOURCE','rack'],['PASS','manhole'],['ODC-02','odc'],['DEST','building']]){
  await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');
  await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill(code);await page.locator('#fpPlantName').fill('نقطه آزمایشی '+code);await page.locator('#fpPlantKind').selectOption(kind);await page.locator('.fp-plant-dialog button[type=submit]').click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
  points.push((await api('GET',prefix+'/points?companyId=test-co&q='+code)).items[0]);
 }
 // Ordinary Persian creation of two independent 12x12 cables and their routes;
 // no pre-created optical endpoint or splice is injected for the main scenario.
 const cables=[],routes=[];
 for(const [i,code] of ['ANBAR','EDARI'].entries()){
  await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption('test-co');
  await page.locator('#fpNew').click();await page.locator('#fpField-code').fill(code);await page.locator('#fpField-name').fill('کابل هم‌نام آزمایشی');await page.locator('#fpPreset').selectOption(Array(12).fill(12).join(','));await page.locator('#fpPreviewProfile').click();await page.locator('#fpConfirmProfile').check();await page.locator('.fp-dialog button[type=submit]').click();await page.locator('.fp-dialog').waitFor({state:'detached'});
  const c=(await api('GET',prefix+'/cables?companyId=test-co&q='+code)).items[0];cables.push(c);assert.equal(c.profile.total,144);
  await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('R-'+code);await page.locator('#fpPlantName').fill('مسیر '+code);
  for(const p of i?points.slice(2):points.slice(0,3))await page.locator('[data-add-point="'+p.id+'"]').click();await page.locator('[data-add-cable="'+c.id+'"]').click();await page.locator('.fp-plant-dialog button[type=submit]').click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});routes.push((await api('GET',prefix+'/routes?companyId=test-co&q=R-'+code)).items[0]);
 }
 const odc=points[2],path=p=>prefix+'/optical/'+p.id,spec=(e,n)=>Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',n],['last',n]]);
 const panel=await api('POST',path(odc)+'/panels',{code:'PP-24',name:'پنل آزمایشی ۲۴ سوکت',adapters:12,duplex:true},201);
 let map=(await api('POST',prefix+'/maps?companyId=test-co',{code:'USER-FLOW',name:'نقشه آزمایشی مسیر ثبت دستی',notes:'Isolated fixture only',background:dataUrl(fixturePng(800,500))},201)).item;
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:points.map((p,i)=>({pointId:p.id,x:.1+i*.25,y:.4}))})).item;
 const beforeMap=structuredClone(map),beforeRoutes=await api('GET',prefix+'/routes?companyId=test-co'),beforeCables=await api('GET',prefix+'/cables?companyId=test-co');
 const open=async(p=page,point=odc,mode='splice')=>{
  await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=maps]').click();await p.locator('#fpMapsCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpMapsCompany').selectOption('test-co');await p.locator('[data-map-id="'+map.id+'"]').click();await p.locator('[data-map-point="'+point.id+'"]').click();await p.getByRole('button',{name:/اتصال تصویری کور و پورت|Visual core and port connections/}).click();
  const d=p.locator('[data-visual-point]');await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption(mode);return d;
 };
 let d=await open();const core=(role,n,p=page)=>p.locator('[data-visual-role="'+role+'"][data-visual-core="'+n+'"]'),chooseTube=async(role,n,p=page)=>p.locator('[data-visual-tube-role="'+role+'"][data-visual-tube="'+n+'"]').click();
 assert.ok((await d.locator('[data-visual-cable-select=a]').inputValue()).startsWith(cables[0].id));assert.ok((await d.locator('[data-visual-cable-select=b]').inputValue()).startsWith(cables[1].id));
 assert.equal(await d.locator('[data-visual-cable-select=b] option[value^="'+cables[0].id+'"]').count(),0);await expect(d.locator('[data-visual-tube-role=a]')).toHaveCount(12);
 const pair=async(a,b)=>{await core('a',a).click();await core('b',b).click();};
 let posts=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith(path(odc)+'/batches'))posts++;});
 for(const [a,b] of [[1,2],[2,1],[3,3],[4,4]])await pair(a,b);
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(4);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(4);assert.equal(posts,0);assert.equal((await api('GET',path(odc))).links.length,0);
 await d.locator('[data-visual-undo]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(3);await pair(4,4);
 const save=async(expected)=>{const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path(odc)+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201,await r.text());assert.equal((await r.json()).count,expected);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);};
 await page.screenshot({path:'../docs/test-results/fiber-visual-batch-preview-fa.png'});await save(4);assert.equal(posts,1);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open();await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);assert.deepEqual((await api('GET',path(odc))).links.map(l=>[l.a.core,l.b.core]).sort((a,b)=>a[0]-b[0]),[[1,2],[2,1],[3,3],[4,4]]);
 // Differently coloured crossed splices have two real profile colours, not a
 // single invented shared colour. Inspecting one wire dims all others.
 await expect(d.locator('linearGradient stop')).toHaveCount(8);
 const gradients=await d.locator('linearGradient').evaluateAll(nodes=>nodes.map(n=>[...n.children].map(c=>c.getAttribute('stop-color'))));
 assert.ok(gradients.some(c=>c[0]==='#1677e8'&&c[3]==='#ef8518'));
 await core('a',1).click();await expect(d.locator('[data-wire-focused=true]')).toHaveCount(1);await expect(d.locator('[data-visual-all-wires]')).toBeEnabled();
 await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable][data-visual-core-color=blue]')).toHaveCount(1);await expect(d.locator('[data-visual-hop=cable][data-visual-core-color=orange]')).toHaveCount(1);
 // A shared physical ODC appears on multiple saved image maps; projection
 // uses the same optical trace IDs and never skips an unplaced route visit.
 const createTraceMap=async(code,selected)=>{
  let m=(await api('POST',prefix+'/maps?companyId=test-co',{code,name:code,background:dataUrl(fixturePng(800,500))},201)).item;
  return (await api('PUT',prefix+'/maps/'+m.id+'/placements',{revision:m.revision,placements:selected.map((p,i)=>({pointId:p.id,x:.2+i*.55,y:.4}))})).item;
 };
 const indoor=await createTraceMap('TRACE-INDOOR',[odc,points[3]]),gapMap=await createTraceMap('TRACE-GAP',[points[0],odc]);
 const routeB=(await api('GET',prefix+'/routes/'+routes[1].id)).item;
 const geomPath=prefix+'/maps/'+indoor.id+'/routes/'+routeB.id+'/geometry';
 await api('PUT',geomPath,{revision:0,routeRevision:routeB.revision,mapRevision:indoor.revision,segments:[{fromStepId:routeB.steps[0].id,toStepId:routeB.steps[1].id,bends:[{x:.43,y:.72}]}]});
 for(const [i,p] of points.slice(0,3).entries())await api('POST',prefix+'/geographic?companyId=test-co',{pointId:p.id,revision:0,latitude:20+i*.005,longitude:10+i*.008});
 const tilesBefore=tileRequests;
 await d.locator('[data-open-trace-maps]').click();const traceMap=page.locator('[data-optical-trace-maps]'),mapChoice=traceMap.locator('[data-trace-map-choice]');
 await expect(mapChoice).toBeEnabled();await mapChoice.selectOption(map.id);await expect(mapChoice).toHaveValue(map.id);
 await expect(traceMap.locator('[data-trace-map-segment][data-trace-core-color=blue]')).toHaveCount(2);
 await expect(traceMap.locator('[data-trace-map-segment][data-trace-core-color=orange]')).toHaveCount(1);
 await mapChoice.selectOption('geographic');await expect(mapChoice).toHaveValue('geographic');
 const geo=traceMap.frameLocator('[data-trace-geographic-frame]');
 await expect(geo.locator('[data-geo-trace-segment][data-trace-core-color=blue]')).toHaveCount(2);
 await expect(geo.locator('[data-geo-trace-segment][data-trace-core-color=orange]')).toHaveCount(0);
 await expect(traceMap.locator('[data-trace-map-status]')).toContainText('میانبر ترسیم نمی‌شود');
 assert.equal(tileRequests,tilesBefore);
 await geo.locator('[data-geo-trace-point="'+odc.id+'"]').click();
 await traceMap.locator('[data-trace-map-transition="'+indoor.id+'"]').click();await expect(mapChoice).toHaveValue(indoor.id);
 await expect(traceMap.locator('[data-trace-map-navigation]')).toContainText(odc.code);
 await traceMap.locator('[data-trace-map-transition=geographic]').click();await expect(mapChoice).toHaveValue('geographic');
 await expect(geo.locator('[data-geo-trace-segment][data-trace-core-color=blue]')).toHaveCount(2);
 await page.screenshot({path:'../docs/test-results/fiber-trace-geographic-fa.png'});
 await mapChoice.selectOption(indoor.id);await expect(mapChoice).toHaveValue(indoor.id);
 await expect(traceMap.locator('[data-trace-map-segment][data-trace-core-color=orange]')).toHaveCount(1);
 await expect(traceMap.locator('[data-trace-map-segment][data-trace-core-color=blue]')).toHaveCount(0);
 await expect(traceMap.locator('[data-trace-map-segment]')).toHaveAttribute('points','160,200 344,360 600,200');
 await expect(traceMap.locator('[data-trace-map-segment]')).not.toHaveAttribute('stroke-dasharray',/.+/);
 await page.screenshot({path:'../docs/test-results/fiber-trace-maps-fa.png'});
 await mapChoice.selectOption(gapMap.id);await expect(mapChoice).toHaveValue(gapMap.id);
 await expect(traceMap.locator('[data-trace-map-segment]')).toHaveCount(0);
 await expect(traceMap.locator('[data-trace-map-status]')).toContainText('میانبر ترسیم نمی‌شود');
 await mapChoice.selectOption(indoor.id);await expect(traceMap.locator('[data-trace-map-segment]')).toHaveCount(1);
 // Access/HTTP failure on fresh read must clear the old map, not keep a cached overlay.
 const denyMap=r=>r.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Map not found'})});
 await page.route('**'+prefix+'/maps/'+indoor.id,denyMap);await traceMap.locator('[data-trace-map-refresh]').click();
 await expect(traceMap.locator('[data-trace-map-status]')).toContainText('در دسترس نیست');await expect(traceMap.locator('[data-trace-map-segment]')).toHaveCount(0);await expect(mapChoice.locator('option')).toHaveCount(0);
 await page.unroute('**'+prefix+'/maps/'+indoor.id,denyMap);
 await traceMap.locator('[data-trace-map-close]').click();await expect(traceMap).toHaveCount(0);
 await d.locator('[data-visual-all-wires]').click();await expect(d.locator('.fp-visual-wires')).toHaveAttribute('data-wire-focus','false');
 // Inspect the exact same saved splice from either independently selected cable.
 for(const c of cables){await d.locator('[data-visual-cable-select=a]').selectOption({value:(await api('GET',path(odc))).ends.find(e=>e.cableId===c.id).cableId+':'+(c.id===cables[0].id?'end':'start')});await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);}
 await d.locator('[data-visual-cable-select=a]').selectOption(cables[0].id+':end');
 await chooseTube('a',2);await chooseTube('b',2);await d.locator('.fp-visual-range summary').click();await d.locator('[data-visual-range-first]').fill('13');await d.locator('[data-visual-range-last]').fill('24');await d.locator('[data-visual-range-target]').fill('13');await d.locator('[data-visual-range-add]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(12);await save(12);
 // Local selection changes preserve all earlier drafts; one server conflict
 // rejects the entire queue, and retry requires explicit refresh/review.
 await chooseTube('a',3);await chooseTube('b',3);await pair(25,25);await pair(26,26);const ends=(await api('GET',path(odc))).ends,a=ends.find(e=>e.cableId===cables[0].id),b=ends.find(e=>e.cableId===cables[1].id);
 await api('POST',path(odc)+'/links',{a:spec(a,25),b:spec(b,25)},201);await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');assert.ok(!(await api('GET',path(odc))).links.some(l=>l.a.core===26));await expect(d.locator('[data-visual-save]')).toBeDisabled();await d.locator('[data-visual-refresh]').click();await expect(d.locator('[data-visual-save]')).toBeEnabled();await save(1);
 // Simulated network failure: no saved line, no blind retry; drafts survive.
 await chooseTube('a',4);await chooseTube('b',4);await pair(37,37);
 const fail=r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic network failure'})});await page.route('**'+path(odc)+'/batches',fail);await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);await expect(d.locator('[data-visual-save]')).toBeDisabled();await page.unroute('**'+path(odc)+'/batches',fail);await d.locator('[data-visual-refresh]').click();await save(1);
 // One-row panel with 24 independently numbered sockets, front/rear distinct.
 await d.locator('[data-visual-mode]').selectOption('termination');await chooseTube('a',5);await expect(d.locator('[data-visual-port]')).toHaveCount(24);
 const tops=await d.locator('.fp-visual-adapter').evaluateAll(nodes=>nodes.map(n=>Math.round(n.getBoundingClientRect().top)));assert.equal(new Set(tops).size,1);
 await d.locator('[data-visual-port="1"]').click();await d.locator('[data-visual-range-first]').fill('49');await d.locator('[data-visual-range-last]').fill('60');await d.locator('[data-visual-range-target]').fill('1');await d.locator('[data-visual-range-add]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);await save(12);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(12);
 await d.locator('[data-visual-face]').selectOption('front');await expect(d.locator('[data-visual-port="1"]')).toHaveAttribute('data-connected','false');await chooseTube('a',6);await core('a',61).click();await d.locator('[data-visual-port="1"]').click();await save(1);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,odc,'termination');await d.locator('[data-visual-cable-select=a]').selectOption(cables[0].id+':end');await chooseTube('a',5);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(12);
 await page.screenshot({path:'../docs/test-results/fiber-visual-panel-batch-fa.png'});
 // Gap stops trace and leaves physical map/route/cable data byte-for-byte intact.
 await d.locator('[data-visual-mode]').selectOption('splice');await chooseTube('a',1);await chooseTube('b',1);await core('a',1).click();page.once('dialog',x=>x.dismiss());await d.locator('[data-visual-disconnect]').click();assert.ok((await api('GET',path(odc))).links.some(l=>l.a.core===1));page.once('dialog',x=>x.accept());await d.locator('[data-visual-disconnect]').click();await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(1);await expect(d.locator('[data-visual-trace-reason=unconnected]')).toHaveCount(2);await pair(1,2);await save(1);
 await d.locator('[data-visual-close]').click();
 const patchResult=await visualPatchAcceptance({page,api,path:path(odc),open:mode=>open(page,odc,mode),sourceSpec:spec(a,89),screenshotDir:'../docs/test-results'});d=await open();
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,beforeMap);assert.deepEqual(await api('GET',prefix+'/routes?companyId=test-co'),beforeRoutes);assert.deepEqual(await api('GET',prefix+'/cables?companyId=test-co'),beforeCables);
 // Physical cassette storage remains separate from optical connectivity.
 await d.locator('[data-cassette-add]').click();await d.locator('[data-cassette-code]').fill('CAS-01');await d.locator('[data-cassette-name]').fill('کاست آزمایشی');await d.locator('[data-cassette-capacity]').fill('4');await d.locator('[data-cassette-commit]').click();await expect(d.locator('[data-cassette-slot]')).toHaveCount(4);
 await core('a',1).click();await d.locator('[data-cassette-slot="1"]').click();await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();await expect(d.locator('[data-cassette-slot="1"]')).toHaveAttribute('data-occupied','true');await d.locator('[data-cassette-slot="1"]').click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 1');
 // Text, edits, autocomplete suggestions and TSV use the SAME queue as clicks.
 // Two physically different cables deliberately have the same display name.
 await chooseTube('a',7);await chooseTube('b',7);await pair(73,73);
 const typePair=async(left,right)=>{await d.getByRole('combobox',{name:'شناسه سر مبدأ',exact:true}).fill(left);await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill(right);await d.getByRole('button',{name:'افزودن جفت به جدول',exact:true}).click();};
 await d.getByRole('combobox',{name:'شناسه سر مبدأ',exact:true}).fill('ANBAR/end/74');
 await expect(d.locator('datalist[id^="fp-text-a-"] option[label^="ANBAR/end/74"]')).toHaveCount(1);
 await expect(d.locator('[data-visual-save]')).toBeDisabled();
 await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill('EDARI/start/74');await d.getByRole('button',{name:'افزودن جفت به جدول',exact:true}).click();
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(2);
 const editRow=d.locator('[data-visual-row=draft]').filter({hasText:'-74 · end'});await editRow.getByRole('button',{name:'ویرایش پیش‌نویس',exact:true}).click();
 await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill('EDARI/start/73');await d.getByRole('button',{name:'اعمال ویرایش پیش‌نویس',exact:true}).click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');await expect(editRow).toContainText('-74 · start');
 await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill('EDARI/start/75');await d.getByRole('button',{name:'اعمال ویرایش پیش‌نویس',exact:true}).click();await expect(editRow).toContainText('-75 · start');
 await d.locator('[data-connection-paste-box] summary').click();
 const bulk=['ANBAR/end/75\tEDARI/start/74',...Array.from({length:9},(_,i)=>'ANBAR/end/'+(76+i)+'\tEDARI/start/'+(76+i))].join('\n');
 await d.getByRole('textbox',{name:'چسباندن دو ستون: مبدأ و مقصد',exact:true}).fill(bulk);await d.getByRole('button',{name:'افزودن جفت‌های چسبانده‌شده به جدول',exact:true}).click();
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(12);
 const postsBeforeText=posts;assert.ok(!(await api('GET',path(odc))).links.some(l=>l.a.core===73));
 await d.locator('[data-connection-paste]').fill('ANBAR/end/85\tEDARI/start/85\nFOREIGN/end/86\tEDARI/start/86');await d.locator('[data-connection-paste-add]').click();await expect(d.locator('[data-connection-text-status]')).toContainText('ردیف 2');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);
 await d.locator('[data-connection-paste]').fill('ANBAR/end/85\tEDARI/start/85\nANBAR/end/86\tEDARI/start/73');await d.locator('[data-connection-paste-add]').click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);await d.locator('[data-connection-text-cancel]').click();
 await d.getByRole('searchbox',{name:'جستجوی اتصال‌ها'}).fill('ANBAR/end/74');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);await expect(d.locator('[data-visual-count]')).toContainText('12');
 await d.getByRole('searchbox',{name:'جستجوی اتصال‌ها'}).fill('');await page.screenshot({path:'../docs/test-results/fiber-visual-text-queue-fa.png'});
 await save(12);assert.equal(posts,postsBeforeText+1);let typedLinks=(await api('GET',path(odc))).links.filter(l=>l.a.core>=73&&l.a.core<=84);
 assert.deepEqual(typedLinks.map(l=>[l.a.core,l.b.core]).sort((a,b)=>a[0]-b[0]),[[73,73],[74,75],[75,74],...Array.from({length:9},(_,i)=>[i+76,i+76])]);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open();await chooseTube('a',7);await chooseTube('b',7);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(12);await core('a',74).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);
 // Both faces can coexist in one textual batch; no inferred duplex polarity.
 await typePair('ANBAR/end/85','PP-24/rear/13');await typePair('ANBAR/end/86','PP-24/front/13');await save(2);
 const faceLinks=(await api('GET',path(odc))).links.filter(l=>[85,86].includes(l.a.core));assert.deepEqual(faceLinks.map(l=>l.b.panelFace??l.panelFace).sort(),['front','rear']);
 await d.getByRole('searchbox',{name:'جستجوی اتصال‌ها'}).fill('ANBAR/end/85');await expect(d.locator('[data-visual-row=saved]')).toHaveCount(1);await expect(d.locator('[data-visual-row=saved]')).toContainText('rear');await d.getByRole('searchbox',{name:'جستجوی اتصال‌ها'}).fill('');
 await page.screenshot({path:'../docs/test-results/fiber-visual-text-saved-fa.png'});
 // Saved rows now enter the SAME queue. Cancelling writes nothing; a single
 // transaction applies two reviewed edits plus a new pair, keeping the cassette.
 const savedBeforeEdit=(await api('GET',path(odc))).links,oldSplice=savedBeforeEdit.find(l=>l.a.core===1),oldOther=savedBeforeEdit.find(l=>l.a.core===3);
 const beginEdit=async id=>d.locator('[data-connection-edit-saved="'+id+'"]').click();
 const queueEdit=async()=>d.getByRole('button',{name:'افزودن ویرایش اتصال به صف',exact:true}).click();
 const postsBeforeEdit=posts;
 await beginEdit(oldSplice.id);await d.locator('[data-connection-text=b]').fill('EDARI/start/5');await d.locator('[data-connection-text-cancel]').click();assert.equal(posts,postsBeforeEdit);assert.deepEqual((await api('GET',path(odc))).links,savedBeforeEdit);
 await beginEdit(oldSplice.id);await d.locator('[data-connection-text=b]').fill('EDARI/start/5');await queueEdit();
 await expect(d.locator('[data-connection-id="'+oldSplice.id+'"]')).toContainText('تغییر در صف');await expect(d.locator('[data-connection-replaces="'+oldSplice.id+'"]')).toContainText('قبلی:');
 await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(1);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);
 // Undo removes only the proposal, then the saved row is editable again.
 await d.locator('[data-visual-undo]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);assert.deepEqual((await api('GET',path(odc))).links,savedBeforeEdit);
 await beginEdit(oldSplice.id);await core('b',5).click();await expect(d.locator('[data-connection-text=b]')).toHaveValue(/-5 · start$/);await queueEdit();
 await beginEdit(oldOther.id);await core('b',6).click();await queueEdit();await typePair('ANBAR/end/87','EDARI/start/87');
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(3);assert.equal(posts,postsBeforeEdit);assert.deepEqual((await api('GET',path(odc))).links,savedBeforeEdit);
 await page.screenshot({path:'../docs/test-results/fiber-visual-saved-edit-drafts-fa.png'});await save(3);assert.equal(posts,postsBeforeEdit+1);
 let edited=(await api('GET',path(odc))).links,newSplice=edited.find(l=>l.a.core===1);assert.equal(newSplice.b.core,5);assert.equal(edited.find(l=>l.a.core===3).b.core,6);assert.ok(edited.some(l=>l.a.core===87));assert.ok(!edited.some(l=>[oldSplice.id,oldOther.id].includes(l.id)));
 assert.equal((await api('GET',path(odc)+'/cassettes')).positions.find(p=>p.position===1).linkId,newSplice.id);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open();await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 1');await expect(d.locator('[data-visual-hop=cable]').filter({hasText:'EDARI / 5'})).toHaveCount(1);
 // Select two stored rows, prepare a spreadsheet in the same editor, and
 // swap their occupied destinations in ONE reviewed transaction.
 const bulkBefore=(await api('GET',path(odc))).links,old74=bulkBefore.find(l=>l.a.core===74),old75=bulkBefore.find(l=>l.a.core===75),bulkPosts=posts;
 await d.locator('[data-saved-bulk-select="'+old74.id+'"]').check();await d.locator('[data-saved-bulk-select="'+old75.id+'"]').check();await d.locator('[data-saved-bulk-prepare]').click();
 const bulkEdit=d.locator('[data-saved-bulk-text]'),bulkAdd=d.locator('[data-saved-bulk-add]'),bulkStatus=d.locator('[data-saved-bulk-status]');
 await expect(bulkEdit).toHaveValue(old74.id+'\tANBAR/end/74\tEDARI/start/75\n'+old75.id+'\tANBAR/end/75\tEDARI/start/74');
 const swaps=old74.id+'\tANBAR/end/74\tEDARI/start/74\n'+old75.id+'\tANBAR/end/75\tEDARI/start/75';
 await bulkEdit.fill(swaps.replace('EDARI/start/74','EDARI/start/73'));await bulkAdd.click();await expect(bulkStatus).toContainText('اشغال');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);
 await bulkEdit.fill(swaps.replace(old75.id,old74.id));await bulkAdd.click();await expect(bulkStatus).toContainText('ردیف 2');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);
 await bulkEdit.fill(swaps);await bulkAdd.click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);assert.equal(posts,bulkPosts);assert.deepEqual((await api('GET',path(odc))).links,bulkBefore);
 await page.screenshot({path:'../docs/test-results/fiber-visual-bulk-saved-edits-fa.png'});await save(2);assert.equal(posts,bulkPosts+1);
 const bulkAfter=(await api('GET',path(odc))).links;assert.equal(bulkAfter.find(l=>l.a.core===74).b.core,74);assert.equal(bulkAfter.find(l=>l.a.core===75).b.core,75);assert.ok(!bulkAfter.some(l=>[old74.id,old75.id].includes(l.id)));
 await d.locator('[data-visual-close]').click();await page.reload();d=await open();await expect(d.locator('[data-connection-id="'+bulkAfter.find(l=>l.a.core===74).id+'"]')).toContainText('-74 · start');
 // A concurrent replacement must not overwrite the newer record or save the
 // accompanying new pair. Refresh keeps the stale proposal visible for review.
 await beginEdit(newSplice.id);await d.locator('[data-connection-text=b]').fill('EDARI/start/7');await queueEdit();await typePair('ANBAR/end/88','EDARI/start/88');
 await api('POST',path(odc)+'/batches',{connections:[{a:spec(a,1),b:spec(b,8),replace:{id:newSplice.id,expected:connectionVersion(newSplice)}}]},201);
 const concurrent=(await api('GET',path(odc))).links;await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');await expect(d.locator('[data-visual-row=draft][data-invalid=true]')).toContainText('تغییر کرده');assert.deepEqual((await api('GET',path(odc))).links,concurrent);assert.ok(!concurrent.some(l=>l.a.core===88));
 await d.locator('[data-visual-refresh]').click();await expect(d.locator('[data-visual-save]')).toBeDisabled();while(await d.locator('[data-visual-remove-draft]').count())await d.locator('[data-visual-remove-draft]').first().click();
 // Existing terminations keep explicit front/rear identity through one Save.
 const oldRear=concurrent.find(l=>l.a.core===85),oldFront=concurrent.find(l=>l.a.core===86);
 await beginEdit(oldRear.id);await d.locator('[data-connection-text=b]').fill('PP-24/rear/14');await queueEdit();await beginEdit(oldFront.id);await d.locator('[data-connection-text=b]').fill('PP-24/front/14');await queueEdit();await save(2);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,odc,'termination');
 // Port numbers repeat on the new patch panels. Check the original physical
 // panel by immutable ID; PATCH-B/rear/13 is intentionally occupied by duplex.
 const originalPanel=d.locator('[data-visual-panel="'+panel.id+'"]');
 for(const side of ['rear','front']){await d.locator('[data-visual-face]').selectOption(side);await expect(originalPanel.locator('[data-visual-port="13"]')).toHaveAttribute('data-connected','false');await expect(originalPanel.locator('[data-visual-port="14"]')).toHaveAttribute('data-connected','true');}
 await expect(d.locator('[data-visual-panel="'+patchResult.panels[1].id+'"] [data-visual-port="15"]')).toHaveAttribute('data-connected','false');
 await d.locator('[data-visual-face]').selectOption('rear');await expect(d.locator('[data-visual-panel="'+patchResult.panels[1].id+'"] [data-visual-port="15"]')).toHaveAttribute('data-connected','true');
 edited=(await api('GET',path(odc))).links;assert.equal(edited.find(l=>l.a.core===85).panelFace,'rear');assert.equal(edited.find(l=>l.a.core===86).panelFace,'front');assert.ok(!edited.some(l=>[oldRear.id,oldFront.id].includes(l.id)));await page.screenshot({path:'../docs/test-results/fiber-visual-saved-edit-reopened-fa.png'});
 // Explicit, visible conversion uses the same queue and never silently reuses a cassette.
 const beforeConvert=(await api('GET',path(odc))).links,fromSplice=beforeConvert.find(l=>l.a.core===1),originalPeer=fromSplice.b.core;
 const cassetteBefore=(await api('GET',path(odc)+'/cassettes')).positions;assert.ok(cassetteBefore.some(p=>p.linkId===fromSplice.id));
 await d.locator('[data-connection-convert-saved="'+fromSplice.id+'"]').click();await expect(d.locator('[data-connection-conversion-notice]')).toContainText('کاست');
 await d.locator('[data-connection-text=b]').fill('PP-24/rear/14');await queueEdit();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');
 await d.locator('[data-connection-text=b]').fill('PP-24/rear/24');await queueEdit();await expect(d.locator('[data-conversion-draft]')).toContainText('کاست');
 assert.deepEqual((await api('GET',path(odc))).links,beforeConvert);await page.screenshot({path:'../docs/test-results/fiber-visual-type-conversion-draft-fa.png'});await save(1);
 const converted=(await api('GET',path(odc))).links.find(l=>l.a.core===1);assert.equal(converted.kind,'termination');assert.equal(converted.b.port,24);assert.ok(!(await api('GET',path(odc)+'/cassettes')).positions.some(p=>p.linkId===fromSplice.id||p.linkId===converted.id));
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,odc,'termination');await expect(d.locator('[data-connection-id="'+converted.id+'"]')).toContainText('PP-24');await expect(d.locator('[data-visual-panel="'+panel.id+'"] [data-visual-port="24"]')).toHaveAttribute('data-connected','true');
 await d.locator('[data-connection-convert-saved="'+converted.id+'"]').click();await expect(d.locator('[data-connection-conversion-notice]')).toContainText('سوکت');
 await d.locator('[data-connection-text=b]').fill('EDARI/start/'+originalPeer);await queueEdit();await expect(d.locator('[data-conversion-draft]')).toContainText('سوکت');await save(1);
 const restored=(await api('GET',path(odc))).links.find(l=>l.a.core===1);assert.equal(restored.kind,'splice');assert.equal(restored.b.core,originalPeer);assert.ok(!(await api('GET',path(odc)+'/cassettes')).positions.some(p=>p.linkId===restored.id));
 await d.locator('[data-visual-close]').click();await page.reload();d=await open();await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);
 await page.screenshot({path:'../docs/test-results/fiber-visual-type-conversion-reopened-fa.png'});
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,beforeMap);assert.deepEqual(await api('GET',prefix+'/routes?companyId=test-co'),beforeRoutes);assert.deepEqual(await api('GET',prefix+'/cables?companyId=test-co'),beforeCables);
 await d.locator('[data-visual-close]').click();d=await open(page,points[0]);await expect(d.locator('[data-visual-missing-cable]')).toContainText('کابل دوم');await expect(d.locator('[data-visual-save]')).toBeDisabled();await d.locator('[data-visual-close]').click();d=await open(page,points[1]);await expect(d.locator('[data-visual-cables]')).toContainText('عبور مسیر');assert.equal((await api('GET',path(points[1]))).links.length,0);
 // A passing cable is not a splice endpoint. Document an explicit open
 // core from the ordinary Persian map point, then verify both trace sides.
 await expect(d.locator('[data-midspan-editor]')).toBeVisible();
 await expect(d.locator('[data-midspan-cable] option')).toHaveCount(1);
 await expect(d.locator('[data-midspan-cable] option')).toContainText('SOURCE → ODC-02');
 page.once('dialog',x=>x.accept());await d.locator('[data-midspan-add]').click();
 await expect(d.locator('[data-midspan-core="1"]')).toHaveCount(1);
 await d.locator('[data-visual-close]').click();await page.reload();
 d=await open(page,points[1]);await expect(d.locator('[data-midspan-core="1"]')).toBeVisible();
 await page.screenshot({path:'../docs/test-results/fiber-visual-midspan-open-fa.png'});
 await d.locator('[data-visual-close]').click();d=await open(page,points[0]);await core('a',1).click();await d.locator('[data-visual-run-trace]').click();
 await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toContainText('برش میانی');
 await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(1);await expect(d.locator('[data-visual-hop=cable]')).toContainText('SOURCE → PASS');
 await core('a',2).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]').first()).toContainText('ODC-02');
 await d.locator('[data-visual-close]').click();d=await open();await core('a',1).click();await d.locator('[data-visual-run-trace]').click();
 await expect(d.locator('[data-visual-trace-reason=midspan-cut]')).toBeVisible();
 await expect(d.locator('[data-visual-hop=cable]').first()).toContainText('ODC-02 → PASS');
 await page.screenshot({path:'../docs/test-results/fiber-visual-midspan-trace-fa.png'});
 // Add a genuinely independent endpoint at PASS and connect only the
 // explicitly open side toward SOURCE. The other side remains a gap.
 await d.locator('[data-visual-close]').click();
 const spur=(await api('POST',prefix+'/cables?companyId=test-co',{code:'MID-SPUR',name:'انشعاب آزمایشی',fiberType:'SM',routeColor:'#1257d5',notes:'',construction:'direct',total:4,coreColors:['blue','orange','green','brown']},201)).item;
 const spurRoute=(await api('POST',prefix+'/routes?companyId=test-co',{code:'R-MID-SPUR',name:'مسیر انشعاب',notes:'',allowRepeatedPoints:false,steps:[points[1],points[3]].map(p=>({pointId:p.id})),cableIds:[spur.id]},201)).item;
 d=await open(page,points[1]);await expect(d.locator('[data-midsplice-editor]')).toBeVisible();
 await expect(d.locator('[data-midsplice-end] option')).toHaveCount(1);await d.locator('[data-midsplice-end]').selectOption(spur.id+':start');
 const mcore=(role,n)=>d.locator('[data-midsplice-bank='+role+'][data-midsplice-core="'+n+'"]');
 await expect(mcore('a',2)).toBeDisabled();await expect(d.locator('[data-midsplice-direct=b]')).toBeVisible();
 await mcore('a',1).click();await mcore('b',2).click();await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);
 await expect(d.locator('[data-midsplice-draft]')).toHaveCount(1);await expect(d.locator('[data-midspan-add]')).toBeDisabled();
 // Selecting a queued endpoint is inspection, not a second write. Every
 // rendered wire exits the right/left edges into the central empty gutter.
 await mcore('a',1).click();await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(1);
 await expect(d.locator('[data-midsplice-core][data-midsplice-focused=true]')).toHaveCount(2);
 await expect(d.locator('[data-midsplice-draft]')).toHaveCount(1);
 const gutter=async()=>assert.ok(await d.locator('[data-midsplice-board]').evaluate(board=>{
  const svg=board.querySelector('.fp-midsplice-wires'),sr=svg.getBoundingClientRect();
  const a=[...board.querySelectorAll('[data-midsplice-core][data-midsplice-bank=a]')].map(e=>e.getBoundingClientRect());
  const b=[...board.querySelectorAll('[data-midsplice-core][data-midsplice-bank=b]')].map(e=>e.getBoundingClientRect());
  const lo=Math.max(...a.map(r=>r.right))-sr.left,hi=Math.min(...b.map(r=>r.left))-sr.left;
  const wires=[...svg.querySelectorAll('[data-midsplice-wire]')];
  return hi>lo&&wires.length>0&&wires.every(w=>{const len=w.getTotalLength();return Array.from({length:21},(_,i)=>w.getPointAtLength(len*i/20)).every(p=>p.x>=lo-1&&p.x<=hi+1);});
 }));
 await gutter();await d.locator('[data-midsplice-show-all]').click();await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(0);
 await d.locator('[data-midsplice-undo]').click();await expect(d.locator('[data-midsplice-draft]')).toHaveCount(0);
 await d.locator('[data-midsplice-first]').fill('2');await expect(d.locator('[data-midsplice-summary]')).toContainText('جفت آماده: 1');
 await d.locator('[data-midsplice-range-add]').click();await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);
 await d.locator('[data-midsplice-save]').click();
 await expect(d.locator('[data-midsplice-row]')).toHaveCount(1);await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);await expect(d.locator('[data-midspan-restore]')).toBeDisabled();
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,points[1]);await expect(d.locator('[data-midsplice-row]')).toContainText('MID-SPUR');
 await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);
 await d.locator('[data-midsplice-inspect]').click();await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(1);await gutter();
 // Assign the selected cut-to-end fusion to a real numbered slot in the
 // same cassette view used for ordinary splices; clicking a slot focuses it.
 await d.locator('[data-cassette-add]').click();await d.locator('[data-cassette-code]').fill('MID-CAS');await d.locator('[data-cassette-name]').fill('کاست برش میانی');await d.locator('[data-cassette-capacity]').fill('4');await d.locator('[data-cassette-commit]').click();
 await expect(d.locator('[data-cassette-slot]')).toHaveCount(4);await d.locator('[data-midsplice-inspect]').click();
 await expect(d.locator('[data-cassette-selection]')).toContainText('MID-SPUR');
 await d.locator('[data-cassette-slot="2"]').click();await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();
 await expect(d.locator('[data-cassette-slot="2"]')).toHaveAttribute('data-cassette-splice-kind','midspan-splice');
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,points[1]);
 await expect(d.locator('[data-midsplice-row]')).toContainText('MID-CAS / 2');await d.locator('[data-cassette-slot="2"]').click();
 await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(1);
 await expect(d.locator('[data-cassette-slot="2"]')).toHaveAttribute('data-selected','true');
 await d.locator('[data-cassette-slot="2"]').scrollIntoViewIfNeeded();
 await page.screenshot({path:'../docs/test-results/fiber-midspan-cassette-fa.png'});

 await d.locator('[data-midsplice-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-hop=cable]').last()).toContainText('PASS → DEST');await expect(d.locator('[data-visual-hop=splice]')).toContainText('MID-CAS / 2');
 await page.screenshot({path:'../docs/test-results/fiber-visual-midspan-splice-fa.png'});
 await d.locator('[data-visual-close]').click();d=await open(page,points[0]);await core('a',1).click();await d.locator('[data-visual-run-trace]').click();
 await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-hop=cable]').last()).toContainText('MID-SPUR / 2');
 await d.locator('[data-visual-close]').click();d=await open(page,points[1]);page.once('dialog',x=>x.accept());await d.locator('[data-midsplice-remove]').click();await expect(d.locator('[data-midsplice-row]')).toHaveCount(0);await expect(d.locator('[data-midspan-row]')).toHaveCount(1);
 // A different through cable, rather than a cable end, is now a valid B
 // destination only after recording its cut. Both sides remain explicit.
 await d.locator('[data-visual-close]').click();
 const peer=(await api('POST',prefix+'/cables?companyId=test-co',{code:'MID-PEER',name:'کابل عبوری دوم',fiberType:'SM',routeColor:'#1257d5',notes:'',tubes:[12]},201)).item;
 const peerRoute=(await api('POST',prefix+'/routes?companyId=test-co',{code:'R-MID-PEER',name:'مسیر عبوری دوم',notes:'',allowRepeatedPoints:false,steps:[points[0],points[1],points[3]].map(p=>({pointId:p.id})),cableIds:[peer.id]},201)).item;
 const midData=await api('GET',path(points[1])+'/midspan'),pc=midData.candidates.find(c=>c.cableId===peer.id);
 const pcResult=await api('POST',path(points[1])+'/midspan',{...Object.fromEntries(['cableId','routeId','routeRevision','stepId'].map(k=>[k,pc[k]])),first:2,last:2},201);
 d=await open(page,points[1]);
 const original=(await api('GET',path(points[1])+'/midspan')).cuts.find(c=>c.cableId!==peer.id);
 await d.locator('[data-midsplice-cut]').selectOption(original.id);
 await d.locator('[data-midsplice-side]').selectOption('before');
 await d.locator('[data-midsplice-end]').selectOption('cut:'+pc.stepId+':'+peer.id+':after');
 await mcore('a',1).click();await expect(mcore('b',1)).toBeDisabled();await mcore('b',2).click();
 await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);
 await d.locator('[data-midsplice-save]').click();await expect(d.locator('[data-midsplice-row]')).toContainText('MID-PEER');
 await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,points[1]);
 await d.locator('[data-midsplice-inspect]').click();await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);
 await expect(d.locator('[data-cassette-slot="2"]')).toHaveAttribute('data-occupied','false');
 await d.locator('[data-cassette-slot="3"]').click();await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();
 await expect(d.locator('[data-cassette-slot="3"]')).toHaveAttribute('data-cassette-splice-kind','midspan-cut-pair');
 await d.locator('[data-cassette-slot="3"]').click();await expect(d.locator('[data-midsplice-wire-focused=true]')).toHaveCount(1);
 await d.locator('[data-cassette-release]').click();await d.locator('[data-cassette-review]').click();await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();
 await expect(d.locator('[data-cassette-slot="3"]')).toHaveAttribute('data-occupied','false');await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);

 await expect(d.locator('[data-midspan-restore]')).toHaveCount(2);
 for(const b of await d.locator('[data-midspan-restore]').all())await expect(b).toBeDisabled();
 await page.screenshot({path:'../docs/test-results/fiber-visual-midspan-cut-pair-fa.png'});
 await d.locator('[data-midsplice-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);
 await d.locator('[data-visual-close]').click();d=await open(page,points[1]);
 page.once('dialog',x=>x.accept());await d.locator('[data-midsplice-remove]').click();await expect(d.locator('[data-midsplice-row]')).toHaveCount(0);
 await d.locator('[data-visual-close]').click();await api('DELETE',path(points[1])+'/midspan/'+pcResult.ids[0]);
 const clearPeer=(await api('PUT',prefix+'/routes/'+peerRoute.id,{revision:peerRoute.revision,code:peerRoute.code,name:peerRoute.name,notes:peerRoute.notes,allowRepeatedPoints:peerRoute.allowRepeatedPoints,steps:peerRoute.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[]})).item;
 await api('DELETE',prefix+'/routes/'+peerRoute.id,{revision:clearPeer.revision});await api('DELETE',prefix+'/cables/'+peer.id,{revision:peer.revision});d=await open(page,points[1]);


 // Connect the existing open core directly to an explicit rear duplex socket.
 await d.locator('[data-visual-close]').click();
 const midPanel=await api('POST',path(points[1])+'/panels',{code:'MID-PANEL',name:'پنل برش میانی',adapters:2,duplex:true},201);
 d=await open(page,points[1]);
 await d.locator('[data-midsplice-cut]').selectOption(original.id);
 await d.locator('[data-midsplice-side]').selectOption('before');
 await d.locator('[data-midsplice-end]').selectOption('panel:'+midPanel.id+':rear');
 await expect(d.locator('[data-midsplice-panel-port]')).toHaveCount(4);
 await mcore('a',1).click();await d.locator('[data-midsplice-panel-port="2"]').click();
 await expect(d.locator('[data-midsplice-wire=draft]')).toHaveCount(1);
 await expect(d.locator('[data-midsplice-drafts]')).toContainText('MID-PANEL');
 await d.locator('[data-midsplice-save]').click();
 await expect(d.locator('[data-midsplice-row]')).toContainText('MID-PANEL');
 await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);
 await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,points[1],'termination');
 await d.locator('[data-midsplice-inspect]').click();await expect(d.locator('[data-midsplice-wire=saved]')).toHaveCount(1);
 await expect(d.locator('[data-midsplice-panel-port="2"]')).toHaveAttribute('data-connected','true');
 await page.screenshot({path:'../docs/test-results/fiber-visual-midspan-panel-fa.png'});
 await d.locator('[data-visual-face]').selectOption('rear');
 await d.locator('[data-visual-panel="'+midPanel.id+'"] [data-visual-port="2"]').click();
 await d.locator('[data-visual-run-trace]').click();
 await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(1);
 await expect(d.locator('[data-visual-hop=cable]')).toContainText('PASS → SOURCE');
 await d.locator('[data-visual-close]').click();d=await open(page,points[1]);
 page.once('dialog',x=>x.accept());await d.locator('[data-midsplice-remove]').click();
 await expect(d.locator('[data-midsplice-row]')).toHaveCount(0);await expect(d.locator('[data-midspan-row]')).toHaveCount(1);
 await d.locator('[data-visual-close]').click();
 await api('DELETE',path(points[1])+'/panels/'+midPanel.id+'?revision=1');
 d=await open(page,points[1]);

 page.once('dialog',x=>x.accept());await d.locator('[data-midspan-restore]').click();
 await expect(d.locator('[data-midspan-row]')).toHaveCount(0);assert.equal((await api('GET',path(points[1])+'/midspan')).cuts.length,0);
 await d.locator('[data-visual-close]').click();
 const clearedSpur=(await api('PUT',prefix+'/routes/'+spurRoute.id,{revision:spurRoute.revision,code:spurRoute.code,name:spurRoute.name,notes:spurRoute.notes,allowRepeatedPoints:spurRoute.allowRepeatedPoints,steps:spurRoute.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[]})).item;
 await api('DELETE',prefix+'/routes/'+spurRoute.id,{revision:clearedSpur.revision});await api('DELETE',prefix+'/cables/'+spur.id,{revision:spur.revision});
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);d=await open();await expect(d.locator('[data-visual-cable-select=b]')).toBeVisible();await core('a',1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-row=saved]')).toHaveCount((await api('GET',path(odc))).links.length);
 await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));assert.ok(await d.evaluate(e=>e.scrollWidth<=e.clientWidth+1));await page.screenshot({path:'../docs/test-results/fiber-visual-batch-dark-en.png'});await d.locator('[data-visual-close]').click();
 const foreign=await api('POST','/api/companies',{name:'Private batch scope'},201),hidden=(await api('POST',prefix+'/points?companyId='+foreign.id,{code:'HIDDEN',name:'Hidden point',kind:'odc',status:'planned',location:'',notes:''},201)).item;
 await api('POST','/api/users',{username:'visual-reader',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);const viewer=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});await api('POST','/api/auth/login',{username:'visual-reader',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');const vd=await open(vp);await core('a',1,vp).click();await vd.locator('[data-visual-run-trace]').click();await expect(vd.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(vd.locator('[data-visual-save]')).toBeDisabled();await expect(vd.locator('[data-visual-disconnect]')).toBeDisabled();await expect(vd.locator('[data-cassette-add]')).toBeDisabled();await expect(vd.locator('[data-connection-editor]')).toBeHidden();await expect(vd.locator('[data-connection-text-add]')).toBeDisabled();
 await expect(vd.locator('[data-connection-edit-saved]')).toHaveCount(0);await expect(vd.locator('[data-connection-convert-saved]')).toHaveCount(0);await expect(vd.locator('[data-saved-bulk-select]')).toHaveCount(0);await expect(vd.locator('[data-saved-bulk-editor]')).toBeHidden();
 await vd.locator('[data-visual-inspect="'+patchResult.cords[0].id+'"]').click();await expect(vd.locator('[data-visual-mode]')).toHaveValue('patch-cord');await expect(vd.locator('[data-visual-patch-details]')).toBeHidden();await vd.locator('[data-visual-run-trace]').click();await expect(vd.locator('[data-visual-hop=patch-cord]')).toHaveCount(1);await expect(vd.locator('[data-visual-save]')).toBeDisabled();
 await api('POST',path(odc)+'/batches',{connections:[{a:spec(a,80),b:spec(b,80)}]},403,viewer.request);await api('GET',path(hidden),null,404,viewer.request);await viewer.close();
 // Direct drop: real Persian form, explicit non-default colors, no tube,
 // two independent panel locations and one atomic batch per location.
 await page.setViewportSize({width:1440,height:1100});await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption('test-co');
 await page.locator('#fpNew').click();await page.locator('#fpField-code').fill('DROP-4');await page.locator('#fpField-name').fill('دراپ آزمایشی');
 await page.locator('#fpField-construction').selectOption('direct');await page.locator('#fpField-directTotal').selectOption('4');
 for(const [i,color] of ['green','blue','orange','brown'].entries())await page.locator('[data-direct-color="'+(i+1)+'"]').selectOption(color);
 await page.locator('#fpPreviewProfile').click();await expect(page.locator('[data-preview-direct-core]')).toHaveCount(4);await expect(page.locator('[data-preview-tube]')).toHaveCount(0);
 await page.locator('#fpConfirmProfile').check();await page.locator('.fp-dialog button[type=submit]').click();await page.locator('.fp-dialog').waitFor({state:'detached'});
 const drop=(await api('GET',prefix+'/cables?companyId=test-co&q=DROP-4')).items[0];assert.deepEqual(drop.profile.coreColors,['green','blue','orange','brown']);assert.deepEqual(drop.profile.tubes,[]);
 await expect(page.locator('[data-direct-cores] [data-core]')).toHaveCount(4);await expect(page.locator('#fpTubeOverview')).toHaveCount(0);
 await page.locator('[data-core="3"]').click();await expect(page.locator('#fpCoreInfo')).toContainText('نارنجی');
 await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption('test-co');await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('R-DROP-4');await page.locator('#fpPlantName').fill('مسیر دراپ');
 for(const point of [odc,points[3]])await page.locator('[data-add-point="'+point.id+'"]').click();await page.locator('[data-add-cable="'+drop.id+'"]').click();await page.locator('.fp-plant-dialog button[type=submit]').click();await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
 const dropPanels=[];for(const [i,point] of [odc,points[3]].entries())dropPanels.push(await api('POST',path(point)+'/panels',{code:'DROP-P'+i,name:'پنل دراپ '+i,adapters:i?2:4,duplex:!!i},201));
 const openDrop=async i=>{const dialog=await open(page,[odc,points[3]][i],'termination');await dialog.locator('[data-visual-cable-select=a]').selectOption(drop.id+(i?':end':':start'));await dialog.locator('[data-visual-face]').selectOption('rear');await expect(dialog.locator('[data-direct-core-bank=a] [data-visual-core]')).toHaveCount(4);await expect(dialog.locator('[data-visual-tube-role=a]')).toHaveCount(0);return dialog;};
 const saveDrop=async(i,count)=>{const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path([odc,points[3]][i])+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201,await r.text());assert.equal((await r.json()).count,count);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);};
 const queueDrop=async(i,n)=>{await d.locator('[data-direct-core-bank=a] [data-visual-core="'+n+'"]').click();await d.locator('[data-visual-panel="'+dropPanels[i].id+'"] [data-visual-port="'+n+'"]').click();};
 for(let i=0;i<2;i++){d=await openDrop(i);for(let n=1;n<=4;n++)await queueDrop(i,n);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(4);await saveDrop(i,4);await d.locator('[data-visual-close]').click();}
 const traceDrop=(i,n)=>api('GET',path([odc,points[3]][i])+'/trace?'+new URLSearchParams({panelId:dropPanels[i].id,port:n,face:'rear'}));
 for(let i=0;i<2;i++)for(let n=1;n<=4;n++){const {hops}= (await traceDrop(i,n)).directions[0];const hop=hops.find(h=>h.kind==='cable');assert.equal(hop.cableId,drop.id);assert.equal(hop.core,n);assert.equal(hop.tube,null);assert.equal(hop.coreColor,drop.profile.coreColors[n-1]);assert.equal(hops.at(-1).panelId,dropPanels[1-i].id);assert.equal(hops.at(-1).port,n);}
 await page.reload();d=await openDrop(1);await expect(d.locator('[data-visual-row=saved]').filter({hasText:'DROP-4'})).toHaveCount(4);
 await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(4);await expect(d.locator('[data-visual-cables]')).not.toContainText('null');
 const wireEnds=await d.locator('[data-visual-wire=saved]').evaluateAll(lines=>lines.map(line=>{
  const board=line.closest('.fp-visual-board'),r=board.getBoundingClientRect(),key=line.dataset.wireB,p=[...board.querySelectorAll('[data-visual-key]')].find(e=>e.dataset.visualKey===key),pr=p.getBoundingClientRect(),[x,y]=line.dataset.wireEnd.split(',').map(Number);
  return {x:x+r.left,y:y+r.top,l:pr.left,r:pr.right,t:pr.top,b:pr.bottom,port:Number(p.dataset.visualPort),path:line.getAttribute('d')};
 }));
 for(const w of wireEnds){if(w.port%2)assert.ok(Math.abs(w.x-w.l)<1&&w.y>w.t&&w.y<w.b);else assert.ok(Math.abs(w.y-w.b)<1&&w.x>w.l&&w.x<w.r);}
 assert.equal(new Set(wireEnds.map(w=>w.path)).size,4);
 await d.locator('[data-direct-core-bank=a] [data-visual-core="1"]').click();await expect(d.locator('[data-wire-focused=true]')).toHaveCount(1);await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable][data-visual-core-color=green]')).toHaveCount(1);await d.locator('[data-visual-all-wires]').click();
 await page.screenshot({path:'../docs/test-results/fiber-visual-direct-drop-fa.png'});await d.locator('[data-direct-core-bank=a] [data-visual-core="3"]').click();page.once('dialog',x=>x.accept());await d.locator('[data-visual-disconnect]').click();await expect(d.locator('[data-visual-row=saved]').filter({hasText:'DROP-4'})).toHaveCount(3);
 assert.notEqual((await traceDrop(0,3)).directions[0].hops.at(-1).panelId,dropPanels[1].id);assert.equal((await traceDrop(0,4)).directions[0].hops.at(-1).panelId,dropPanels[1].id);
 await queueDrop(1,3);await saveDrop(1,1);assert.equal((await traceDrop(0,3)).directions[0].hops.at(-1).panelId,dropPanels[1].id);await d.locator('[data-visual-close]').click();
 // Three real, independent cable ends at a synthetic splitter enclosure.
 const spPoint=(await api('POST',prefix+'/points?companyId=test-co',{code:'SPL-POINT',name:'نقطه اسپلیتر آزمایشی',kind:'odc',status:'planned',location:'',notes:''},201)).item;
 const spCables=[];
 for(let i=0;i<3;i++){const c=(await api('POST',prefix+'/cables?companyId=test-co',{code:'SPL-C'+i,name:'کابل آزمایشی '+i,fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]},201)).item;spCables.push(c);
  await api('POST',prefix+'/routes?companyId=test-co',{code:'SPL-R'+i,name:'مسیر آزمایشی '+i,notes:'',allowRepeatedPoints:false,steps:(i?[spPoint,points[3]]:[points[0],spPoint]).map(p=>({pointId:p.id})),cableIds:[c.id]},201);}
 const mapNow=(await api('GET',prefix+'/maps/'+map.id)).item;
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:mapNow.revision,placements:[...mapNow.placements.map(p=>({pointId:p.pointId,x:p.x,y:p.y})),{pointId:spPoint.id,x:.5,y:.65}]})).item;
 d=await open(page,spPoint);await d.locator('[data-open-splitters]').click();let sd=page.locator('[data-splitter-dialog]');
 await sd.getByText('افزودن اسپلیتر فیزیکی').click();await sd.locator('[data-splitter-code]').fill('SPL-01');await sd.locator('[data-splitter-name]').fill('اسپلیتر ۱ به ۴');await sd.locator('[data-splitter-ratio]').selectOption('4');await sd.locator('[data-splitter-create]').click();await expect(sd.locator('[data-splitter-port]')).toHaveCount(5);
 const spCore=[1,2,4],spColors=['blue','orange','brown'];
 const checkSplitterWires=async(dialog,state)=>{
  const wires=dialog.locator('[data-splitter-wire="'+state+'"]');
  await expect(wires).toHaveCount(3);
  assert.deepEqual(await wires.evaluateAll(items=>items.map(x=>[Number(x.dataset.splitterWirePort),Number(x.dataset.splitterWireCore),x.dataset.splitterWireColor,getComputedStyle(x).borderInlineStartStyle])),spCore.map((n,i)=>[i,n,spColors[i],state==='draft'?'dashed':'solid']));
  for(let i=0;i<3;i++)await expect(dialog.locator('[data-splitter-tip="'+i+'"]')).toContainText('SPL-C'+i);
  await expect(dialog.locator('[data-splitter-column="3"] [data-splitter-wire]')).toHaveCount(0);
  await expect(dialog.locator('[data-splitter-column="4"] [data-splitter-wire]')).toHaveCount(0);
 };
 for(let i=0;i<3;i++){await sd.locator('[data-splitter-port="'+i+'"]').click();await sd.locator('[data-splitter-cable]').selectOption(spCables[i].id+(i?':start':':end'));await sd.locator('[data-splitter-core="'+spCore[i]+'"]').click();await expect(sd.locator('[data-splitter-wire=draft]')).toHaveCount(i+1);}
 await checkSplitterWires(sd,'draft');await sd.locator('[data-splitter-tip="0"]').click();await expect(sd.locator('[data-splitter-wire-focused=true]')).toHaveAttribute('data-splitter-wire-port','0');await expect(sd.locator('[data-splitter-row-focused=true]')).toHaveAttribute('data-splitter-row','0');await expect(sd.locator('[data-splitter-core="3"]')).toBeDisabled();
 await expect(sd.locator('[data-splitter-count]')).toContainText('3');await page.screenshot({path:'../docs/test-results/fiber-splitter-draft-wires-fa.png'});await sd.locator('[data-splitter-save]').click();await expect(sd.locator('[data-splitter-count]')).toContainText('0');await expect(sd.locator('[data-splitter-port][data-socket-state=connected]')).toHaveCount(3);await checkSplitterWires(sd,'saved');
 await sd.locator('[data-splitter-close]').click();await d.locator('[data-visual-close]').click();await page.reload();d=await open(page,spPoint);await d.locator('[data-open-splitters]').click();sd=page.locator('[data-splitter-dialog]');await expect(sd.locator('[data-splitter-port][data-socket-state=connected]')).toHaveCount(3);await checkSplitterWires(sd,'saved');
 await sd.locator('[data-splitter-port="2"]').click();await expect(sd.locator('[data-splitter-wire-focused=true]')).toHaveAttribute('data-splitter-wire-port','2');await expect(sd.locator('[data-splitter-row-focused=true]')).toContainText('SPL-C2');await expect(sd.locator('[data-splitter-core="3"]')).toHaveCount(0);
 await page.screenshot({path:'../docs/test-results/fiber-splitter-fa.png'});await sd.locator('[data-splitter-trace="0"]').click();await expect(d.locator('[data-visual-hop=splitter]')).toHaveCount(4);await expect(d.locator('[data-visual-trace-reason=splitter-open]')).toHaveCount(2);await expect(d.locator('[data-distance-locator]')).toHaveCount(0);await d.locator('[data-visual-close]').click();
 const wide=await api('POST',path(spPoint)+'/splitters',{code:'WIDE-32',name:'Wide splitter',outputs:32},201);
 d=await open(page,spPoint);await d.locator('[data-open-splitters]').click();await sd.locator('[data-splitter-select]').selectOption(wide.id);
 await page.setViewportSize({width:430,height:1000});await expect(sd.locator('[data-splitter-port]')).toHaveCount(33);await expect(sd.locator('[data-splitter-wire]')).toHaveCount(0);
 const geometry=await sd.locator('.fp-splitter-device').evaluate(el=>({scroll:el.scrollWidth>el.clientWidth,first:el.querySelector('[data-splitter-port="0"]').getBoundingClientRect().top,last:el.querySelector('[data-splitter-port="32"]').getBoundingClientRect().top}));
 assert.ok(geometry.scroll);assert.equal(geometry.first,geometry.last);await sd.locator('[data-splitter-port="32"]').click();await expect(sd.locator('[data-splitter-port="32"]')).toHaveAttribute('aria-pressed','true');await sd.locator('[data-splitter-close]').click();await d.locator('[data-visual-close]').click();await page.setViewportSize({width:1440,height:1100});
 const splitterViewer=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}});await api('POST','/api/auth/login',{username:'visual-reader',password:'ReadOnly-Test-123'},200,splitterViewer.request);
 const svp=await splitterViewer.newPage();await svp.goto('/');const svd=await open(svp,spPoint);await svd.locator('[data-open-splitters]').click();const sv=svp.locator('[data-splitter-dialog]');
 await checkSplitterWires(sv,'saved');await sv.locator('[data-splitter-tip="1"]').click();await expect(sv.locator('[data-splitter-row-focused=true]')).toContainText('SPL-C1');await expect(sv.locator('[data-splitter-save]')).toHaveCount(0);await expect(sv.locator('[data-splitter-detach]')).toHaveCount(0);await expect(sv.locator('[data-splitter-cable]')).toHaveCount(0);await splitterViewer.close();
 assert.deepEqual(errors,[]);await writeFile('../docs/test-results/fiber-visual-browser-result.json',JSON.stringify({status:'passed',splitterThreePortsAndTwoOpenBranches:true,splitterDraftSavedColoredWires:true,splitterFocusedPortAndTable:true,splitterWideSingleRowAndViewer:true,directDropFourIndependentLanes:true,separatedDuplexWireAnchors:true,spliceTwoProfileColors:true,selectedWireHighlight:true,coloredTrace:true,crossImageMapTrace:true,geographicTraceSharedPointNavigation:true,geographicTraceNoDefaultExternalTiles:true,traceMapGapAndAccessRefresh:true,...patchResult.checks,ordinaryPersianCableAndRouteCreation:true,independentCables:true,atomicFourAndTwelvePairs:true,textAndGraphicQueue:true,duplicateCableNames:true,draftEditing:true,savedEditing:true,savedEditCancelUndo:true,savedEditMixedAtomicSave:true,savedBulkTsvSwapAndConflict:true,savedExplicitTypeConversion:true,savedEditCassettePersistence:true,savedEditConcurrentConflict:true,savedEditFrontRearReopen:true,tsvAtomicValidation:true,textPanelFrontRear:true,search:true,persistence:true,conflictNoPartialWrite:true,frontRear:true,scopeViewer:true,gapPreservesGeometry:true,errors},null,2));await browser.close();browser=null;
}catch(e){if(page)await page.screenshot({path:'../docs/test-results/fiber-visual-failure.png',fullPage:true}).catch(()=>{});throw e;}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
