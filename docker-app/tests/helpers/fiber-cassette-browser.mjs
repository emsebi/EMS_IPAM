import assert from 'node:assert/strict';
import {expect} from 'playwright/test';
// Called from the existing isolated map/cable fixture; uses real UI writes.
export async function cassetteBrowser({page,api,base,cables,open}){
 const d=page.locator('[data-visual-point]'),core=(n,c=cables[0])=>d.locator('[data-visual-role="a"][data-visual-cable="'+c.id+'"][data-visual-core="'+n+'"]');
 const before=(await api('GET',base)).links;
 await d.locator('[data-cassette-add]').click();await d.locator('[data-cassette-code]').fill('CAS-01');await d.locator('[data-cassette-name]').fill('کاست مفصل آزمایشی');await d.locator('[data-cassette-capacity]').fill('4');
 const [created]=await Promise.all([page.waitForResponse(r=>r.url().endsWith(base+'/cassettes')&&r.request().method()==='POST'),d.locator('[data-cassette-commit]').click()]);assert.equal(created.status(),201);const cassette=await created.json();
 const slot=n=>d.locator('[data-cassette-owner="'+cassette.id+'"][data-cassette-slot="'+n+'"]');await expect(slot(4)).toBeVisible();
 const review=async(n,pos)=>{await core(n).click();await slot(pos).click();await d.locator('[data-cassette-review]').click();await expect(d.locator('[data-cassette-save]')).toBeDisabled();await expect(d.locator('[data-cassette-confirm]')).toBeEnabled();};
 const save=async()=>{await d.locator('[data-cassette-confirm]').check();const[r]=await Promise.all([page.waitForResponse(r=>r.url().includes(base+'/cassette-positions/')&&r.request().method()==='PUT'),d.locator('[data-cassette-save]').click()]);assert.equal(r.status(),200,await r.text());};
 await review(1,1);await d.locator('[data-cassette-confirm]').check();await core(2).click();await expect(d.locator('[data-cassette-confirm]')).not.toBeChecked();await expect(d.locator('[data-cassette-save]')).toBeDisabled();assert.deepEqual((await api('GET',base+'/cassettes')).positions,[]);
 await review(1,1);const fail=r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic placement failure'})});await page.route('**'+base+'/cassette-positions/*',fail);await d.locator('[data-cassette-confirm]').check();await d.locator('[data-cassette-save]').click();await expect(d.locator('[data-cassette-status]')).toContainText('ذخیره تأیید نشد');await expect(d.locator('[data-cassette-save]')).toBeDisabled();await page.unroute('**'+base+'/cassette-positions/*',fail);assert.deepEqual((await api('GET',base+'/cassettes')).positions,[]);
 for(let n=1;n<=4;n++){await review(n,n);await save();await expect(slot(n)).toHaveAttribute('data-occupied','true');}
 await d.locator('[data-visual-close]').click();await page.reload();await open();await d.locator('[data-visual-mode]').selectOption('splice');
 await expect(d.locator('[data-cassette-slot][data-occupied="true"]')).toHaveCount(4);await slot(1).click();await expect(slot(1)).toHaveAttribute('data-selected','true');
 for(const c of cables.slice(0,2)){await core(1,c).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop="splice"]').filter({hasText:'CAS-01 / 1'})).toHaveCount(1);}
 await d.locator('[data-cassette-edit="'+cassette.id+'"]').click();await expect(d.locator('[data-cassette-capacity]')).toBeDisabled();await d.locator('[data-cassette-name]').fill('کاست نام‌گذاری‌شده');await d.locator('[data-cassette-commit]').click();await expect(d.locator('[data-cassette-id="'+cassette.id+'"] header')).toContainText('کاست نام‌گذاری‌شده');
 // Releasing storage must not disconnect the optical splice or its cable path.
 await core(1).click();await d.locator('[data-cassette-release]').click();await d.locator('[data-cassette-review]').click();await save();await expect(slot(1)).toHaveAttribute('data-occupied','false');assert.deepEqual((await api('GET',base)).links,before);
 await core(1).click();await d.locator('[data-visual-run-trace]').click();await expect(d.locator('[data-visual-hop="cable"]')).toHaveCount(3);
 await review(2,1);await save();await expect(slot(2)).toHaveAttribute('data-occupied','false');
 await review(1,2);await d.locator('[data-cassette-confirm]').check();
 await api('PUT',base+'/cassettes/'+cassette.id,{code:'CAS-01',name:'کاست بازبینی‌شده',revision:2});
 await d.locator('[data-cassette-save]').click();await expect(d.locator('[data-cassette-status]')).toContainText('ذخیره تأیید نشد');await expect(d.locator('[data-cassette-save]')).toBeDisabled();await expect(slot(2)).toHaveAttribute('data-occupied','false');
 await review(1,2);await save();await expect(slot(2)).toHaveAttribute('data-occupied','true');
 page.once('dialog',x=>x.accept());await d.locator('[data-cassette-delete="'+cassette.id+'"]').click();await expect(d.locator('[data-cassette-status]')).toContainText('ذخیره تأیید نشد');await expect(slot(4)).toBeVisible();assert.deepEqual((await api('GET',base)).links,before);
 await slot(2).click();await d.locator('[data-visual-cassettes]').scrollIntoViewIfNeeded();await page.screenshot({path:'../docs/test-results/fiber-visual-cassettes-fa.png'});
 return cassette.id;
}
