import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium,expect} from 'playwright/test';

const base='http://127.0.0.1:18898',prefix='/api/fiber-planner';
const runner=spawn(process.execPath,['tests/helpers/embedded-server.mjs'],{cwd:new URL('..',import.meta.url).pathname,env:{...process.env,EMS_TEST_PORT:'18898'},stdio:['ignore','pipe','pipe']});
let output='',browser,page;
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Startup timeout: '+output.slice(-2000))),40000);
  for(const stream of [runner.stdout,runner.stderr])stream.on('data',c=>{output+=c;if(output.includes('TEST_FIXTURES_READY')){clearTimeout(timer);resolve();}});
  runner.on('exit',code=>{clearTimeout(timer);reject(new Error('Startup exited '+code));});
 });
 await mkdir('../docs/test-results',{recursive:true});
 browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage'],...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
 const context=await browser.newContext({baseURL:base,viewport:{width:1440,height:1000}}),errors=[],checks=[];page=await context.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 const api=async(method,path,body,status=200)=>{const r=await context.request.fetch(path,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,await r.text());return r.json();};
 await api('POST','/api/auth/login',{username:'test-admin',password:'Test-Password-01'});
 const point=(await api('POST',prefix+'/points?companyId=test-co',{code:'LAYOUT-RACK',name:'Viewport rack',kind:'rack',status:'planned',location:'Synthetic fixture',notes:''},201)).item;
 const path=prefix+'/optical/'+point.id,panel=await api('POST',path+'/panels',{code:'LAYOUT-ODF',name:'Viewport panel',adapters:12,duplex:true},201);
 await page.goto('/');await page.locator('#languageSelect').waitFor();
 if(await page.locator('#languageSelect').inputValue()!=='en')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);
 const shellStyle=()=>page.evaluate(()=>{const css=s=>getComputedStyle(document.querySelector(s));return {app:css('#appView').overflow,workspace:css('.workspace').display,page:css('#page').overflow,header:css('.topbar').position,sidebar:css('.sidebar').overflowY};});
 const originalShell=await shellStyle();
 const open=async()=>{
  await page.locator('[data-module-id="fiber-planner"]').click();await page.locator('[data-fp-tab=points]').click();await page.locator('#fpPlantCompany').selectOption('test-co');
  await page.locator('[data-plant-id="'+point.id+'"]').click();await page.locator('[data-optical-point] > button').click();await page.locator('[data-optical-panel="'+panel.id+'"] > summary').click();
 };
 await open();
 const details=()=>page.locator('[data-optical-panel="'+panel.id+'"]');
 const visibleCenter=async locator=>{
  await locator.scrollIntoViewIfNeeded();
  const result=await locator.evaluate(el=>{const r=el.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {hit:!!at&&(at===el||el.contains(at)),top:r.top,bottom:r.bottom};});
  assert.ok(result.hit,'Control is covered at its visible center: '+JSON.stringify(result));
 };
 const geometry=()=>page.evaluate(()=>{
  const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,height:r.height};};
  const footer=box('.sidebar'),header=box('.topbar'),main=box('#page');
  const nav=[...document.querySelectorAll('.sidebar .navbtn,.sidebar .nav-group > summary')].filter(el=>el.getClientRects().length).map(el=>{const r=el.getBoundingClientRect();return {label:el.textContent.trim(),top:r.top,bottom:r.bottom};});
  const sidebar=document.querySelector('.sidebar');
  return {footer,header,main,nav,sidebarWidth:sidebar.clientWidth,sidebarScrollWidth:sidebar.scrollWidth,width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight};
 });
 // Start narrow to reproduce the original stacked module navigation spilling over the form.
 for(const [width,height,lang,theme] of [[430,1000,'en','light'],[360,740,'fa','dark'],[800,900,'fa','dark'],[1440,1000,'en','light']]){
  await page.setViewportSize({width,height});
  if(await page.locator('#languageSelect').inputValue()!==lang){await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(lang)]);await open();}
  if(width===800)await open();
  await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
  const g=await geometry();
  if(width<=760)for(const item of g.nav)assert.ok(item.top>=g.footer.top-1&&item.bottom<=g.footer.bottom+1,'Mobile navigation spills outside its reserved bar: '+JSON.stringify({item,footer:g.footer}));
  if(width>760)assert.ok(g.sidebarScrollWidth<=g.sidebarWidth+1,'Sidebar labels escape the narrow navigation: '+JSON.stringify(g));
  assert.ok(g.main.top>=g.header.bottom-1,'Content starts underneath the header');
  assert.ok(g.main.bottom<=(width<=760?g.footer.top:g.height)+1,'Scrollable content extends behind navigation');
  assert.ok(g.documentWidth<=width+1&&g.documentHeight<=height+1,'Fiber content escapes the viewport');
  await details().locator('[data-panel-edit]').click();const name=details().locator('[data-panel-name]');
  await visibleCenter(name);await name.click();await name.fill('Viewport '+width+' '+lang);
  const save=details().locator('[data-panel-save]');await visibleCenter(save);await save.click();
  await expect(details().locator('> summary')).toContainText('Viewport '+width+' '+lang);await details().locator('> summary').click();
  const last=details().locator('[data-panel-port="24"]');await visibleCenter(last);await last.click();
  await expect(page.locator('[data-optical-trace]')).toContainText(lang==='fa'?'پورت 24':'Port 24');
  const end=await geometry();assert.equal(end.header.top,g.header.top);assert.equal(end.footer.top,g.footer.top);
  await details().locator('[data-panel-edit]').click();await visibleCenter(details().locator('[data-panel-name]'));
  await page.screenshot({path:'../docs/test-results/fiber-layout-'+width+'-'+lang+'-'+theme+'.png',fullPage:true});
  await details().locator('[data-panel-cancel]').click();
  checks.push({width,height,lang,theme,unobscuredEditSavePort:true,boundedViewport:true,...(width>760?{sidebarFits:true}:{})});
 }
 // Collapsing the desktop sidebar must keep the same content scroll boundary.
 await page.locator('#sidebarToggle').click();await expect(page.locator('#appView')).toHaveClass(/sidebar-collapsed/);await visibleCenter(details().locator('[data-panel-port="24"]'));
 await page.locator('#sidebarToggle').click();
 // The stylesheet remains loaded, but no layout override may survive leaving Fiber.
 await page.locator('#companiesButton').click();await expect(page.locator('#page > .fp-shell')).toHaveCount(0);assert.deepEqual(await shellStyle(),originalShell);
 await open();await expect(details().locator('> summary')).toContainText('Viewport 1440 en');
 const saved=await api('GET',path);assert.equal(saved.panels.length,1);assert.equal(saved.panels[0].id,panel.id);assert.equal(saved.panels[0].adapters,12);assert.equal(saved.panels[0].duplex,true);assert.equal(saved.links.length,0);
 assert.deepEqual(errors,[]);
 await writeFile('../docs/test-results/fiber-layout-browser-result.json',JSON.stringify({status:'passed',checks,desktopCollapse:true,otherViewStylesRestored:true,errors},null,2));
 console.log('PASS Fiber viewport: unobscured edit/save/trace, bounded scrolling, mobile navigation, desktop collapse and restored non-Fiber styles');
}catch(error){
 if(page)await page.screenshot({path:'../docs/test-results/fiber-layout-failure.png',fullPage:true}).catch(()=>{});
 throw error;
}finally{if(browser)await browser.close();runner.kill('SIGTERM');}
