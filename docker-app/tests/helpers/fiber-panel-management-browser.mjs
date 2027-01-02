import assert from 'node:assert/strict';
import {expect} from 'playwright/test';

export async function checkPanelManagement({page,api,root,rackPath,rackPanel,open,rack}){
 const panel=()=>root.locator('[data-optical-panel="'+rackPanel.id+'"]');
 const expand=async()=>{if(!await panel().evaluate(el=>el.open))await panel().locator('> summary').click();};
 const edit=()=>panel().locator('[data-panel-edit]'),code=()=>panel().locator('[data-panel-code]'),name=()=>panel().locator('[data-panel-name]'),save=()=>panel().locator('[data-panel-save]');
 const status=root.locator('> [role=status]'),url=rackPath+'/panels/'+rackPanel.id,before=await api('GET',rackPath);
 await expand();await expect(panel().locator('[data-panel-delete]')).toBeDisabled();await edit().click();await expect(save()).toBeDisabled();
 await name().fill('Discarded panel draft');await panel().locator('[data-panel-cancel]').click();await expect(panel().locator('[data-panel-editor]')).toHaveCount(0);assert.deepEqual(await api('GET',rackPath),before);
 await edit().click();await code().fill('ODF3-EDIT');await name().fill('Reviewed rack panel');
 await page.route('**'+url,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic panel edit retry'})}));
 await save().click();await expect(status).toContainText('Synthetic panel edit retry');await expect(code()).toHaveValue('ODF3-EDIT');await expect(save()).toBeEnabled();assert.deepEqual(await api('GET',rackPath),before);await page.unroute('**'+url);
 const [saved]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(url)&&r.request().method()==='PUT'),save().click()]);assert.equal(saved.status(),200);
 await expect(panel().locator('> summary')).toContainText('ODF3-EDIT');const renamed=await api('GET',rackPath);assert.deepEqual(renamed.links,before.links);assert.equal(renamed.panels.find(p=>p.id===rackPanel.id).revision,2);
 await page.reload();await open(rack.id);await expand();await panel().locator('[data-panel-port="3"]').click();await expect(root.locator('[data-optical-trace]')).toContainText('ODF3-EDIT');await expect(root.locator('[data-optical-trace]')).toContainText('Core 13');
 await edit().click();await name().fill('Old editor must not overwrite');await api('PUT',url,{code:'ODF3-EDIT',name:'Concurrent panel name',revision:2});
 const [conflict]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(url)&&r.request().method()==='PUT'),save().click()]);assert.equal(conflict.status(),409);await expect(status).toContainText('Panel changed');await expect(name()).toHaveValue('Old editor must not overwrite');
 await root.locator('> button').click();await expect(panel().locator('> summary')).toContainText('Concurrent panel name');await expand();await edit().click();await name().fill('Reviewed rack panel');
 await page.screenshot({path:'../docs/test-results/fiber-optical-panel-edit-en.png',fullPage:true});
 await name().press('Enter');await expect(panel().locator('> summary')).toContainText('Reviewed rack panel');assert.deepEqual((await api('GET',rackPath)).links,before.links);

 // Create an empty panel through the existing form, then delete only that identity.
 await root.getByText('New patch panel',{exact:true}).click();await root.getByPlaceholder('Panel code').fill('TEMP');await root.getByPlaceholder('Panel name').fill('Empty panel for removal');
 const [created]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(rackPath+'/panels')&&r.request().method()==='POST'),root.getByRole('button',{name:'Save panel',exact:true}).click()]);assert.equal(created.status(),201);const temporary=await created.json();
 const temp=()=>root.locator('[data-optical-panel="'+temporary.id+'"]'),del=()=>temp().locator('[data-panel-delete]');await temp().locator('> summary').click();
 page.once('dialog',async d=>{assert.match(d.message(),/Delete this empty patch panel/);assert.match(d.message(),/TEMP/);await d.dismiss();});await del().click();assert.ok((await api('GET',rackPath)).panels.some(p=>p.id===temporary.id));
 const deleteUrl='**'+rackPath+'/panels/'+temporary.id+'?revision=*';await page.route(deleteUrl,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic panel delete retry'})}));
 page.once('dialog',d=>d.accept());await del().click();await expect(status).toContainText('Synthetic panel delete retry');await expect(del()).toBeEnabled();await page.unroute(deleteUrl);
 await api('PUT',rackPath+'/panels/'+temporary.id,{code:'TEMP',name:'Changed before deletion',revision:1});
 page.once('dialog',d=>d.accept());const [staleDelete]=await Promise.all([page.waitForResponse(r=>r.url().includes('/panels/'+temporary.id+'?revision=')&&r.request().method()==='DELETE'),del().click()]);assert.equal(staleDelete.status(),409);await expect(status).toContainText('Panel changed');
 await root.locator('> button').click();await expect(temp().locator('> summary')).toContainText('Changed before deletion');await temp().locator('> summary').click();
 page.once('dialog',async d=>{assert.match(d.message(),/Changed before deletion/);await d.accept();});const [removed]=await Promise.all([page.waitForResponse(r=>r.url().includes('/panels/'+temporary.id+'?revision=2')&&r.request().method()==='DELETE'),del().click()]);assert.equal(removed.status(),200);await expect(temp()).toHaveCount(0);
 await page.reload();await open(rack.id);await expect(temp()).toHaveCount(0);assert.deepEqual((await api('GET',rackPath)).links,before.links);

 // Persian form is keyboard-usable; narrow dark controls keep the same record identity.
 await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);await open(rack.id);await expand();await edit().click();await expect(name()).toHaveValue('Reviewed rack panel');await name().fill('پنل رک بازبینی‌شده');
 await page.screenshot({path:'../docs/test-results/fiber-optical-panel-edit-fa.png',fullPage:true});await page.setViewportSize({width:430,height:1000});await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));
 await panel().screenshot({path:'../docs/test-results/fiber-optical-panel-edit-mobile.png'});await name().press('Enter');await expect(panel().locator('> summary')).toContainText('پنل رک بازبینی‌شده');
 await page.setViewportSize({width:1440,height:1100});await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('en')]);await open(rack.id);assert.deepEqual((await api('GET',rackPath)).links,before.links);

 // A late failed save is not rendered into the next company's UI.
 await expand();await edit().click();await name().fill('Obsolete draft');let release,readyResolve;const ready=new Promise(r=>{readyResolve=r;});
 await page.route('**'+url,r=>{release=()=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Obsolete panel edit failure'})});readyResolve();});
 await save().click();await ready;await page.locator('#fpPlantCompany').selectOption('');await expect(root).toHaveCount(0);await release();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await expect(page.getByText('Obsolete panel edit failure',{exact:true})).toHaveCount(0);await page.unroute('**'+url);
 await open(rack.id);assert.equal((await api('GET',rackPath)).panels.find(p=>p.id===rackPanel.id).name,'پنل رک بازبینی‌شده');
 return ['Panel edit cancel/error/retry/reload and stale revision preserve connected ports and trace','Empty panel delete cancellation/error/stale confirmation/reload retains other panels and links','Persian keyboard panel editing, narrow dark form and stale company response ownership'];
}
