// Real VM/runtime acceptance. Only IDs created by this invocation in a new
// temporary company may be mutated or removed. No user map/device is exercised.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from 'playwright/test';
import fixture from '../../scripts/fiber-installed-fixture.cjs';
const source=process.env.FIBER_SOURCE_SHA,app=process.env.FIBER_BROWSER_APP,phase=process.env.FIBER_BROWSER_PHASE;
assert.equal(source,'4c999e81e38f8cef18c646ada159d370c18d0b48');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
let base,env;
if(phase==='fixture'){
 assert.equal(app,'fixture');base='http://127.0.0.1:18907';env={EMS_ADMIN_USERNAME:'test-admin',EMS_ADMIN_PASSWORD:'Test-Password-01'};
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
const page=await context.newPage(),errors=[],state={company:null,points:[],cables:[],routes:[],maps:[],panels:[],groups:new Set(),adapters:[],cassettes:[]};let stage='login',failure,cleaned=false,cookie=false;
page.on('pageerror',e=>errors.push(e.name));
const api=async(method,url,body,status=200)=>{const r=await context.request.fetch(url,{method,headers:{'X-EMS-CSRF':'1'},...(body?{data:body}:{})});assert.equal(r.status(),status,'Unexpected owned-fixture API result');return r.json();};
const optical=p=>prefix+'/optical/'+p.id;
const masks=()=>['#companySelect','#spaceSelect','#loggedInUserName','#fpGeoCompany','#fpMapsCompany','#fpMapPointPicker','#fpMapRoutePicker'].map(s=>page.locator(s));
async function verifyOwned(){
 if(!state.company){cleaned=true;return;}
 // Fail closed on any unowned asset; do not delete by name/prefix or purge a pre-existing company.
 const detail=await api('GET','/api/companies/'+state.company.id);assert.equal(detail.company.name,state.company.name);assert.equal(detail.company.code,state.company.code);
 for(const field of ['contacts','connections','spaces','personnel'])assert.equal(detail[field].length,0,'Unexpected company data');
 for(const type of ['points','cables','routes','maps']){const actual=(await api('GET',prefix+'/'+type+'?companyId='+state.company.id)).items;assert.deepEqual(actual.map(x=>x.id).sort(),state[type].map(x=>x.id).sort(),'Unowned fixture asset');}
 for(const p of state.points){
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  const cassettes=(await api('GET',optical(p)+'/cassettes')).cassettes;
  assert.deepEqual(cassettes.map(x=>x.id).sort(),state.cassettes.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
 }
}
async function cleanup(){
 if(!state.company){cleaned=true;return;}await verifyOwned();
 for(const p of state.points){
  const data=await api('GET',optical(p));assert.ok(data.links.every(l=>state.groups.has(l.groupId)),'Unowned optical connection');assert.deepEqual(data.panels.map(x=>x.id).sort(),state.panels.filter(x=>x.pointId===p.id).map(x=>x.id).sort());
  for(const l of data.links)await api('DELETE',optical(p)+'/connections/'+l.id);
  for(const c of state.cassettes.filter(x=>x.pointId===p.id))await api('DELETE',optical(p)+'/cassettes/'+c.id+'?revision=1');
  for(const panel of data.panels){
   assert.equal(panel.revision,1);const records=(await api('GET',optical(p)+'/adapters')).adapters.filter(a=>a.panelId===panel.id);
   for(const a of records){assert.ok(state.adapters.some(x=>x.panelId===a.panelId&&x.port===a.port));assert.equal(a.revision,1);assert.equal(a.connected,true);await api('PUT',optical(p)+'/adapters/'+a.panelId,{port:a.port,connected:false,revision:a.revision,panelRevision:panel.revision});}
   await api('DELETE',optical(p)+'/panels/'+panel.id+'?revision=1');
  }
 }
 for(const m of state.maps){const current=(await api('GET',prefix+'/maps/'+m.id)).item;assert.equal(current.revision,m.revision);assert.equal(current.code,m.code);await api('DELETE',prefix+'/maps/'+m.id,{revision:m.revision});}
 for(const r of state.routes){const current=(await api('GET',prefix+'/routes/'+r.id)).item;assert.equal(current.revision,r.revision);assert.equal(current.code,r.code);const cleared=(await api('PUT',prefix+'/routes/'+r.id,{code:r.code,name:r.name,notes:r.notes,allowRepeatedPoints:r.allowRepeatedPoints,steps:r.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[],revision:r.revision})).item;await api('DELETE',prefix+'/routes/'+r.id,{revision:cleared.revision});}
 for(const c of state.cables){const current=(await api('GET',prefix+'/cables/'+c.id)).item;assert.equal(current.revision,c.revision);assert.equal(current.code,c.code);await api('DELETE',prefix+'/cables/'+c.id,{revision:c.revision});}
 for(const p of state.points){const current=(await api('GET',prefix+'/points/'+p.id)).item;assert.equal(current.revision,p.revision);assert.equal(current.code,p.code);await api('DELETE',prefix+'/points/'+p.id,{revision:p.revision});}
 // The company was returned by POST in this invocation and all its assets have been individually checked/removed.
 await api('DELETE','/api/companies/'+state.company.id);await api('DELETE','/api/trash/company/'+state.company.id);cleaned=true;
}
try{
 await page.goto('/');await page.locator('#loginUsername').fill(env.EMS_ADMIN_USERNAME);await page.locator('#loginPassword').fill(env.EMS_ADMIN_PASSWORD);await page.locator('#loginForm [type=submit]').click();await page.locator('button.module-nav-link[data-module-id="fiber-planner"]').waitFor();cookie=true;
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.16.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-isolated-scope';const token=randomUUID();const created=await api('POST','/api/companies',{name:'آزمایش موقت فیبر '+token,code:'TEXT-'+token,kind:'site'},201);state.company={id:created.id,name:'آزمایش موقت فیبر '+token,code:'TEXT-'+token};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE','rack','مبدأ آزمایشی'],['ODC-02','odc','کابینت آزمایشی'],['DEST','building','مقصد آزمایشی']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'planned',location:'Synthetic acceptance only',notes:token},201)).item);
 const [a,odc,b]=state.points,nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]');
 stage='ordinary-Persian-duplicate-name-cables-and-routes';
 for(const [code,steps] of [['ANBAR',[a,odc]],['EDARI',[odc,b]]]){
  await nav.click();await page.locator('[data-fp-tab=fibers]').click();await page.locator('#fpCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpCompany').selectOption(state.company.id);
  await page.locator('#fpNew').click();await page.locator('#fpField-code').fill(code);await page.locator('#fpField-name').fill('کابل هم‌نام آزمایشی');await page.locator('#fpPreset').selectOption(Array(12).fill(12).join(','));await page.locator('#fpPreviewProfile').click();await page.locator('#fpConfirmProfile').check();
  const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===prefix+'/cables'&&r.request().method()==='POST'),page.locator('.fp-dialog button[type=submit]').click()]);assert.equal(response.status(),201);const c=(await response.json()).item;state.cables.push(c);assert.equal(c.profile.total,144);await page.locator('.fp-dialog').waitFor({state:'detached'});
  await page.locator('[data-fp-tab=routes]').click();await page.locator('#fpPlantCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpPlantCompany').selectOption(state.company.id);await page.locator('#fpPlantNew').click();await page.locator('#fpPlantCode').fill('R-'+code);await page.locator('#fpPlantName').fill('مسیر '+code);
  for(const p of steps)await page.locator('[data-add-point="'+p.id+'"]').click();await page.locator('[data-add-cable="'+c.id+'"]').click();
  const [rr]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===prefix+'/routes'&&r.request().method()==='POST'),page.locator('.fp-plant-dialog button[type=submit]').click()]);assert.equal(rr.status(),201);state.routes.push((await rr.json()).item);await page.locator('.fp-plant-dialog').waitFor({state:'detached'});
 }
 const panel=await api('POST',optical(odc)+'/panels',{code:'PP-24',name:'پنل آزمایشی ۲۴ سوکت',adapters:12,duplex:true},201);state.panels.push({...panel,pointId:odc.id});
 let map=(await api('POST',prefix+'/maps'+query,{code:'TEXT-ACCEPTANCE',name:'نمونه مستقل جدول و اتصال تصویری',notes:token,background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.1+i*.35,y:.4}))})).item;state.maps[0]=map;
 const open=async(point=odc,mapId=map.id,mode='splice')=>{await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+mapId+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(page.locator('[data-visual-cable-select=a]')).toBeVisible();await page.locator('[data-visual-mode]').selectOption(mode);};
 await open();const d=page.locator('[data-visual-point]'),core=(role,n)=>d.locator('[data-visual-role="'+role+'"][data-visual-core="'+n+'"]'),tube=async(role,n)=>d.locator('[data-visual-tube-role="'+role+'"][data-visual-tube="'+n+'"]').click();
 const typePair=async(left,right)=>{await d.getByRole('combobox',{name:'شناسه سر مبدأ',exact:true}).fill(left);await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill(right);await d.getByRole('button',{name:'افزودن جفت به جدول',exact:true}).click();};
 const save=async(n,point=odc)=>{const[r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(point)+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);const saved=await r.json();state.groups.add(saved.id);assert.equal(saved.count,n);assert.equal(saved.atomic,true);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);};
 stage='shared-graphic-and-typed-queue';await d.locator('[data-visual-cable-select=a]').selectOption(state.cables[0].id+':end');assert.ok((await d.locator('[data-visual-cable-select=b]').inputValue()).startsWith(state.cables[1].id));await tube('a',4);await tube('b',4);await core('a',37).click();await core('b',37).click();
 await typePair('ANBAR/end/38','EDARI/start/38');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(2);
 stage='edit-draft-without-overwrite';const edited=d.locator('[data-visual-row=draft]').filter({hasText:'-38 · end'});await edited.getByRole('button',{name:'ویرایش پیش‌نویس',exact:true}).click();await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill('EDARI/start/37');await d.getByRole('button',{name:'اعمال ویرایش پیش‌نویس',exact:true}).click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');await expect(edited).toContainText('-38 · start');
 await d.getByRole('combobox',{name:'شناسه سر مقصد',exact:true}).fill('EDARI/start/39');await d.getByRole('button',{name:'اعمال ویرایش پیش‌نویس',exact:true}).click();await expect(edited).toContainText('-39 · start');
 stage='TSV-paste-and-atomic-local-validation';await d.locator('[data-connection-paste-box] summary').click();const pasted=['ANBAR/end/39\tEDARI/start/38',...Array.from({length:9},(_,i)=>'ANBAR/end/'+(40+i)+'\tEDARI/start/'+(40+i))].join('\n');
 await d.getByRole('textbox',{name:'چسباندن دو ستون: مبدأ و مقصد',exact:true}).fill(pasted);await d.getByRole('button',{name:'افزودن جفت‌های چسبانده‌شده به جدول',exact:true}).click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(12);
 await d.locator('[data-connection-paste]').fill('ANBAR/end/49\tEDARI/start/49\nANBAR/end/50\tEDARI/start/37');await d.locator('[data-connection-paste-add]').click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(12);assert.equal((await api('GET',optical(odc))).links.length,0);await d.locator('[data-connection-text-cancel]').click();
 await d.locator('[data-visual-cables]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-text-graphic-fa.png')});
 await d.locator('[data-connection-editor]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-text-table-fa.png')});
 stage='one-save-twelve-filtered-pairs';await d.getByRole('searchbox',{name:'جستجوی اتصال‌ها'}).fill('ANBAR/end/38');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);await expect(d.locator('[data-visual-count]')).toContainText('12');await save(12);
 const pairs=(await api('GET',optical(odc))).links;assert.deepEqual(pairs.map(l=>[l.a.core,l.b.core]).sort((a,b)=>a[0]-b[0]),[[37,37],[38,39],[39,38],...Array.from({length:9},(_,i)=>[i+40,i+40])]);
 stage='reopen-persistence-and-bidirectional-trace';await d.locator('[data-visual-close]').click();await page.reload();await open();await d.locator('[data-visual-cable-select=a]').selectOption(state.cables[0].id+':end');await tube('a',4);await tube('b',4);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(12);
 for(const [c,side,n] of [[state.cables[0],'end',38],[state.cables[1],'start',39]]){await d.locator('[data-visual-cable-select=a]').selectOption(c.id+':'+side);await tube('a',4);await core('a',n).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);}
 stage='typed-front-rear-panel-pair';await typePair('ANBAR/end/49','PP-24/rear/1');await typePair('ANBAR/end/50','PP-24/front/1');await save(2);const socketLinks=(await api('GET',optical(odc))).links.filter(l=>[49,50].includes(l.a.core));assert.deepEqual(socketLinks.map(l=>l.b.panelFace??l.panelFace).sort(),['front','rear']);
 await d.getByRole('searchbox',{name:'جستجوی اتصال‌ها'}).fill('ANBAR/end/44');await expect(d.locator('[data-visual-row=saved]')).toHaveCount(1);await expect(d.locator('[data-visual-row=saved]')).toContainText('f144-t4:brown-c8:black-44');await d.locator('[data-connection-search]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-text-saved-fa.png')});

 await d.locator('[data-visual-close]').click();
 stage='realistic-72-to-36-owned-fixture';
 const realisticPoints=[];
 for(const [code,kind,name] of [['SOURCE72','endpoint','مبدأ کابل ۷۲ کور'],['JOINT','closure','مفصل آزمایشی ۷۲ به ۳۶'],['PANEL36','odf','پنل مستقل مقصد'],['SPARE','endpoint','سر کابل هم‌نام']]){
  const p=(await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; physical geometry unknown',notes:token},201)).item;state.points.push(p);realisticPoints.push(p);
 }
 const [source72,joint,panelPoint,spare]=realisticPoints,realisticCables=[],realisticRoutes=[];
 for(const [code,total,steps] of [['A72',72,[source72,joint]],['B36',36,[joint,panelPoint]],['C36',36,[spare,joint]]]){
  const c=(await api('POST',prefix+'/cables'+query,{code,name:'کابل هم‌نام مسیر آزمایشی',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:Array(total/12).fill(12)},201)).item;state.cables.push(c);realisticCables.push(c);
  const r=(await api('POST',prefix+'/routes'+query,{code:'R-'+code,name:'ترتیب نقاط '+code,notes:'Geometry and lengths unknown; optical continuity is explicit',steps:steps.map(p=>({pointId:p.id})),cableIds:[c.id],allowRepeatedPoints:false},201)).item;state.routes.push(r);realisticRoutes.push(r);
 }
 const [c72,c36,duplicate]=realisticCables;
 assert.equal(c72.name,c36.name);assert.equal(c36.name,duplicate.name);assert.equal(new Set(realisticCables.map(c=>c.id)).size,3);
 const pp=await api('POST',optical(panelPoint)+'/panels',{code:'PP-2',name:'پنل مستقل ـ ادامه جلو نامعلوم',adapters:2,duplex:false},201);state.panels.push({...pp,pointId:panelPoint.id});
 let realisticMap=(await api('POST',prefix+'/maps'+query,{code:'TEXT-72-36',name:'مفصل ۷۲ به ۳۶ — هندسه مسیر نامعلوم',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(realisticMap);
 realisticMap=(await api('PUT',prefix+'/maps/'+realisticMap.id+'/placements',{revision:realisticMap.revision,placements:realisticPoints.map((p,i)=>({pointId:p.id,x:.1+i*.25,y:.4}))})).item;state.maps[state.maps.length-1]=realisticMap;
 await open(joint,realisticMap.id);
 stage='realistic-name-disambiguation-and-autocomplete';
 await typePair(c72.name,c36.name);await expect(d.locator('[data-connection-text-status]')).toContainText('پیشنهاد دقیق');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);await d.locator('[data-connection-text-cancel]').click();
 const suggestion=async(side,text)=>{const input=d.locator('[data-connection-text='+side+']');await input.fill(text);const options=d.locator('#'+await input.getAttribute('list')+' option');await expect(options).toHaveCount(1);return options.first().getAttribute('value');};
 const left=await suggestion('a','A72/end/61'),right=await suggestion('b','B36/start/25');
 assert.match(left,/\[A72\].*f72-t6:white-c1:blue-61/);assert.match(right,/\[B36\].*f36-t3:green-c1:blue-25/);
 await typePair(left,right);
 await d.locator('[data-connection-paste-box] summary').click();await d.locator('[data-connection-paste]').fill('A72/end/62\tB36/start/26');await d.locator('[data-connection-paste-add]').click();
 await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(2);
 await d.locator('[data-connection-editor]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-text-72-36-drafts-fa.png')});
 await save(2,joint);
 const jointLinks=(await api('GET',optical(joint))).links;assert.deepEqual(jointLinks.map(l=>[l.a.cableId,l.a.core,l.b.cableId,l.b.core]).sort((a,b)=>a[1]-b[1]),[[c72.id,61,c36.id,25],[c72.id,62,c36.id,26]]);
 assert.ok(jointLinks.every(l=>l.a.cableId!==duplicate.id&&l.b.cableId!==duplicate.id));
 await d.locator('[data-visual-close]').click();
 stage='realistic-independent-rear-ports-persistence';await open(panelPoint,realisticMap.id,'termination');
 await d.locator('[data-connection-paste-box] summary').click();await d.locator('[data-connection-paste]').fill('B36/end/25\tPP-2/rear/1\nB36/end/26\tPP-2/rear/2');await d.locator('[data-connection-paste-add]').click();await save(2,panelPoint);
 const rearLinks=(await api('GET',optical(panelPoint))).links;assert.deepEqual(rearLinks.map(l=>[l.a.core,l.b.port,l.b.panelFace??l.panelFace]).sort((a,b)=>a[0]-b[0]),[[25,1,'rear'],[26,2,'rear']]);
 assert.equal((await api('GET',optical(panelPoint)+'/adapters')).adapters.length,0);
 await d.locator('[data-visual-close]').click();await page.reload();await open(panelPoint,realisticMap.id,'termination');
 await expect(d.locator('[data-visual-row=saved]')).toHaveCount(2);await d.locator('[data-visual-cable-select=a]').selectOption(c36.id+':end');await tube('a',3);await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(2);
 await d.locator('[data-visual-panels]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-text-72-36-panel-fa.png')});await d.locator('[data-visual-close]').click();
 stage='realistic-bidirectional-trace-stops-at-unknown-front';
 for(const [n,peer,port] of [[61,25,1],[62,26,2]]){
  const forward=(await api('GET',optical(source72)+'/trace?'+new URLSearchParams({cableId:c72.id,endSide:'start',core:String(n)}))).directions.find(p=>p.reason==='panel');assert.ok(forward);
  assert.deepEqual(forward.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core,h.coreColor]),[[c72.id,n,n===61?'blue':'orange'],[c36.id,peer,n===61?'blue':'orange']]);
  assert.deepEqual(forward.hops.filter(h=>h.kind==='panel').map(h=>[h.panelId,h.port,h.face]),[[pp.id,port,'rear']]);assert.equal(forward.hops.filter(h=>['adapter','patch-cord'].includes(h.kind)).length,0);
  const reverse=(await api('GET',optical(panelPoint)+'/trace?'+new URLSearchParams({panelId:pp.id,port:String(port),face:'rear',direction:'external'}))).directions[0];assert.equal(reverse.reason,'unconnected');assert.deepEqual(reverse.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core]),[[c36.id,peer],[c72.id,n]]);
  const unknown=(await api('GET',optical(panelPoint)+'/trace?'+new URLSearchParams({panelId:pp.id,port:String(port),face:'front',direction:'external'}))).directions[0];assert.equal(unknown.reason,'unconnected');assert.equal(unknown.hops.filter(h=>h.kind==='cable').length,0);
 }
 await open(joint,realisticMap.id);await d.locator('[data-visual-cable-select=a]').selectOption(c72.id+':end');await tube('a',6);await core('a',61).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-trace-reason=panel]')).toContainText('پیوستگی بعدی پنل ثبت نشده');await d.locator('[data-visual-trace]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-text-72-36-trace-fa.png')});
 for(const r of realisticRoutes){const geometry=(await api('GET',prefix+'/maps/'+realisticMap.id+'/routes/'+r.id+'/geometry')).item;assert.equal(geometry.revision,0);assert.deepEqual(geometry.segments,[]);}
 assert.deepEqual((await api('GET',prefix+'/maps/'+realisticMap.id)).item,realisticMap);
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);for(const r of state.routes)assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);assert.deepEqual(errors,[]);await d.locator('[data-visual-close]').click();
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.16.0-lab.1',phase,target:phase==='installed'?'existing VM panel :8888':phase==='fixture'?'disposable hosted fixture':'restored isolated VM clone',language:'fa',fixtureScope:'new temporary company; only this invocation IDs',fixtureCleanup:cleaned,ordinaryPersianCableRouteCreation:!failure,duplicateNames:!failure,sharedTextGraphicQueue:!failure,draftEditAndConflict:!failure,TSVNoPartialLocalAdd:!failure,atomicTwelvePairSave:!failure,frontRear:!failure,search:!failure,reopenAndTrace:!failure,realistic72to36RearPorts:!failure,realisticDuplicateNameImmutableIds:!failure,frontContinuationUnknown:!failure,noInventedGeometry:!failure,userAcceptance:'pending',errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Text installed acceptance failed at '+(failure.stage||'cleanup'));
console.log('PASS actual runtime: shared text/graphic queue, edit, TSV, one atomic Save, reopen and trace; only owned fixture');
