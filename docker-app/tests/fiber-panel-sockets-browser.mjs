import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';
const base='http://127.0.0.1:18897',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18897'},stdio:['ignore','pipe','pipe']});
let output='',browser;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-3000))),40000);
  for(const stream of [runner.stdout,runner.stderr])stream.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code+': '+output.slice(-3000)));});
 });
 await mkdir('../docs/test-results',{recursive:true});browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1100}}),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200,client=context.request)=>{
  const r=await client.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,method+' '+path+' '+await r.text());return r.json();
 };
 await api('POST','/api/auth/login',{username:'test-admin',password:'Test-Password-01'});
 const points=[];for(const code of ['ORIGIN','RACK'])points.push((await api('POST',prefix+'/points?companyId=test-co',{code,name:code+' نمونه',kind:'rack',status:'planned',location:'Synthetic socket fixture',notes:''},201)).item);
 const cable=(await api('POST',prefix+'/cables?companyId=test-co',{code:'F1',name:'Socket fixture cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]},201)).item;
 await api('POST',prefix+'/routes?companyId=test-co',{code:'R1',name:'Fixture route',notes:'',allowRepeatedPoints:false,steps:points.map(p=>({pointId:p.id})),cableIds:[cable.id]},201);
 const path=prefix+'/optical/'+points[1].id,panel=await api('POST',path+'/panels',{code:'ODF3',name:'Independent socket fixture',adapters:3,duplex:true},201),end=(await api('GET',path)).ends[0];
 const mapping=(core,port,face)=>({a:Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]]),['first',core],['last',core]]),b:{panelId:panel.id,first:port,last:port,...(face===undefined?{}:{panelFace:face})}});
 await page.goto('/');await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 const open=async(p=page)=>{
  await p.locator('button.module-nav-link[data-module-id="fiber-planner"]').click();await p.locator('[data-fp-tab=points]').click();
  await p.locator('#fpPlantCompany option[value="test-co"]').waitFor({state:'attached'});await p.locator('#fpPlantCompany').selectOption('test-co');
  await p.locator('[data-plant-id="'+points[1].id+'"]').click();await p.locator('[data-optical-point] > button').click();await p.locator('[data-panel-view-face]').waitFor({state:'attached'});
 };
 await open();const root=page.locator('[data-optical-point]'),details=root.locator('[data-optical-panel="'+panel.id+'"]'),viewFace=details.locator('[data-panel-view-face]'),trace=root.locator('[data-optical-trace]'),save=root.locator('[data-optical-save]'),check=root.locator('[data-optical-confirm]'),preview=root.locator('[data-optical-preview]');
 const port=n=>details.locator('[data-panel-port="'+n+'"]'),formFace=root.getByRole('combobox',{name:'Destination panel face',exact:true});
 const reveal=async()=>{if(!await details.evaluate(e=>e.open))await details.locator('> summary').click();};
 const form=async(core,n,face)=>{
  await root.getByRole('combobox',{name:'Destination cable / panel',exact:true}).selectOption('p0');
  await root.getByRole('spinbutton',{name:'First core',exact:true}).fill(String(core));await root.getByRole('spinbutton',{name:'Last core',exact:true}).fill(String(core));
  await root.getByRole('spinbutton',{name:'First destination core/port',exact:true}).fill(String(n));await root.getByRole('spinbutton',{name:'Last destination core/port',exact:true}).fill(String(n));await formFace.selectOption(face);
 };
 const review=async()=>{await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(preview.locator('tbody tr')).toHaveCount(1);await check.check();await expect(save).toBeEnabled();};
 const submit=async(status=201)=>{const [r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/links')&&r.request().method()==='POST'),save.click()]);assert.equal(r.status(),status,await r.text());await expect(save).toBeDisabled();};
 await expect(formFace).not.toBeVisible();
 // Face is part of the exact reviewed request, including changes made without an input event.
 await form(1,3,'rear');await review();await expect(preview).toContainText('Port 3 · upper · Rear');await formFace.selectOption('front');await expect(check).not.toBeChecked();await expect(save).toBeDisabled();await expect(preview.locator('tbody tr')).toHaveCount(0);
 await formFace.selectOption('rear');await review();await formFace.evaluate(e=>{e.value='front';});await save.click();await expect(save).toBeDisabled();assert.equal((await api('GET',path)).links.length,0);
 await formFace.selectOption('rear');await review();await submit();await expect(root.locator('[data-optical-link]')).toHaveCount(1);
 await reveal();await expect(viewFace).toHaveValue('front');await expect(port(3)).toHaveAttribute('data-socket-occupied','false');await expect(details.locator('[data-panel-delete]')).toBeDisabled();
 await port(3).click();await expect(trace.locator('[data-trace-kind]')).toHaveCount(1);await viewFace.selectOption('rear');await expect(trace.locator('[data-trace-kind]')).toHaveCount(0);await expect(port(3)).toHaveAttribute('data-socket-occupied','true');await port(3).click();await expect(trace).toContainText('Core 1');
 // Opposite faces of the same numbered port can be attached and survive reload.
 await form(2,3,'front');await review();await submit();await expect(root.locator('[data-optical-link]')).toHaveCount(2);
 const paired=(await api('GET',path)).links;assert.deepEqual(paired.map(l=>[l.a.core,l.b.port,l.panelFace]).sort((a,b)=>a[0]-b[0]),[[1,3,'rear'],[2,3,'front']]);
 await page.reload();await open();await reveal();await port(3).click();await expect(trace).toContainText('Core 2');await expect(trace.locator('[data-trace-kind]')).toHaveCount(2);await viewFace.selectOption('rear');await port(3).click();await expect(trace).toContainText('Core 1');assert.deepEqual((await api('GET',path)).links,paired);
 await form(3,3,'front');await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(root.locator('[data-optical-review-status]')).toContainText('already connected');await expect(check).toBeDisabled();
 // A later writer claims the same face; the rejected form retains its values and loses confirmation.
 await form(3,4,'rear');await review();await api('POST',path+'/links',mapping(4,4,'rear'),201);await submit(409);await expect(formFace).toHaveValue('rear');await expect(root.getByRole('spinbutton',{name:'First core',exact:true})).toHaveValue('3');await expect(check).not.toBeChecked();assert.equal((await api('GET',path)).links.length,3);
 await root.locator('> button').click();await expect(root.locator('[data-optical-link]')).toHaveCount(3);await form(3,4,'front');await review();await submit();await expect(root.locator('[data-optical-link]')).toHaveCount(4);
 // Old face-less records remain conservative until a reviewed assignment frees one socket.
 await api('POST',path+'/links',mapping(5,5),201);await root.locator('> button').click();await expect(root.locator('[data-optical-link]')).toHaveCount(5);await reveal();
 for(const face of ['front','rear']){await viewFace.selectOption(face);await expect(port(5)).toHaveAttribute('data-socket-occupied','true');await expect(port(5)).toContainText('Face unknown');}
 await form(6,5,'front');await root.getByRole('button',{name:'Preview rows',exact:true}).click();await expect(root.locator('[data-optical-review-status]')).toContainText('already connected');
 const legacy=(await api('GET',path)).links.find(l=>l.b.port===5);await root.locator('[data-face-choice="'+legacy.id+'"]').selectOption('rear');page.once('dialog',d=>d.accept());await root.locator('[data-face-save="'+legacy.id+'"]').click();await expect(root.locator('[data-termination-face="'+legacy.id+'"]')).toHaveText('Rear');await reveal();await viewFace.selectOption('front');await expect(port(5)).toHaveAttribute('data-socket-occupied','false');await viewFace.selectOption('rear');await expect(port(5)).toHaveAttribute('data-socket-occupied','true');
 // A trace response for front cannot overwrite a newer rear selection of the same port.
 const traceUrl='**'+path+'/trace?*';let release,readyResolve;const ready=new Promise(r=>{readyResolve=r;});
 await page.route(traceUrl,async r=>{if(new URL(r.request().url()).searchParams.get('face')==='front'){const response=await r.fetch();release=()=>r.fulfill({response});readyResolve();}else await r.continue();});
 await viewFace.selectOption('front');await port(3).click();await ready;await viewFace.selectOption('rear');await port(3).click();await expect(trace).toContainText('Core 1');await release();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await expect(trace).toContainText('Core 1');await expect(trace).not.toContainText('Core 2');await expect(port(3)).toHaveAttribute('aria-pressed','true');await page.unroute(traceUrl);
 await details.scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-sockets-en.png',fullPage:true});
 // The saved faces are visible and keyboard-operable in Persian and narrow dark mode.
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await open();await reveal();await viewFace.selectOption('rear');await port(3).focus();await page.keyboard.press('Enter');await expect(trace).toContainText('کور 1');await expect(trace).toContainText('پشت');
 await details.scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-sockets-fa.png',fullPage:true});await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await viewFace.selectOption('front');await port(3).focus();await page.keyboard.press('Enter');await expect(trace).toContainText('کور 2');await expect(trace).toContainText('جلو');await details.scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-sockets-mobile.png',fullPage:true});
 // Scoped viewers see both faces and trace independently, without write controls or data changes.
 const beforeViewer=await api('GET',path);await api('POST','/api/users',{username:'socket-viewer',password:'ReadOnly-Test-123',role:'viewer',companyIds:['test-co'],moduleIds:['fiber-planner']},201);
 const viewer=await browser.newContext({baseURL:base});await api('POST','/api/auth/login',{username:'socket-viewer',password:'ReadOnly-Test-123'},200,viewer.request);const vp=await viewer.newPage();vp.on('pageerror',e=>errors.push(e.message));await vp.goto('/');await open(vp);await vp.locator('[data-optical-panel] > summary').click();
 for(const [face,core] of [['rear','1'],['front','2']]){await vp.locator('[data-panel-view-face]').selectOption(face);await vp.locator('[data-panel-port="3"]').click();await expect(vp.locator('[data-optical-trace]')).toContainText(new RegExp('(Core|کور) '+core));}
 await expect(vp.locator('[data-optical-save],[data-face-save],[data-panel-delete],[data-optical-disconnect]')).toHaveCount(0);await api('POST',path+'/links',mapping(6,6,'front'),403,viewer.request);assert.deepEqual(await api('GET',path),beforeViewer);await viewer.close();
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-sockets-browser-result.json',JSON.stringify({status:'passed',checks:['Changing destination face invalidates exact preview and silent value changes cannot submit','Rear-only attachment leaves front empty and still blocks panel deletion','Front and rear on the same duplex position persist and trace distinct cable cores','Same-face preview conflicts and concurrent server conflicts retain draft without partial records','Unknown legacy face occupies both until explicit reviewed reassignment','Late front trace cannot overwrite newer rear selection of the same port','Persian keyboard and narrow dark face selection show saved per-face traces','Scoped viewer can read both sockets but cannot write; records unchanged'],errors},null,2));
 console.log('PASS Fiber panel sockets: independent occupancy, review, persistence, face traces, conflicts, legacy claims and scoped viewer');
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
