import assert from 'node:assert/strict';
import {expect} from 'playwright/test';

// Reusable only inside a fixture owned by the caller. No company/user data lookup.
export async function visualPatchAcceptance({page,api,path,open,sourceSpec,screenshotDir,capture=name=>page.screenshot({path:screenshotDir+'/'+name})}){
 const before=(await api('GET',path)).links,panels=[];
 for(const code of ['PATCH-A','PATCH-B'])panels.push(await api('POST',path+'/panels',{code,name:'پنل هم‌نام مصنوعی',adapters:12,duplex:true},201));
 const openPanels=async()=>{const dialog=await open('patch-cord');await dialog.locator('[data-visual-patch-panel=a]').selectOption(panels[0].id);await dialog.locator('[data-visual-patch-panel=b]').selectOption(panels[1].id);return dialog;};
 let d=await openPanels(),posts=0;
 const count=r=>{if(r.method()==='POST'&&r.url().endsWith(path+'/batches'))posts++;};page.on('request',count);
 const field=k=>d.locator('[data-visual-patch-field="'+k+'"]');
 const socket=(role,port)=>d.locator('[data-visual-panel="'+panels[role==='a'?0:1].id+'"] [data-visual-panel-role="'+role+'"][data-visual-port="'+port+'"]');
 const details=async code=>{await field('code').fill(code);await field('name').fill('پچ‌کورد هم‌نام مصنوعی');await field('fiberType').selectOption('SM');await field('connectorA').selectOption('SC/UPC');await field('connectorB').selectOption('LC/APC');};
 const add=()=>d.getByRole('button',{name:'افزودن جفت به جدول',exact:true}).click();
 const close=()=>d.locator('[data-visual-close]').click();
 try{
  await expect(d.locator('[data-visual-tube]')).toHaveCount(0);await expect(d.locator('.fp-visual-range')).toBeHidden();await expect(d.locator('[data-connection-paste-box]')).toBeHidden();
  await d.locator('[data-visual-patch-face=a]').selectOption('front');await d.locator('[data-visual-patch-face=b]').selectOption('rear');
  await details('PC-A');await socket('a',1).click();await socket('b',2).click();await expect(d.locator('[data-connection-text=a]')).toHaveValue(/PATCH-A.*port1.*front/);await expect(d.locator('[data-connection-text=b]')).toHaveValue(/PATCH-B.*port2.*rear/);await add();
  await details('PC-B');await field('lengthM').fill('2.5');await socket('a',3).click();await socket('b',4).click();await add();
  await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(2);assert.equal(posts,0);assert.deepEqual((await api('GET',path)).links,before);
  // A local draft edit must keep the original queue on an occupied socket.
  const second=d.locator('[data-visual-row=draft]').filter({hasText:'PC-B'});await second.locator('[data-connection-edit]').click();await d.locator('[data-connection-text=b]').fill('PATCH-B/rear/2');await d.getByRole('button',{name:'اعمال ویرایش پیش‌نویس',exact:true}).click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');await expect(second).toContainText('port4');
  await d.locator('[data-connection-text=b]').fill('PATCH-B/rear/5');await d.getByRole('button',{name:'اعمال ویرایش پیش‌نویس',exact:true}).click();await expect(second).toContainText('port5');
  // Undo is local, then restore the reviewed second cord using typed endpoints.
  await d.locator('[data-visual-undo]').click();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);await details('PC-B');await field('lengthM').fill('2.5');await d.locator('[data-connection-text=a]').fill('PATCH-A/front/3');await d.locator('[data-connection-text=b]').fill('PATCH-B/rear/5');await add();
  await d.locator('[data-visual-mode]').selectOption('termination');
  const scoped=(await api('GET',path)).ends.find(e=>e.cableId===sourceSpec.cableId),sourceLabel=scoped.code+'/'+scoped.endSide+'/'+sourceSpec.first;
  await d.locator('[data-connection-text=a]').fill(sourceLabel);await d.locator('[data-connection-text=b]').fill('PATCH-A/rear/1');await add();
  await d.locator('[data-visual-mode]').selectOption('patch-cord');await expect(d.locator('[data-visual-row=draft]')).toHaveCount(3);assert.equal(posts,0);
  await capture('fiber-visual-patch-drafts-fa.png');
  const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(response.status(),201,await response.text());assert.equal((await response.json()).count,3);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);assert.equal(posts,1);
  const saved=(await api('GET',path)).links,cords=saved.filter(l=>l.patchCord?.code==='PC-A'||l.patchCord?.code==='PC-B');assert.equal(cords.length,2);
  for(const old of before)assert.deepEqual(saved.find(l=>l.id===old.id),old);
  assert.equal(cords.find(l=>l.patchCord.code==='PC-A').patchCord.lengthM,null);assert.equal(cords.find(l=>l.patchCord.code==='PC-B').patchCord.lengthM,2.5);assert.equal(cords.find(l=>l.patchCord.code==='PC-B').b.port,5);
  await close();await page.reload();d=await openPanels();const patch=cords.find(l=>l.patchCord.code==='PC-A');await d.locator('[data-visual-inspect="'+patch.id+'"]').click();
  await expect(d.locator('[data-visual-wire=saved]')).toHaveCount(2);const row=d.locator('[data-connection-id="'+patch.id+'"]');await expect(row).toContainText('پچ‌کورد');await expect(row).toContainText('A · SC/UPC');await expect(row).toContainText('B · LC/APC');await expect(row).not.toContainText('اتصال به پنل');await expect(row.locator('[data-connection-edit-saved]')).toHaveCount(1);
  // Trace starts at either actual socket, even when no cable core is selected.
  for(const [role,port,to] of [['a',1,'PATCH-B'],['b',2,'PATCH-A']]){
   await socket(role,port).click();await d.getByRole('button',{name:'ردیابی از سوکت انتخاب‌شده',exact:true}).click();await expect(d.locator('[data-visual-hop=patch-cord]')).toContainText('PC-A');await expect(d.locator('[data-visual-hop=panel]').last()).toContainText(to);await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(0);await expect(d.locator('[data-visual-trace-reason]')).toHaveAttribute('data-visual-trace-reason','panel');
  }
  await capture('fiber-visual-patch-reopened-fa.png');
  // Another writer occupies one proposed socket. Save must keep the old cords
  // and add neither member of this two-cord proposal.
  for(const [code,a,b] of [['PC-CONFLICT',7,8],['PC-NO-PARTIAL',9,10]]){await details(code);await socket('a',a).click();await socket('b',b).click();await add();}
  await api('POST',path+'/batches',{connections:[{a:{...sourceSpec,first:sourceSpec.first+1,last:sourceSpec.first+1},b:{panelId:panels[0].id,panelFace:'front',panelRevision:1,first:7,last:7}}]},201);
  const concurrent=(await api('GET',path)).links;await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');assert.deepEqual((await api('GET',path)).links,concurrent);await expect(d.locator('[data-visual-save]')).toBeDisabled();
  while(await d.locator('[data-visual-remove-draft]').count())await d.locator('[data-visual-remove-draft]').first().click();await close();
  d=await openPanels();await d.locator('[data-visual-patch-face=b]').selectOption('rear');
  // Two lanes of ONE physical duplex cord, with explicit crossed mapping.
  await details('DUP-CROSS');await field('mapping').selectOption('crossed');await socket('a',13).click();await socket('b',13).click();await add();await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);await expect(d.locator('[data-visual-wire=preview]')).toHaveCount(2);await expect(d.locator('[data-visual-count]')).toContainText('2');
  await api('POST',path+'/batches',{connections:[{a:{...sourceSpec,first:sourceSpec.first+2,last:sourceSpec.first+2},b:{panelId:panels[1].id,panelFace:'rear',panelRevision:1,first:14,last:14}}]},201);
  const blocked=(await api('GET',path)).links,blocker=blocked.find(l=>l.a.core===sourceSpec.first+2);await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');assert.deepEqual((await api('GET',path)).links,blocked);assert.ok(!blocked.some(l=>l.patchCord?.duplex?.code==='DUP-CROSS'));
  await api('DELETE',path+'/connections/'+blocker.id);await d.locator('[data-visual-refresh]').click();await expect(d.locator('[data-visual-save]')).toBeEnabled();
  const [duplexResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);assert.equal(duplexResponse.status(),201,await duplexResponse.text());assert.equal((await duplexResponse.json()).count,2);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);
  const duplexLinks=(await api('GET',path)).links.filter(l=>l.patchCord?.duplex?.code==='DUP-CROSS');assert.equal(duplexLinks.length,2);assert.equal(new Set(duplexLinks.map(l=>l.patchCord.duplex.id)).size,1);assert.deepEqual(duplexLinks.map(l=>[l.a.port,l.b.port]).sort((a,b)=>a[0]-b[0]),[[13,14],[14,13]]);
  await close();await page.reload();d=await openPanels();await d.locator('[data-visual-inspect="'+duplexLinks[0].id+'"]').click();
  for(const [role,port,to,lane] of [['a',13,14,'A → B'],['b',14,13,'B → A'],['a',14,13,'B → A'],['b',13,14,'A → B']]){
   await socket(role,port).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=patch-cord]')).toContainText(lane);await expect(d.locator('[data-visual-hop=panel]').last()).toContainText(' / '+to+' · ');await expect(d.locator('[data-visual-hop=cable]')).toHaveCount(0);
  }
  await d.locator('[data-connection-search]').fill('DUP-CROSS');await expect(d.locator('[data-visual-row=saved]')).toHaveCount(2);await expect(d.locator('[data-visual-tube]')).toHaveCount(0);
  await capture('fiber-visual-duplex-crossed-fa.png');await d.locator('[data-connection-search]').fill('');
  const afterDuplex=(await api('GET',path)).links;for(const old of cords)assert.deepEqual(afterDuplex.find(l=>l.id===old.id),old);
  // One normal edit from an existing simplex row. Reject the occupied
  // destination locally and keep the original until the entire save succeeds.
  const simplex=cords.find(l=>l.patchCord.code==='PC-A');
  await d.locator('[data-connection-edit-saved="'+simplex.id+'"]').click();await expect(field('code')).toHaveValue('PC-A');
  await d.locator('[data-connection-text=b]').fill('PATCH-B/rear/5');await d.locator('[data-connection-text-add]').click();await expect(d.locator('[data-connection-text-status]')).toContainText('اشغال');
  assert.deepEqual((await api('GET',path)).links,afterDuplex);
  await d.locator('[data-connection-text=b]').fill('PATCH-B/rear/6');await field('lengthM').fill('4.25');await d.locator('[data-connection-text-add]').click();
  await expect(d.locator('[data-visual-row=draft]')).toHaveCount(1);
  // Edit either saved lane; both exact lanes must be queued as one row.
  await d.locator('[data-connection-edit-saved="'+duplexLinks.find(l=>l.patchCord.duplex.laneA==='B').id+'"]').click();
  await expect(field('code')).toHaveValue('DUP-CROSS');await expect(field('mapping')).toHaveValue('crossed');
  await expect(d.locator('[data-connection-text=a]')).toHaveValue(/PATCH-A.*port13.*front/);
  await expect(d.locator('[data-connection-text=b]')).toHaveValue(/PATCH-B.*port13.*rear/);
  await field('mapping').selectOption('straight');await socket('b',15).click();await d.locator('[data-connection-text-add]').click();
  await expect(d.locator('[data-visual-row=draft]')).toHaveCount(2);await expect(d.locator('[data-visual-count]')).toContainText('3');
  await api('POST',path+'/batches',{connections:[{a:{...sourceSpec,first:sourceSpec.first+3,last:sourceSpec.first+3},b:{panelId:panels[1].id,panelFace:'rear',panelRevision:1,first:16,last:16}}]},201);
  const oldWithBlock=(await api('GET',path)).links,editBlock=oldWithBlock.find(l=>l.a.core===sourceSpec.first+3);
  await d.locator('[data-visual-save]').click();await expect(d.locator('[data-visual-status]')).toContainText('ذخیره تأیید نشد');assert.deepEqual((await api('GET',path)).links,oldWithBlock);
  await api('DELETE',path+'/connections/'+editBlock.id);await d.locator('[data-visual-refresh]').click();await expect(d.locator('[data-visual-save]')).toBeEnabled();
  await capture('fiber-visual-saved-patch-edit-drafts-fa.png');
  const [editResponse]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(path+'/batches')&&r.request().method()==='POST'),d.locator('[data-visual-save]').click()]);
  assert.equal(editResponse.status(),201,await editResponse.text());const editResult=await editResponse.json();assert.equal(editResult.count,3);assert.equal(editResult.replaced.length,3);await expect(d.locator('[data-visual-row=draft]')).toHaveCount(0);
  const final=(await api('GET',path)).links,newCords=final.filter(l=>['PC-A','PC-B'].includes(l.patchCord?.code)),newLanes=final.filter(l=>l.patchCord?.duplex?.code==='DUP-CROSS');
  assert.equal(newCords.find(l=>l.patchCord.code==='PC-A').b.port,6);assert.equal(newCords.find(l=>l.patchCord.code==='PC-A').patchCord.lengthM,4.25);
  assert.deepEqual(newCords.find(l=>l.patchCord.code==='PC-B'),cords.find(l=>l.patchCord.code==='PC-B'));
  assert.deepEqual(newLanes.map(l=>[l.a.port,l.b.port]).sort((a,b)=>a[0]-b[0]),[[13,15],[14,16]]);
  await close();await page.reload();d=await openPanels();await d.locator('[data-visual-inspect="'+newLanes[0].id+'"]').click();
  for(const [role,port,to] of [['a',13,15],['b',15,13],['a',14,16],['b',16,14]]){
   await socket(role,port).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop=patch-cord]')).toContainText('DUP-CROSS');await expect(d.locator('[data-visual-hop=panel]').last()).toContainText(' / '+to+' · ');
  }
  await capture('fiber-visual-saved-patch-edit-reopened-fa.png');await close();
  return{panels,cords:newCords,duplexLinks:newLanes,checks:{savedSimplexAndDuplexEdit:true,savedCordConflictPreservedAll:true,savedCordFourReverseTraces:true,visualPatchAB:true,patchDraftEditUndo:true,mixedPatchAtomicSave:true,patchReopenAndBothEndTrace:true,patchConflictNoPartialWrite:true,duplexCrossedAtomicConflict:true,duplexSeparateReverseLaneTrace:true,simplexPreserved:true,noInventedTubeOrPolarity:true}};
 }finally{page.off('request',count);}
}
