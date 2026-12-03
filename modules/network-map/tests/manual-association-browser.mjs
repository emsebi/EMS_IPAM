import assert from 'node:assert/strict';
import path from 'node:path';

export async function assertManualAssociationBrowser({page,api,outputDir,replaceSavedSerial}) {
  const suffix='?companyId=test-co',state=()=>api('/api/network-map/state'+suffix);
  const before=await state(),settings=await api('/api/network-map/settings'+suffix),snapshots=await api('/api/network-map/snapshots'+suffix);
  const collected=id=>before.topology.nodes.some(n=>n.id===id&&!n.id.startsWith('peer:')&&Number.isFinite(Date.parse(n.collectedAt)));
  const observed=before.topology.links.find(l=>collected(l.source)&&collected(l.target)&&l.sourcePort&&l.targetPort);
  assert.ok(observed,'Need two saved collected identities for association acceptance');
  const target=before.topology.nodes.find(n=>n.id===observed.source),writes=[];
  const onWrite=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')writes.push(new URL(req.url()).pathname);};
  page.on('request',onWrite);
  const created=await api('/api/network-map/manual-nodes'+suffix,'POST',{revision:before.topology.manualRevision||0,name:'Association <fixture>',deviceKind:'switch',address:target.address});
  const id=created.id;
  const open=async()=>{
    await page.locator('button.module-nav-link[data-module-id="network-map"]').click();
    await page.locator('#nmCompany').selectOption('test-co');
    await page.locator(`[data-id="${id}"]`).waitFor();
  };
  const edit=async()=>{
    const node=page.locator(`[data-id="${id}"]`);await node.focus();await node.press('Enter');
    await page.locator('#nmEditManualNode').click();
  };
  try {
    const linked=await api('/api/network-map/manual-links'+suffix,'POST',{revision:created.topology.manualRevision,source:id,target:observed.target,sourcePort:observed.sourcePort,targetPort:observed.targetPort,label:'Association cable'});
    const linkId=linked.id,unassociated=await state();
    await page.reload();await open();
    const previews=writes.length;
    for(const language of ['fa','en']){
      if(await page.locator('#languageSelect').inputValue()!==language){
        await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);await open();
      }
      await edit();assert.equal(await page.locator('#nmNodeAssociation').inputValue(),'','Equal management IP must not auto-associate');
      await page.locator('#nmNodeAssociation').selectOption(target.id);
      const preview=await page.locator('#nmAssociationPreview').textContent();
      assert.ok(preview.includes(target.id));assert.ok(preview.includes(target.name));
      assert.match(preview,language==='fa'?/تأیید زنده یا مسیر MAC نیست/:/not live verification or a MAC path/);
      for(const width of [390,1440]){
        await page.setViewportSize({width,height:980});
        const size=await page.locator('#nmNodeDialog').evaluate(el=>({content:el.scrollWidth,view:el.clientWidth}));
        assert.ok(size.content<=size.view+1,'Association form fits at '+width);
      }
      await page.screenshot({path:path.join(outputDir,`network-map-association-${language}.png`)});
      await page.locator('#nmNodeClose').click();
      assert.deepEqual(await state(),unassociated,'Preview and cancellation must not persist association');
    }
    assert.equal(writes.length,previews);
    await edit();await page.locator('#nmNodeAssociation').selectOption(target.id);
    await page.locator('#nmNodeForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');await page.locator('#nmNodeClose').click();
    const saved=await state(),review=saved.topology.manualLinkChecks.find(c=>c.manualId===linkId);
    assert.equal(saved.topology.manualNodes.find(n=>n.id===id).discoveredNodeId,target.id);
    assert.equal(saved.topology.manualNodes.find(n=>n.id===id).associationSerial,target.serial);
    assert.ok(review.matchingLinkIds.includes(observed.id));
    assert.equal(saved.topology.links.find(l=>l.id===linkId).state,'unknown');
    assert.deepEqual(saved.layout,before.layout);assert.deepEqual(saved.topology.manualLinks,unassociated.topology.manualLinks);
    assert.deepEqual(saved.topology.links.filter(l=>l.origin!=='manual'),before.topology.links);
    await page.reload();await open();
    const manual=page.locator(`[data-id="${id}"]`);await manual.focus();await manual.press('Enter');
    await page.locator('#nmOpenAssociated').click();
    assert.ok((await page.locator('#nmDetail').textContent()).includes(target.name));
    assert.equal(await page.locator('.nm-node.nm-selected').count(),2);
    await page.locator(`[data-associated-manual="${id}"]`).click();
    assert.equal(await page.locator('#nmNodeAssociation').inputValue(),target.id);
    await page.locator('#nmNodeClose').click();await page.locator('#nmManualLinks').click();
    const comparison=page.locator(`[data-reconcile-id="${linkId}"]`);
    assert.match(await comparison.textContent(),/Comparison uses explicit device associations/);
    assert.ok((await comparison.textContent()).includes(observed.protocol));
    await page.locator('#nmManualClose').click();
    await replaceSavedSerial(target.id,'REPLACEMENT-ONE');
    await page.reload();await open();
    const replaced=await state(),reviewWrites=writes.length;
    assert.equal(replaced.topology.associationChecks.find(c=>c.manualId===id).status,'serial-changed');
    assert.deepEqual(replaced.topology.manualLinkChecks.find(c=>c.manualId===linkId).matchingLinkIds,[]);
    for(const language of ['fa','en']){
      if(await page.locator('#languageSelect').inputValue()!==language){
        await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);await open();
      }
      await edit();
      const preview=page.locator('#nmAssociationPreview [data-association-state="serial-changed"]');
      assert.ok((await preview.textContent()).includes(target.serial));assert.ok((await preview.textContent()).includes('REPLACEMENT-ONE'));
      assert.equal(await page.locator('#nmSerialReview').isChecked(),false);
      for(const width of [390,1440]){
        await page.setViewportSize({width,height:980});
        const size=await page.locator('#nmNodeDialog').evaluate(el=>({content:el.scrollWidth,view:el.clientWidth}));
        assert.ok(size.content<=size.view+1,'Serial review fits '+width);
      }
      await page.screenshot({path:path.join(outputDir,`network-map-serial-review-${language}.png`)});
      await page.locator('#nmNodeClose').click();assert.deepEqual(await state(),replaced);
    }
    assert.equal(writes.length,reviewWrites,'Viewing a changed serial does not approve it');
    // Ordinary edits keep the prior serial, even if discovery has changed.
    await edit();await page.locator('#nmNodeForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');await page.locator('#nmNodeClose').click();
    assert.equal((await state()).topology.manualNodes.find(n=>n.id===id).associationSerial,target.serial);
    await edit();await page.locator('#nmSerialReview').check();
    // Replacement after preview must be rejected, not silently confirmed by Save.
    await replaceSavedSerial(target.id,'REPLACEMENT-TWO');
    const rejected=page.waitForResponse(r=>r.url().includes('/manual-nodes/')&&r.request().method()==='PUT');
    await page.locator('#nmNodeForm [type=submit]').click();assert.equal((await rejected).status(),409);
    await page.waitForFunction(()=>document.querySelector('#nmNodeError')?.textContent.includes('Reload and review'));
    assert.equal((await state()).topology.manualNodes.find(n=>n.id===id).associationSerial,target.serial);
    await page.locator('#nmNodeReload').click();
    await page.waitForFunction(()=>document.querySelector('#nmAssociationPreview')?.textContent.includes('REPLACEMENT-TWO'));
    assert.equal(await page.locator('#nmSerialReview').isChecked(),false);
    await page.locator('#nmSerialReview').check();await page.locator('#nmNodeForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');await page.locator('#nmNodeClose').click();
    const reReviewed=await state();
    assert.equal(reReviewed.topology.manualNodes.find(n=>n.id===id).associationSerial,'REPLACEMENT-TWO');
    assert.deepEqual(reReviewed.topology.manualLinkChecks.find(c=>c.manualId===linkId).matchingLinkIds,[observed.id]);
    assert.deepEqual(reReviewed.layout,before.layout);assert.deepEqual(reReviewed.topology.manualLinks,unassociated.topology.manualLinks);
    await replaceSavedSerial(target.id,'');await page.reload();await open();await edit();
    await page.locator('#nmAssociationPreview [data-association-state="serial-unavailable"]').waitFor();
    assert.equal(await page.locator('#nmSerialReview').isDisabled(),true);await page.locator('#nmNodeClose').click();
    assert.deepEqual((await state()).topology.manualLinkChecks.find(c=>c.manualId===linkId).matchingLinkIds,[]);
    await replaceSavedSerial(target.id,target.serial);await page.reload();await open();await edit();
    await page.locator('#nmSerialReview').check();await page.locator('#nmNodeForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');await page.locator('#nmNodeClose').click();
    await edit();
    await page.locator('#nmNodeAssociation').selectOption('');await page.locator('#nmNodeForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');await page.locator('#nmNodeClose').click();
    const removed=await state();
    assert.equal(removed.topology.manualNodes.find(n=>n.id===id).discoveredNodeId,'');
    assert.deepEqual(removed.topology.manualLinkChecks.find(c=>c.manualId===linkId).matchingLinkIds,[]);
    assert.deepEqual(removed.topology.manualLinks,unassociated.topology.manualLinks);
    assert.deepEqual(removed.layout,before.layout);
    assert.deepEqual(await api('/api/network-map/settings'+suffix),settings);
    assert.deepEqual(await api('/api/network-map/snapshots'+suffix),snapshots);
    assert.ok(writes.length>=2&&writes.every(p=>p.startsWith('/api/network-map/manual-nodes/')),'UI association only writes its explicit manual record; no scan/probe/settings writes');
  } finally {
    page.off('request',onWrite);
    await replaceSavedSerial(target.id,target.serial);
    const latest=await state();
    await api('/api/network-map/manual-nodes/'+id.slice(12)+suffix,'DELETE',{revision:latest.topology.manualRevision});
  }
  await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
  await page.locator('button.module-nav-link[data-module-id="network-map"]').click();await page.locator('#nmCompany').selectOption('test-co');
  const final=await state();
  assert.deepEqual(final.topology.nodes,before.topology.nodes);assert.deepEqual(final.topology.links,before.topology.links);assert.deepEqual(final.layout,before.layout);
}
