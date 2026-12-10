import assert from 'node:assert/strict';
import path from 'node:path';

export async function assertPortEvidenceBrowser({page,select,target,cable,language,outputDir}) {
  const choose=async(id,port)=>{await select(id);await page.locator(`[data-port="${port}"]`).click();};
  await choose(target.id,'Gi1');
  assert.equal(await page.locator('[data-port-mac-row]').count(),1);
  assert.equal(await page.locator('[data-port-mac="02:00:00:00:00:60"]').count(),1);
  assert.equal(await page.locator('[data-port-mac="02:00:00:00:00:61"]').count(),0);
  assert.match(await page.locator('#nmPortDetail').textContent(),language==='fa'?/اطلاعات قدیمی یا ناموجود/:/Old or unavailable collection/);
  assert.equal(await page.locator(`[data-link="${cable.id}"] .nm-highlight`).count(),1);
  const recorded=page.locator(`[data-port-link="${cable.id}"]`);
  assert.match(await recorded.textContent(),/Gi1 ↔ Port 1/);
  assert.match(await recorded.textContent(),/Read-only cable fixture <uplink>/);
  assert.equal(await recorded.locator('uplink').count(),0,'saved cable labels must be escaped');
  await page.screenshot({path:path.join(outputDir,`network-map-port-evidence-${language}.png`),fullPage:true});
  await recorded.click();assert.equal(await page.locator('.nm-link-state[data-state="unknown"]').count(),1);
  assert.equal(await page.locator('#nmManualEditSelected').count(),0,'viewer cable navigation cannot expose editing');

  await choose(target.id,'Gi2');
  assert.equal(await page.locator('[data-port-link]').count(),0);
  assert.equal(await page.locator('.nm-link.nm-highlight').count(),0,'previous port highlights must clear');
  assert.equal(await page.locator('[data-port-mac="02:00:00:00:00:61"]').count(),1);
  await page.locator('[data-port-mac="02:00:00:00:00:61"]').click();
  await page.locator('.nm-trace-result').waitFor();
  assert.match(await page.locator('.nm-trace-result').textContent(),/02:00:00:00:00:61/);
  assert.equal(await page.locator('#nmTraceRegister').count(),0);

  await choose('198.51.100.20','Eth1/2');
  assert.equal(await page.locator('.nm-trace-result').count(),0,'port selection clears the old MAC path');
  assert.equal(await page.locator('[data-port-link]').count(),1);
  assert.equal(await page.locator('.nm-link.down.nm-highlight').count(),1);
  await page.locator('[data-port-link]').click();
  assert.equal(await page.locator('[data-bundle="Po50"] [data-member-state="suspended"]').count(),1);

  await choose('198.51.100.22','ether2');
  assert.equal(await page.locator('[data-port-mac-row]').count(),0,'bond MAC must not appear on a physical member');
  assert.equal(await page.locator('[data-port-link]').count(),1);
  await page.locator('[data-port="bond-lacp"]').click();
  assert.equal(await page.locator('[data-port-link]').count(),0,'member cable must not be invented on the logical port');
  assert.equal(await page.locator('[data-port-mac="02:00:00:00:00:73"]').count(),1);

  // Keyboard selection of a different device must reset the previous port.
  await select(target.id);assert.equal(await page.locator('#nmPortDetail').textContent(),'');
  await page.locator('[data-port="Gi1"]').click();
  if(language==='en'){
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.locator('#nmPortDetail').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'port details must fit a narrow screen');
    await page.locator('#nmPortDetail').screenshot({path:path.join(outputDir,'network-map-port-evidence-narrow.png')});
    await page.setViewportSize({width:1440,height:980});
  }
}
