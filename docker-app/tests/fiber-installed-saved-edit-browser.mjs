// Real VM/runtime acceptance. Only IDs created by this invocation in a new
// temporary company may be mutated or removed. No user map/device is exercised.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from 'playwright/test';
import fixture from '../../scripts/fiber-installed-fixture.cjs';
import {connectionVersion} from '../../modules/fiber-planner/public/connection-replacement.mjs';
const source=process.env.FIBER_SOURCE_SHA,app=process.env.FIBER_BROWSER_APP,phase=process.env.FIBER_BROWSER_PHASE;
const singleProof=process.env.FIBER_SAVED_EDIT_PROOF==='single';
assert.equal(source,'ada00fd6ebca38e7b0d9a82769d20febee39827d');assert.ok(process.env.FIBER_EVIDENCE);assert.ok(['installed','rehearsal','fixture'].includes(phase));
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
 stage='exact-version';assert.equal((await api('GET','/api/modules')).modules.find(m=>m.id==='fiber-planner').version,'0.17.0-lab.1');
 if(await page.locator('#languageSelect').inputValue()!=='fa')await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
 stage='owned-isolated-scope';const token=randomUUID(),name='آزمایش موقت ویرایش فیبر '+token,code='EDIT-'+token,created=await api('POST','/api/companies',{name,code,kind:'site'},201);state.company={id:created.id,name,code};
 const query='?companyId='+state.company.id;
 for(const [code,kind,name] of [['SOURCE72','endpoint','مبدأ کابل ۷۲ کور'],['JOINT','closure','مفصل آزمایشی ۷۲ به ۳۶'],['PANEL36','odf','پنل مستقل مقصد']])state.points.push((await api('POST',prefix+'/points'+query,{code,name,kind,status:'unknown',location:'Synthetic; physical geometry unknown',notes:token},201)).item);
 const [origin,joint,destination]=state.points;
 for(const [code,total,steps] of [['A72',72,[origin,joint]],['B36',36,[joint,destination]],['C36',36,[origin,joint]]]){
  const c=(await api('POST',prefix+'/cables'+query,{code,name:'کابل هم‌نام مسیر آزمایشی',fiberType:'SM',routeColor:'#3157d5',notes:token,tubes:Array(total/12).fill(12)},201)).item;state.cables.push(c);
  state.routes.push((await api('POST',prefix+'/routes'+query,{code:'R-'+code,name:'ترتیب نقاط '+code,notes:'Geometry and lengths unknown',steps:steps.map(p=>({pointId:p.id})),cableIds:[c.id],allowRepeatedPoints:false},201)).item);
 }
 const [a72,b36,duplicate]=state.cables;
 const panel=await api('POST',optical(destination)+'/panels',{code:'PP-2',name:'پنل مستقل ـ ادامه جلو نامعلوم',adapters:2,duplex:false},201);state.panels.push({...panel,pointId:destination.id});
 let map=(await api('POST',prefix+'/maps'+query,{code:'EDIT-72-36',name:'ویرایش اتصال ذخیره‌شده ـ نمونه مستقل',notes:'Symbol positions only; no cable geometry or lengths recorded',background:fixture.background},201)).item;state.maps.push(map);
 map=(await api('PUT',prefix+'/maps/'+map.id+'/placements',{revision:map.revision,placements:state.points.map((p,i)=>({pointId:p.id,x:.1+i*.35,y:.4}))})).item;state.maps[0]=map;
 const nav=page.locator('button.module-nav-link[data-module-id="fiber-planner"]'),d=page.locator('[data-visual-point]');
 const open=async(point,mode='splice')=>{await nav.click();await page.locator('[data-fp-tab=maps]').click();await page.locator('#fpMapsCompany option[value="'+state.company.id+'"]').waitFor({state:'attached'});await page.locator('#fpMapsCompany').selectOption(state.company.id);await page.locator('[data-map-id="'+map.id+'"]').click();await page.locator('[data-map-point="'+point.id+'"]').click();await page.getByRole('button',{name:'اتصال تصویری کور و پورت',exact:true}).click();await expect(d.locator('[data-visual-cable-select=a]')).toBeVisible();await d.locator('[data-visual-mode]').selectOption(mode);};
 const close=()=>d.locator('[data-visual-close]').click(),core=(role,n)=>d.locator('[data-visual-role="'+role+'"][data-visual-core="'+n+'"]');
 const type=async(a,b)=>{await d.locator('[data-connection-text=a]').fill(a);await d.locator('[data-connection-text=b]').fill(b);await d.locator('[data-connection-text-add]').click();};
 const save=async(point,n)=>{const[r]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(optical(point)+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(r.status(),201);const saved=await r.json();state.groups.add(saved.id);assert.equal(saved.count,n);assert.equal(saved.atomic,true);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);return saved;};
 const read=async point=>(await api('GET',optical(point))).links,begin=async id=>d.locator('[data-connection-edit-saved="'+id+'"]').click();
 const queue=()=>d.getByRole('button',{name:'افزودن ویرایش اتصال به صف',exact:true}).click();
 let posts=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/batches'))posts++;});
 stage='create-owned-saved-baseline-through-Persian-UI';await open(joint);await type('A72/end/61','B36/start/25');await type('A72/end/62','B36/start/26');await save(joint,2);await close();await open(destination,'termination');await type('B36/end/25','PP-2/rear/1');await type('B36/end/26','PP-2/rear/2');await save(destination,2);await close();
 const original=await read(joint),one=original.find(l=>l.a.core===61),two=original.find(l=>l.a.core===62);
 const cassette=await api('POST',optical(joint)+'/cassettes',{code:'CAS-01',name:'کاست نمونه مستقل',capacity:4},201);state.cassettes.push({...cassette,pointId:joint.id});await api('PUT',optical(joint)+'/cassette-positions/'+one.id,{cassetteId:cassette.id,position:1,revision:0,cassetteRevision:1});
 if(singleProof){
  const positions=(await api('GET',optical(joint)+'/cassettes')).positions;
  const traceOf=async(point,args)=>(await api('GET',optical(point)+'/trace?'+new URLSearchParams(args))).directions;
  const otherTrace=await traceOf(origin,{cableId:a72.id,endSide:'start',core:'62'});
  stage='occupied-destination-blocked-in-UI-and-server';await open(joint);const beforePosts=posts;
  await begin(one.id);await d.locator('[data-connection-text=b]').fill('B36/start/26');await queue();
  await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);assert.equal(posts,beforePosts);
  const data=await api('GET',optical(joint)),spec=(id,side,n)=>{const e=data.ends.find(e=>e.cableId===id&&e.endSide===side);assert.ok(e);return Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',n],['last',n]]);};
  await api('POST',optical(joint)+'/batches',{connections:[{a:spec(a72.id,'end',61),b:spec(b36.id,'start',26),replace:{id:one.id,expected:connectionVersion(one)}}]},409);
  assert.deepEqual(await read(joint),original);assert.deepEqual((await api('GET',optical(joint)+'/cassettes')).positions,positions);
  stage='single-saved-edit-25-to-27-retains-other-connection';await d.locator('[data-connection-text=b]').fill('B36/start/27');await queue();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);assert.deepEqual(await read(joint),original);
  const saved=await save(joint,1);assert.equal(saved.replaced.length,1);
  const links=await read(joint),changed=links.find(l=>l.a.core===61);assert.ok(changed&&changed.id!==one.id);assert.equal(links.length,2);assert.equal(changed.b.cableId,b36.id);assert.notEqual(changed.b.cableId,duplicate.id);assert.equal(changed.b.core,27);assert.deepEqual(links.find(l=>l.id===two.id),two);
  assert.deepEqual((await api('GET',optical(joint)+'/cassettes')).positions,positions.map(p=>p.linkId===one.id?{...p,linkId:changed.id}:p));
  assert.deepEqual(await traceOf(origin,{cableId:a72.id,endSide:'start',core:'62'}),otherTrace);
  await close();await page.reload();await open(joint);await expect(d.locator('[data-connection-id="'+changed.id+'"]')).toBeVisible();await expect(d.locator('[data-connection-id="'+two.id+'"]')).toBeVisible();assert.deepEqual(await read(joint),links);
  const pendingPath=await traceOf(origin,{cableId:a72.id,endSide:'start',core:'61'});assert.ok(pendingPath.some(p=>p.reason==='unconnected'&&p.hops.some(h=>h.kind==='cable'&&h.cableId===b36.id&&h.core===27)));assert.ok(!pendingPath.some(p=>p.hops.some(h=>h.kind==='panel')));
  const oldPath=await traceOf(destination,{panelId:panel.id,port:'1',face:'rear',direction:'external'});assert.ok(oldPath.some(p=>p.reason==='unconnected'&&p.hops.some(h=>h.kind==='cable'&&h.cableId===b36.id&&h.core===25)));assert.ok(!oldPath.some(p=>p.hops.some(h=>h.kind==='cable'&&h.cableId===a72.id)));await close();
  stage='single-rear-termination-edit-preserves-port-2';await open(destination,'termination');const rear=await read(destination),rearOne=rear.find(l=>l.b.port===1),rearTwo=rear.find(l=>l.b.port===2);
  await begin(rearOne.id);await d.locator('[data-connection-text=a]').fill('B36/end/27');await queue();assert.deepEqual(await read(destination),rear);assert.equal((await save(destination,1)).replaced.length,1);assert.deepEqual((await read(destination)).find(l=>l.id===rearTwo.id),rearTwo);await close();await page.reload();
  const forward=(await traceOf(origin,{cableId:a72.id,endSide:'start',core:'61'})).find(p=>p.reason==='panel');assert.ok(forward);assert.deepEqual(forward.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core,h.coreColor]),[[a72.id,61,'blue'],[b36.id,27,'green']]);assert.deepEqual(forward.hops.filter(h=>h.kind==='panel').map(h=>[h.panelId,h.port,h.face]),[[panel.id,1,'rear']]);
  const reverse=(await traceOf(destination,{panelId:panel.id,port:'1',face:'rear',direction:'external'}))[0];assert.equal(reverse.reason,'unconnected');assert.deepEqual(reverse.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core]),[[b36.id,27],[a72.id,61]]);
  assert.deepEqual(await traceOf(origin,{cableId:a72.id,endSide:'start',core:'62'}),otherTrace);
  const abandoned=await traceOf(joint,{cableId:b36.id,endSide:'start',core:'25'});assert.ok(abandoned.every(p=>!p.hops.some(h=>h.kind==='panel'||h.kind==='splice')));assert.ok(abandoned.some(p=>p.reason==='unconnected'));
  assert.equal((await api('GET',optical(destination)+'/adapters')).adapters.length,0);assert.ok(forward.hops.every(h=>!['adapter','patch-cord'].includes(h.kind)));
  await open(joint);await begin(changed.id);await d.locator('[data-connection-text-cancel]').click();await core('a',61).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 1');await expect(d.locator('[data-visual-trace-reason=panel]')).toContainText('پیوستگی بعدی پنل ثبت نشده');await d.locator('[data-visual-trace]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-saved-edit-single-fa.png')});
 }else{
 stage='cancel-and-undo-preserve-saved-connection';await open(joint);const beforePosts=posts;
 await begin(one.id);await d.locator('[data-connection-text=b]').fill('B36/start/27');await d.locator('[data-connection-text-cancel]').click();assert.equal(posts,beforePosts);assert.deepEqual(await read(joint),original);
 await begin(one.id);await d.locator('[data-connection-text=b]').fill('B36/start/27');await queue();await expect(d.locator('[data-connection-id="'+one.id+'"]')).toContainText('تغییر در صف');await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(1);await d.locator('[data-visual-undo]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);assert.deepEqual(await read(joint),original);
 stage='two-saved-edits-and-new-pair-one-atomic-save';await begin(one.id);await core('b',27).click();await expect(d.locator('[data-connection-text=b]')).toHaveValue(/-27 · start$/);await queue();await begin(two.id);await core('b',28).click();await queue();await type('A72/end/63','B36/start/29');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(3);assert.equal(posts,beforePosts);assert.deepEqual(await read(joint),original);
 await d.locator('[data-connection-editor]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-saved-edit-drafts-fa.png')});const saved=await save(joint,3);assert.equal(saved.replaced.length,2);assert.equal(posts,beforePosts+1);
 let links=await read(joint),newOne=links.find(l=>l.a.core===61);assert.deepEqual(links.map(l=>[l.a.core,l.b.core]).sort((a,b)=>a[0]-b[0]),[[61,27],[62,28],[63,29]]);assert.ok(links.every(l=>l.a.cableId===a72.id&&l.b.cableId===b36.id&&l.b.cableId!==duplicate.id));assert.ok(!links.some(l=>[one.id,two.id].includes(l.id)));
 assert.equal((await api('GET',optical(joint)+'/cassettes')).positions.find(p=>p.position===1).linkId,newOne.id);
 await close();await page.reload();await open(joint);await expect(d.locator('[data-connection-id="'+newOne.id+'"]')).toBeVisible();await begin(newOne.id);await d.locator('[data-connection-text-cancel]').click();await core('a',61).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 1');
 stage='concurrent-edit-rejects-entire-queue';const third=links.find(l=>l.a.core===63);await begin(third.id);await d.locator('[data-connection-text=b]').fill('B36/start/30');await queue();await type('A72/end/64','B36/start/31');
 const data=await api('GET',optical(joint)),spec=(id,side,n)=>{const e=data.ends.find(e=>e.cableId===id&&e.endSide===side);return Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',n],['last',n]]);};
 const race=await api('POST',optical(joint)+'/batches',{connections:[{a:spec(a72.id,'end',63),b:spec(b36.id,'start',32),replace:{id:third.id,expected:connectionVersion(third)}}]},201);state.groups.add(race.id);
 const raced=await read(joint);await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');await expect(d.locator('[data-visual-row=draft][data-invalid=true]')).toContainText('تغییر کرده');assert.deepEqual(await read(joint),raced);assert.ok(!raced.some(l=>l.a.core===64));await d.locator('[data-visual-refresh]').click();await expect(d.locator('[data-visual-save]')).toBeDisabled();while(await d.locator('[data-visual-remove-draft]').count())await d.locator('[data-visual-remove-draft]').first().click();await close();
 stage='saved-panel-source-edit-with-explicit-rear-sockets';await open(destination,'termination');const rear=await read(destination);
 for(const [oldCore,newCore] of [[25,27],[26,28]]){await begin(rear.find(l=>l.a.core===oldCore).id);await d.locator('[data-connection-text=a]').fill('B36/end/'+newCore);await queue();}
 assert.deepEqual(await read(destination),rear);assert.equal((await save(destination,2)).replaced.length,2);await close();await page.reload();await open(destination,'termination');
 assert.deepEqual((await read(destination)).map(l=>[l.a.core,l.b.port,l.panelFace]).sort((a,b)=>a[0]-b[0]),[[27,1,'rear'],[28,2,'rear']]);await expect(d.locator('[data-visual-port="1"]')).toHaveAttribute('data-connected','true');await d.locator('[data-visual-face]').selectOption('front');await expect(d.locator('[data-visual-port="1"]')).toHaveAttribute('data-connected','false');assert.equal((await api('GET',optical(destination)+'/adapters')).adapters.length,0);await close();
 stage='edited-path-reopen-and-real-core-colors-with-unknown-front';
 for(const [n,peer,port,color] of [[61,27,1,'green'],[62,28,2,'brown']]){
  const forward=(await api('GET',optical(origin)+'/trace?'+new URLSearchParams({cableId:a72.id,endSide:'start',core:String(n)}))).directions.find(p=>p.reason==='panel');assert.ok(forward);
  assert.deepEqual(forward.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core,h.coreColor]),[[a72.id,n,n===61?'blue':'orange'],[b36.id,peer,color]]);
  assert.deepEqual(forward.hops.filter(h=>h.kind==='panel').map(h=>[h.panelId,h.port,h.face]),[[panel.id,port,'rear']]);assert.equal(forward.hops.filter(h=>['adapter','patch-cord'].includes(h.kind)).length,0);
  const reverse=(await api('GET',optical(destination)+'/trace?'+new URLSearchParams({panelId:panel.id,port:String(port),face:'rear',direction:'external'}))).directions[0];assert.equal(reverse.reason,'unconnected');assert.deepEqual(reverse.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core]),[[b36.id,peer],[a72.id,n]]);
 }
 await open(joint);await begin(newOne.id);await d.locator('[data-connection-text-cancel]').click();await core('a',61).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(2);await expect(d.locator('[data-visual-hop=splice]')).toContainText('CAS-01 / 1');await expect(d.locator('[data-visual-trace-reason=panel]')).toContainText('پیوستگی بعدی پنل ثبت نشده');await d.locator('[data-visual-trace]').scrollIntoViewIfNeeded();await d.screenshot({path:path.join(out,'fiber-installed-saved-edit-trace-fa.png')});
 }
 for(const r of state.routes){const geometry=(await api('GET',prefix+'/maps/'+map.id+'/routes/'+r.id+'/geometry')).item;assert.equal(geometry.revision,0);assert.deepEqual(geometry.segments,[]);assert.deepEqual((await api('GET',prefix+'/routes/'+r.id)).item,r);}
 assert.deepEqual((await api('GET',prefix+'/maps/'+map.id)).item,map);assert.deepEqual(errors,[]);await close();
}catch(e){failure={stage,errorType:e.name};if(phase==='fixture')console.error(e);}
finally{
 try{stage='owned-fixture-cleanup';if(phase==='rehearsal'&&!failure)await verifyOwned();else await cleanup();}catch(e){failure={...(failure||{}),cleanupErrorType:e.name};if(phase==='fixture')console.error(e);}
 if(cookie)await api('POST','/api/auth/logout').catch(()=>{});await context.close();await browser.close();
}
await writeFile(path.join(out,'browser-result.json'),JSON.stringify({status:failure?'failed':'passed',source,version:'0.17.0-lab.1',phase,target:phase==='installed'?'existing VM panel :8888':phase==='fixture'?'disposable hosted fixture':'restored isolated VM clone',language:'fa',fixtureScope:'new temporary company; only this invocation IDs',fixtureCleanup:cleaned,ownedCloneRetainedForRollback:phase==='rehearsal'&&!failure,...(singleProof?{occupiedEndpointUIAndServerRejected:!failure,oldConnectionPreservedOnConflict:!failure,single25to27EditPreserves26:!failure,cassettePositionUnchanged:!failure,oldPathDisconnected:!failure,otherTerminationAndTraceUnchanged:!failure}:{savedTextAndGraphicEdits:!failure,cancelUndoNoWrite:!failure,mixedAtomicSave:!failure,concurrentConflictNoPartialWrite:!failure}),cassettePreserved:!failure,rearPanelSourceEdit:!failure,reopenAndBidirectionalTrace:!failure,realistic72to36:!failure,duplicateNamesImmutableIds:!failure,coreColorsFollowEditedCable:!failure,frontContinuationUnknown:!failure,noInventedGeometry:!failure,userAcceptance:'pending',errors,...(failure?{failure}:{})},null,2));
if(failure)throw new Error('Saved edit installed acceptance failed at '+(failure.stage||'cleanup'));
console.log(singleProof?'PASS occupied endpoint blocked; single 25-to-27 edit retains 26, cassette and other termination/trace; old path disconnects; only owned fixture':'PASS actual runtime: saved connection text/click edits, cancel/undo, mixed atomic Save, conflict preservation, cassette and reopened trace; only owned fixture');
