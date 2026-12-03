import assert from 'node:assert/strict';
import path from 'node:path';

// Real API setup and browser navigation in a disposable, isolated test database.
export async function assertIpamTableSearch({browser,context,baseURL,api,outputDir,errors}) {
  const sites=[],companyIds=[];
  let ui;
  try {
  for(const name of ['Table search first branch','Table search second branch']){
    const company=await api('/api/companies','POST',{name,kind:'branch'},201);
    companyIds.push(company.id);
    const space=await api('/api/spaces','POST',{companyId:company.id,name:'Large table fixture',cidr:'198.18.0.0/16'},201);
    await api('/api/hosts','PUT',{spaceId:space.id,ip:'198.18.0.42',name:'First saved host'});
    await api('/api/hosts','PUT',{spaceId:space.id,ip:'198.18.250.42',name:name+' late host'});
    sites.push({id:space.id,before:await api(`/api/spaces/${space.id}/data`)});
  }
  ui=await browser.newContext({baseURL,viewport:{width:1440,height:980},
    storageState:{cookies:(await context.storageState()).cookies,origins:[]}});
  await ui.addInitScript(()=>{if(!localStorage.getItem('ems-language'))localStorage.setItem('ems-language','fa');});
  const page=await ui.newPage();page.setDefaultTimeout(20000);
  page.on('pageerror',error=>errors.push(error.message));
  const writes=[];page.on('request',req=>{if(new URL(req.url()).pathname.startsWith('/api/')&&req.method()!=='GET')writes.push(req.method()+' '+new URL(req.url()).pathname);});
  const url=id=>`/#/ipam/${id}/198.18.0.0%2F16`;
  const tables=()=>page.locator('.vertical-subnet-table');
  async function search(ip,expectedTables,expectedHits=1){
    await page.locator('#sheetLiveSearch').fill(ip);
    await page.waitForFunction(({expectedTables,expectedHits})=>
      document.querySelectorAll('.vertical-subnet-table').length===expectedTables&&
      document.querySelectorAll('.sheet-search-hit').length===expectedHits,{expectedTables,expectedHits});
    assert.equal(await page.locator('#sheetLiveSearch').inputValue(),ip);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'sheetLiveSearch','Re-render must retain keyboard focus');
  }
  async function assertRowspans(ip){
    const metrics=await page.locator(`.map-ip-cell[data-ip="${ip}"]`).evaluate(button=>{
      const table=button.closest('table'),rows=[...table.tBodies[0].rows],row=button.closest('tr'),index=rows.indexOf(row),r=row.getBoundingClientRect();
      const groups=[4,8,16,32,64,128,256].map(size=>{
        const cells=[...table.querySelectorAll(`td[rowspan="${size}"]`)];
        const group=rows[Math.floor(index/size)*size].querySelector(`td[rowspan="${size}"]`).getBoundingClientRect();
        return {size,count:cells.length,contains:group.top<=r.top+1&&group.bottom>=r.bottom-1};
      });
      return {rowCount:rows.length,hidden:rows.filter(r=>r.hidden||getComputedStyle(r).display==='none').length,
        groups,visible:r.height>0&&r.top>=0&&r.bottom<=innerHeight+1};
    });
    assert.equal(metrics.rowCount,256);assert.equal(metrics.hidden,0);
    for(const group of metrics.groups){assert.equal(group.count,256/group.size);assert.equal(group.contains,true);}
    assert.equal(metrics.visible,true,'Exact destination row must be scrolled into the visible viewport');
  }
    await page.goto(url(sites[0].id));await page.locator('#sheetSelect').waitFor();
    for(const language of ['fa','en']){
      if(await page.locator('#languageSelect').inputValue()!==language){
        await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);
        await page.locator('#sheetSelect').waitFor();
      }
      assert.equal(await tables().count(),8,'/16 initially renders only eight /24 tables');
      await search('198.18.250.42',9);
      await assertRowspans('198.18.250.42');
      assert.match(await page.locator('.sheet-search-hit').textContent(),/first branch late host/);
      assert.match(await page.locator('#sheetSearchCount').textContent(),language==='fa'?/1 ردیف/:/1 matching rows/);
      await page.screenshot({path:path.join(outputDir,`ipam-16-search-jump-${language}.png`)});
      await search('198.18.0.1',8); // exact .1 must not match .10, .100 or prefix text
      assert.equal(await page.locator('.sheet-search-hit .map-ip-cell').getAttribute('data-ip'),'198.18.0.1');
      await search('198.18.255.254',9);await assertRowspans('198.18.255.254');
      await search('198.18.255.255',9); // last address, even when unregistered
      await search('198.18.256.1',8,0);
      await search('198.19.0.1',8,0);
      assert.match(await page.locator('#sheetSearchCount').textContent(),language==='fa'?/خارج از رنج/:/outside the selected range/);
      await search('First saved host',8);
      assert.equal(await page.locator('.vertical-subnet-table tr[hidden]').count(),0);
      await search('',8,0);
    }
    await search('198.18.12.42',9);
    await page.locator('#loadMoreTables').click();
    await page.waitForFunction(()=>document.querySelectorAll('.vertical-subnet-table').length===16);
    assert.equal(await page.locator('#sheetLiveSearch').inputValue(),'198.18.12.42');
    assert.equal(await page.locator('.map-ip-cell[data-ip="198.18.12.42"]').count(),1,'Loaded target must not be duplicated');
    assert.equal(await page.locator('.sheet-search-hit').count(),1);
    await search('198.18.250.42',17);
    await search('',16,0);
    await search('198.18.250.42',17);
    // Same CIDR in another company is a different search scope; no old query/window leaks.
    await page.goto(url(sites[1].id));await page.locator('#sheetSelect').waitFor();
    await page.waitForFunction(()=>document.querySelector('#sheetLiveSearch')?.value==='');
    assert.equal(await tables().count(),8);assert.equal(await page.locator('.sheet-search-hit').count(),0);
    await search('198.18.250.42',9);
    assert.match(await page.locator('.sheet-search-hit').textContent(),/second branch late host/);
    assert.doesNotMatch(await page.locator('.sheet-search-hit').textContent(),/first branch/);
    await page.goto(`/#/ipam/${sites[1].id}/198.18.250.0%2F24`);
    await page.waitForFunction(()=>document.querySelector('#sheetLiveSearch')?.value==='');
    assert.equal(await tables().count(),1);
    await search('198.18.250.42',1);await assertRowspans('198.18.250.42');
    await page.locator('.display-mode[data-mode="classic"]').click();
    assert.equal(await page.locator('#sheetLiveSearch').isDisabled(),true);
    assert.match(await page.locator('#sheetSearchCount').textContent(),/Select the vertical table/);
    await page.locator('.display-mode[data-mode="table"]').click();
    assert.equal(await page.locator('#sheetLiveSearch').inputValue(),'198.18.250.42');
    assert.equal(await page.locator('.sheet-search-hit').count(),1);
    assert.deepEqual(writes,[],'Sheet searching must not write, ping or run discovery');
    for(const site of sites)assert.deepEqual(await api(`/api/spaces/${site.id}/data`),site.before);
  } finally {
    await ui?.close();
    // Keep these /16 fixtures out of subsequent modules' shared company selectors.
    // Preservation assertions above run before removing only our own test data.
    for(const site of sites)await api(`/api/spaces/${site.id}`,'DELETE');
    for(const id of companyIds)await api(`/api/companies/${id}`,'DELETE');
  }
}
