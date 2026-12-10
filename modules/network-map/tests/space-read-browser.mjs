import assert from 'node:assert/strict';
import path from 'node:path';

export async function assertSpaceMapBrowser({page,api,ctx,reader,traceSpaces,traceIp,outputDir,requests}) {
  const suffix='?companyId=test-co';
  const assign=spaceIds=>api('/api/users/'+reader.id,'PUT',{role:'viewer',companyIds:[],spaceIds,moduleIds:['network-map']});
  const open=async()=>{await page.locator('button.module-nav-link[data-module-id="network-map"]').click();await page.locator('#nmSpaceLookup').waitFor();};
  const lookup=async(ip=traceIp)=>{
    await page.locator('#nmSpaceIp').fill(ip);
    const done=page.waitForResponse(r=>r.url().includes('/api/network-map/trace-ip?'));
    await page.locator('#nmSpaceSubmit').click();const response=await done;
    await page.waitForFunction(()=>!document.getElementById('nmSpaceSubmit').disabled);
    return response;
  };
  const hidden='#nmGraph,.nm-stats,#nmTraceKind,#nmScan,#nmReset,#nmManualNodes,#nmManualLinks,#nmHealth,#nmMonitor,#nmAddMac,[data-nm-tab="settings"],[data-nm-tab="archive"],[data-ip-mac]';
  const before=await api('/api/inventory');
  await assign([traceSpaces[0].id]);requests.length=0;
  await page.reload();await open();
  for(const language of ['en','fa']){
    if(await page.locator('#languageSelect').inputValue()!==language){await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);await open();}
    assert.equal(await page.locator(hidden).count(),0);
    assert.match(await page.locator('#nmSpaceNotice').textContent(),language==='fa'?/دسترسی محدود/:/Limited access/);
    assert.deepEqual(await page.locator('#nmSpaceFilter option').evaluateAll(options=>options.map(o=>o.value)),['',traceSpaces[0].id]);
    const option=page.locator(`#nmSpaceFilter option[value="${traceSpaces[0].id}"]`);
    assert.ok((await option.textContent()).includes('Trace <LAN>'));assert.ok((await option.textContent()).includes(traceSpaces[0].domain.name));
    assert.equal((await lookup()).status(),200);
    assert.equal(await page.locator('.nm-ip-record').count(),1);
    assert.equal(await page.locator('.nm-ip-record').getAttribute('data-space-id'),traceSpaces[0].id);
    assert.equal(await page.locator('[data-ip-context="space"]').textContent(),'Trace <LAN>');
    assert.equal(await page.locator('[data-ip-context="domain"]').textContent(),traceSpaces[0].domain.name);
    assert.equal(await page.locator(hidden).count(),0);assert.equal(await page.locator('lan').count(),0);
    await page.screenshot({path:path.join(outputDir,`network-map-space-only-${language}.png`),fullPage:true});
    await page.locator('#nmSpaceFilter').selectOption(traceSpaces[0].id);
    assert.equal(await page.locator('.nm-ip-record').count(),0,'changing the filter clears prior results');
    await lookup();assert.equal(await page.locator('.nm-ip-record').count(),1);
    await lookup('198.18.96.21');assert.equal(await page.locator('.nm-ip-record').count(),0);
    assert.match(await page.locator('.nm-ip-result').textContent(),language==='fa'?/رکورد IP یافت نشد/:/No saved IP record/);
    await page.locator('#nmSpaceClear').click();assert.equal(await page.locator('.nm-ip-result').count(),0);
    assert.equal(await page.locator('#nmSpaceIp').inputValue(),'');assert.equal(await page.locator('#nmSpaceFilter').inputValue(),'');
  }
  // Delayed data from an earlier query must not reappear after changing input.
  let release,captured;
  const held=new Promise(resolve=>{captured=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const pattern='**/api/network-map/trace-ip?**';
  const handler=async route=>{const response=await route.fetch();captured(route.request());await gate;await route.fulfill({response});};
  await page.route(pattern,handler);
  try{
    await page.locator('#nmSpaceIp').fill(traceIp);await page.locator('#nmSpaceSubmit').click();const request=await held;
    await page.locator('#nmSpaceIp').fill('198.18.96.21');
    const finished=page.waitForEvent('requestfinished',r=>r===request);release();await finished;
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.nm-ip-record').count(),0);assert.equal(await page.locator('#nmSpaceSubmit').isDisabled(),false);
  }finally{release();await page.unroute(pattern,handler);}
  // Forged broader reads and filters cannot bypass the UI's limited mode.
  for(const route of ['/macs','/trace?mac=02:00:00:00:00:60','/impact?nodeId=192.0.2.10','/settings','/snapshots'])
    await api('/api/network-map'+route+(route.includes('?')?'&':'?')+'companyId=test-co','GET',undefined,403,ctx.request);
  const foreign=await api('/api/network-map/trace-ip?companyId=test-co&ip='+traceIp+'&spaceId='+traceSpaces[1].id,'GET',undefined,200,ctx.request);
  assert.deepEqual(foreign.records,[]);assert.deepEqual(foreign.matches,[]);assert.equal(foreign.topologyAccess,false);
  const boot=await api('/api/bootstrap','GET',undefined,200,ctx.request);assert.deepEqual(boot.spaces,[]);
  assert.deepEqual(boot.moduleIds,['network-map']);
  // Two authorized, overlapping spaces remain distinct even with the same MAC.
  await assign(traceSpaces.map(s=>s.id));await page.reload();await open();await lookup();
  assert.equal(await page.locator('.nm-ip-record').count(),2);assert.equal(await page.locator('[data-ip-mac]').count(),0);
  assert.match(await page.locator('.nm-ip-result').textContent(),/چند نتیجه یا اطلاعات ناقص/);
  await page.locator('#nmSpaceFilter').selectOption(traceSpaces[1].id);await lookup();
  assert.equal(await page.locator('.nm-ip-record').getAttribute('data-domain-id'),traceSpaces[1].domain.id);
  assert.ok(requests.every(r=>r.method==='GET'&&['/api/network-map/companies','/api/network-map/state','/api/network-map/trace-ip'].includes(r.path)));
  // Revocation applies immediately to a previously open tab, without stale rows.
  await assign([]);assert.equal((await lookup()).status(),403);
  assert.equal(await page.locator('.nm-ip-record').count(),0);assert.ok(await page.locator('#nmSpaceStatus').textContent());
  await page.reload();await page.locator('button.module-nav-link[data-module-id="network-map"]').click();await page.locator('#nmNoAccess').waitFor();
  assert.equal(await page.locator('#nmGraph,#nmSpaceLookup').count(),0);
  await api('/api/network-map/state'+suffix,'GET',undefined,403,ctx.request);
  assert.deepEqual(await api('/api/inventory'),before);
}
