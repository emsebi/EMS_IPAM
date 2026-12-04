import assert from 'node:assert/strict';
import path from 'node:path';

export async function assertScopedMapBrowser({browser,api,baseURL,outputDir}) {
  const suffix='?companyId=test-co',state=()=>api('/api/network-map/state'+suffix);
  const initial=await state(),target=initial.topology.nodes.find(n=>n.origin!=='manual'&&n.ports?.length);
  assert.ok(target,'saved fixture device is required');
  const manual=await api('/api/network-map/manual-nodes'+suffix,'POST',{revision:initial.topology.manualRevision||0,name:'Read-only manual fixture',deviceKind:'switch',portNames:['Port 1','Port 2']});
  const cable=await api('/api/network-map/manual-links'+suffix,'POST',{revision:manual.topology.manualRevision,source:manual.id,target:target.id,sourcePort:'Port 1',targetPort:target.ports[0].name,label:'Read-only cable fixture'});
  const saved=await state(),settings=await api('/api/network-map/settings'+suffix),archives=await api('/api/network-map/snapshots'+suffix);
  const domains=(await api('/api/bootstrap')).companies.find(c=>c.id==='test-co').routingDomains;
  const selectedDomains=[domains.find(d=>d.isDefault),domains.find(d=>!d.isDefault)];
  assert.ok(selectedDomains.every(Boolean),'two saved fixture routing domains are required');
  const traceIp='198.18.96.20',traceSpaces=[];
  for(const [i,domain] of selectedDomains.entries()){
    const space=await api('/api/spaces','POST',{companyId:'test-co',name:'Trace <LAN>',cidr:i?'198.18.96.0/23':'198.18.96.0/24',routingDomainId:domain.id},201);
    traceSpaces.push({...space,domain});
    await api('/api/hosts','PUT',{spaceId:space.id,ip:traceIp,name:'Same endpoint label',mac:'02:00:00:00:00:60'});
  }
  const password='Map-Reader-Fixture-123';
  const reader=await api('/api/users','POST',{username:'map-scope-reader',password,role:'viewer',companyIds:['test-co'],moduleIds:['network-map']},201);
  const ctx=await browser.newContext({baseURL,viewport:{width:1440,height:980}}),errors=[],requests=[];
  try{
    await api('/api/auth/login','POST',{username:'map-scope-reader',password},200,ctx.request);
    const boot=await api('/api/bootstrap','GET',undefined,200,ctx.request);
    assert.deepEqual(boot.companies,[],'map access must not implicitly grant IPAM');
    assert.deepEqual(boot.spaces,[],'trace context cannot depend on the IPAM bootstrap');
    const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
    page.on('request',req=>{if(req.url().includes('/api/network-map/'))requests.push({path:new URL(req.url()).pathname,method:req.method()});});
    const open=async()=>{await page.locator('button.module-nav-link[data-module-id="network-map"]').click();await page.locator('#nmReadOnly').waitFor();};
    const select=async id=>{const node=page.locator(`[data-id="${id}"]`);await node.focus();await node.press('Enter');};
    await page.goto('/');await open();
    assert.deepEqual(await page.locator('#nmCompany option').evaluateAll(options=>options.map(o=>o.value)),['test-co']);
    const controls='#nmScan,#nmReset,#nmManualNodes,#nmManualLinks,#nmHealth,#nmMonitor,#nmAddMac,#nmBackground,#nmSaveLayout,#nmRemoveBackground,[data-nm-tab="settings"],[data-nm-tab="archive"]';
    for(const language of ['fa','en']){
      if(await page.locator('#languageSelect').inputValue()!==language){await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);await open();}
      assert.equal(await page.locator(controls).count(),0);
      await select(target.id);
      assert.equal(await page.locator('#nmConnect,#nmDeviceRefresh').count(),0);
      await page.locator(`[data-port="${target.ports[0].name}"]`).click();
      assert.match(await page.locator('#nmPortDetail').textContent(),new RegExp(target.ports[0].name));
      await page.locator('#nmDeviceImpact').click();await page.locator('#nmImpact b').waitFor();
      await page.locator('#nmMac').fill('00:11:22:33:44:55');await page.locator('#nmTraceForm button[type="submit"]').click();
      await page.locator('.nm-trace-result').waitFor();assert.equal(await page.locator('#nmTraceRegister').count(),0);
      await page.locator('#nmClearTrace').click();await page.locator('#nmTraceKind').selectOption('ip');
      await page.locator('#nmMac').fill(traceIp);await page.locator('#nmTraceForm button[type="submit"]').click();
      await page.locator('.nm-ip-record').first().waitFor();
      assert.equal(await page.locator('.nm-ip-record').count(),2);
      assert.equal(await page.locator('[data-ip-mac]').count(),1,'one saved MAC trace does not merge the two IP identities');
      assert.match(await page.locator('.nm-ip-result').textContent(),language==='fa'?/چند نتیجه یا اطلاعات ناقص/:/Multiple or incomplete matches/);
      for(const [i,space] of traceSpaces.entries()){
        const row=page.locator(`.nm-ip-record[data-space-id="${space.id}"]`);
        assert.equal(await row.getAttribute('data-company-id'),'test-co');
        assert.equal(await row.getAttribute('data-domain-id'),space.domain.id);
        for(const [field,value] of Object.entries({company:'Test Company',space:'Trace <LAN>',domain:space.domain.name,cidr:i?'198.18.96.0/23':'198.18.96.0/24'})){
          assert.equal(await row.locator(`[data-ip-context="${field}"]`).textContent(),value,`${language}: saved ${field} must not be translated`);
        }
        assert.equal(await row.locator('lan').count(),0,'scope labels are escaped');
      }
      await page.locator('[data-ip-mac]').click();await page.locator('.nm-trace-result').waitFor();
      assert.equal(await page.locator('.nm-ip-record').count(),2,'MAC path selection keeps both scope records visible');
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:path.join(outputDir,`network-map-ip-scope-${language}.png`),fullPage:true});
      await page.locator('#nmClearTrace').click();await page.locator('#nmTraceKind').selectOption('mac');
      await page.locator('#nmClearTrace').click();await select(manual.id);
      assert.equal(await page.locator('#nmEditManualNode,#nmManualNodeAddLink').count(),0);
      await page.locator('[data-recorded-port="Port 2"]').click();
      assert.equal(await page.locator('dialog[open]').count(),0,'unused port cannot open an editor');
      await page.locator(`[data-manual-cable="${cable.id}"]`).click();
      assert.equal(await page.locator('#nmManualEditSelected').count(),0);
      assert.match(await page.locator('#nmDetail').textContent(),/Read-only cable fixture/);
      // Dragging a viewer node must not silently change even its local position.
      const node=page.locator(`[data-id="${manual.id}"]`),position=await node.getAttribute('transform'),box=await node.boundingBox();
      assert.ok(box);await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+40,box.y+box.height/2+30,{steps:5});await page.mouse.up();
      assert.equal(await page.locator(`[data-id="${manual.id}"]`).getAttribute('transform'),position);
      await page.screenshot({path:path.join(outputDir,`network-map-scoped-reader-${language}.png`),fullPage:true});
      await page.locator('[data-nm-tab="demo"]').click();assert.equal(await page.locator('#nmDemoManual').count(),0);
      await page.locator('[data-nm-tab="map"]').click();
    }
    assert.ok(requests.length);assert.ok(requests.every(r=>r.method==='GET'));
    assert.ok(requests.every(r=>!['/api/network-map/settings','/api/network-map/snapshots'].includes(r.path)));
    // Forged client calls are denied independently of the visible controls.
    for(const [route,method] of [['/settings','GET'],['/snapshots','GET'],['/scan','POST'],['/health','POST'],['/layout','PUT'],['/reset','POST']])await api('/api/network-map'+route+suffix,method,method==='GET'?undefined:{},403,ctx.request);
    assert.deepEqual(await state(),saved);assert.deepEqual(await api('/api/network-map/settings'+suffix),settings);assert.deepEqual(await api('/api/network-map/snapshots'+suffix),archives);
    await api('/api/users/'+reader.id,'PUT',{username:'map-scope-reader',role:'viewer',companyIds:[],spaceIds:['test-space'],moduleIds:['network-map']});
    await page.reload();await page.locator('button.module-nav-link[data-module-id="network-map"]').click();await page.locator('#nmNoAccess').waitFor();
    assert.equal(await page.locator('#nmGraph').count(),0);assert.match(await page.locator('#nmNoAccess').textContent(),/Space/);
    await api('/api/network-map/state'+suffix,'GET',undefined,403,ctx.request);
    assert.deepEqual(errors,[]);
  }finally{
    await ctx.close();
    const current=await state();await api('/api/network-map/manual-nodes/'+manual.id.slice(12)+suffix,'DELETE',{revision:current.topology.manualRevision});
    for(const space of traceSpaces){await api(`/api/hosts/${space.id}/${traceIp}`,'DELETE');await api('/api/spaces/'+space.id,'DELETE');}
  }
}
