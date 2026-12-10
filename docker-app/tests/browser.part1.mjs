// Real HTTP/UI checks with a temporary embedded PostgreSQL engine.
// Run: npm run test:browser (first run: npx playwright install chromium).
// No mock API, live devices or existing database are used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import {assertScopedMapBrowser} from '../../modules/network-map/tests/scoped-read-browser.mjs';
import {assertManualAssociationBrowser} from '../../modules/network-map/tests/manual-association-browser.mjs';

const appDir = path.resolve(import.meta.dirname, '..');
const port = process.env.EMS_TEST_PORT || '18191';
const baseURL = `http://127.0.0.1:${port}`;
const outputDir = path.resolve(appDir, '../docs/test-results');
await fs.mkdir(outputDir, { recursive: true });
const server = spawn(process.execPath, ['tests/helpers/embedded-server.mjs'], {
  cwd: appDir, env: { ...process.env, EMS_TEST_PORT: port }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});
let serverLog = '';
const checks = [];
const check = (name) => { checks.push(name); console.log(`PASS: ${name}`); };
let browser, page;
// Resolve and measure the current DOM in one browser task. A locator can retain
// a detached grid while an asynchronous Device Types refresh replaces page HTML.
function readDeviceTypeLayout(expectedIds) {
  const grid = document.getElementById('deviceTypesList');
  if (!grid?.isConnected) return null;
  const renderedIds = new Set([...grid.querySelectorAll('.edit-device-type')].map(button => button.dataset.id));
  if (!expectedIds.every(id => renderedIds.has(id))) return null;
  const rows = [...grid.querySelectorAll('.device-type-item')];
  const rectangles = rows.map(row => row.getBoundingClientRect());
  if (!rows.length || rectangles.some(rect => rect.width <= 0 || rect.height <= 0)) return null;
  const first = rows[0], name = first.querySelector('.device-type-info b').getBoundingClientRect();
  const actions = first.querySelector('.device-type-actions').getBoundingClientRect();
  return {
    columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
    positions: rectangles.map(rect => ({ x: Math.round(rect.x), y: Math.round(rect.y) })),
    firstRowCenterDelta: Math.abs((name.top + name.bottom) / 2 - (actions.top + actions.bottom) / 2),
    actionsWrap: getComputedStyle(first.querySelector('.device-type-actions')).flexWrap,
    firstHeight: rectangles[0].height,
    cards: rows.map((row, i) => ({ width: rectangles[i].width, scrollWidth: row.scrollWidth, clientWidth: row.clientWidth })),
  };
}
async function waitForDeviceTypeLayout(expectedIds) {
  const result = await page.waitForFunction(readDeviceTypeLayout, expectedIds);
  try { return await result.jsonValue(); }
  finally { await result.dispose(); }
}
try {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server startup timed out: ${serverLog}`)), 30000);
    const read = (chunk) => {
      serverLog += chunk;
      if (serverLog.includes('TEST_FIXTURES_READY')) { clearTimeout(timeout); resolve(); }
    };
    server.stdout.on('data', read); server.stderr.on('data', read);
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${serverLog}`)); });
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}),
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-zygote'],
  });
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 980 } });
  await context.addInitScript(() => {
    if (!localStorage.getItem('ems-language')) localStorage.setItem('ems-language', 'fa');
  });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  const api = async (url, method = 'GET', data, expected = 200, request = context.request) => {
    const response = await request.fetch(url, { method, ...(data === undefined ? {} : { data }), headers: { 'X-EMS-CSRF': '1' } });
    const body = await response.json();
    assert.equal(response.status(), expected, `${method} ${url}: ${JSON.stringify(body)}`);
    return body;
  };
  assert.equal((await api('/health')).database, 'ready');
  await api('/api/inventory', 'GET', undefined, 401);
  check('database health and unauthenticated API protection');
  await page.goto(baseURL);
  await page.locator('#loginUsername').fill('test-admin');
  await page.locator('#loginPassword').fill('Test-Password-01');
  await page.locator('#loginForm [type=submit]').click();
  await page.locator('#deviceTypesButton').waitFor({ state: 'visible' });
  check('real login and application bootstrap');
  // The header search is live, not a submit form. Ctrl+K disappears while typing.
  await page.locator('#searchInput').fill('192.0.2.50');
  await page.locator('#searchResults').waitFor({state:'visible'});
  await page.waitForFunction(()=>!document.querySelector('#searchResults')?.textContent?.includes('در حال جست‌وجو'));
  assert.equal(await page.locator('.searchbox kbd').isVisible(),false,'Ctrl+K must hide on nonempty global search');
  assert.equal(await page.locator('.searchbox button[type="submit"]').count(),0,'Global live search needs no submit button');
  await page.locator('#searchInput').fill('');
  assert.equal(await page.locator('.searchbox kbd').isVisible(),true,'Ctrl+K hint returns after clearing search');
  check('global header live search and non-overlapping Ctrl+K hint');


  // Light theme must render dark text and visible lines; dark mode must retain its palette.
  const readPalette=()=>page.evaluate(()=>{
    const root=getComputedStyle(document.documentElement);
    return ['--ink','--muted','--line','--soft'].reduce((out,key)=>{
      out[key]=root.getPropertyValue(key).trim();return out;
    },{});
  });
  const contrast=(foreground,background)=>{
    const rgb=v=>v.replace('#','').match(/.{2}/g).map(c=>parseInt(c,16)/255)
      .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
    const lum=rgb=>rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
    const a=lum(rgb(foreground)),b=lum(rgb(background));
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  };
  assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  const light=await readPalette();
  assert.ok(contrast(light['--ink'],'#ffffff')>=7,'Light mode primary text needs high contrast');
  assert.ok(contrast(light['--muted'],'#ffffff')>=4.5,'Light mode secondary labels need readable contrast');
  assert.ok(contrast(light['--line'],'#ffffff')>=2.5,'Light mode table borders should be visible');
  await page.locator('#themeButton').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  const dark=await readPalette();
  assert.equal(dark['--ink'],'#edf6ff','Dark mode main text color must remain unchanged');
  assert.equal(dark['--line'],'#29415d','Dark mode borders must remain unchanged');
  await page.locator('#themeButton').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  check('Light theme primary/secondary text and table-line contrast; dark palette preserved');

  await page.locator('#deviceTypesButton').click();
  await page.locator('#deviceTypeName').fill('Test Device');
  await page.locator('#deviceTypeForm [type=submit]').click();
  await page.locator('#deviceTypesList').getByText('Test Device', { exact: true }).waitFor();
  check('standalone Device Types creation');
  // Screenshot/user-feedback regression: compact Device Type rows must be inline,
  // desktop list multi-column, mobile single-column, with all actions on the same line.
  const demoTypeIds=[];
  for(let n=1;n<=5;n++){
    const created=await api('/api/device-types','POST',{name:'Layout Preview '+n,color:'#3157d5'},201);
    demoTypeIds.push(created.id);
  }
  // Hold the real refresh response: existing rows already exceed the former
  // count threshold, but must not qualify as the newly requested layout.
  let releaseTypes, typesReceived, typesDeadline;
  const heldTypes = new Promise(resolve => { releaseTypes = resolve; });
  const receivedTypes = new Promise((resolve, reject) => {
    typesReceived = resolve;
    typesDeadline = setTimeout(() => reject(new Error('Device Types refresh response was not intercepted')), 12000);
  });
  const holdTypes = async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    typesReceived();
    await heldTypes;
    await route.fulfill({ response });
  };
  await page.route('**/api/device-types', holdTypes);
  let desktopLayout;
  try {
    await page.locator('#deviceTypesButton').click();
    await receivedTypes;
    assert.equal(await page.evaluate(readDeviceTypeLayout, demoTypeIds), null,
      'Existing rows must not satisfy readiness while the real refresh is held');
    releaseTypes();
    desktopLayout = await waitForDeviceTypeLayout(demoTypeIds);
  } finally {
    releaseTypes();
    clearTimeout(typesDeadline);
    await page.unroute('**/api/device-types', holdTypes);
  }
  assert.ok(desktopLayout.columns>=2,'Device Types desktop must have multiple columns: '+JSON.stringify(desktopLayout));
  assert.ok(new Set(desktopLayout.positions.map(p=>p.x)).size>=2,'Cards should occupy multiple horizontal columns');
  assert.ok(desktopLayout.firstRowCenterDelta<15,'Name and Edit/Delete must appear on the same line');
  assert.equal(desktopLayout.actionsWrap,'nowrap');
  assert.ok(desktopLayout.firstHeight<=64,'Device Type rows should be compact: '+desktopLayout.firstHeight);
  await page.screenshot({path:path.join(outputDir,'device-types-compact-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  const mobileLayout = await waitForDeviceTypeLayout(demoTypeIds);
  assert.equal(mobileLayout.columns,1,'Device Types mobile should be a single column');
  assert.ok(mobileLayout.cards.every(c=>c.scrollWidth<=c.clientWidth+2),'Device Type action buttons must not overflow mobile cards');
  await page.screenshot({path:path.join(outputDir,'device-types-compact-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:980});
  for(const id of demoTypeIds)await api('/api/device-types/'+encodeURIComponent(id),'DELETE');
  check('Device Types compact desktop grid, single-row actions and mobile responsiveness');
  await page.locator('#inventoryButton').click();
  await page.locator('#newInventoryDevice').click();
  await page.locator('#inventoryCreateSpace').selectOption('test-space');
  await page.locator('#inventoryCreateIp').fill('192.0.2.50');
  await page.locator('#inventoryCreateForm [type=submit]').click();
  await page.locator('#hostName').fill('Workstation Test');
  await page.locator('#hostType').selectOption('Test Device');
  await page.locator('#hostMac').fill('02:00:00:00:00:50');
  await page.locator('#hostVlan').fill('20');
  await page.locator('#hostForm [type=submit]').click();
  await page.locator('#hostDialog').waitFor({ state: 'hidden' });
  await page.locator('.inventory-name').getByText('Workstation Test', { exact: true }).waitFor();
  const savedHost = (await api('/api/inventory')).items.find((h) => h.ip === '192.0.2.50');
  assert.equal(savedHost.type, 'Test Device');
  await page.locator(`.edit-inventory[data-id="${savedHost.id}"]`).click();
  await page.locator('#hostName').fill('Workstation Edited');
  await page.locator('#hostForm [type=submit]').click();
  await page.locator('#hostDialog').waitFor({ state: 'hidden' });
  await page.locator('.inventory-name').getByText('Workstation Edited', { exact: true }).waitFor();
  check('IP/device creation, type selection, MAC/VLAN storage and edit');

  const hostCountBeforeDuplicate = (await api('/api/inventory')).items.length;
  await page.locator('#newInventoryDevice').click();
  await page.locator('#inventoryCreateSpace').selectOption('test-space');
  await page.locator('#inventoryCreateIp').fill('192.0.2.50');
  await page.locator('#inventoryCreateForm [type=submit]').click();
  await page.waitForFunction(() => document.getElementById('inventoryCreateError')?.textContent.trim().length > 0);
  assert.equal(await page.locator('#inventoryCreateDialog').evaluate((dialog) => dialog.open), true);
  assert.equal(await page.locator('#hostDialog').evaluate((dialog) => dialog.open), false);
  const duplicateInventory = await api('/api/inventory');
  assert.equal(duplicateInventory.items.length, hostCountBeforeDuplicate);
  assert.equal(duplicateInventory.items.find((h) => h.ip === '192.0.2.50')?.name, 'Workstation Edited');
  await page.locator('#inventoryCreateDialog [data-close]').first().click();
  check('duplicate IP create is rejected without overwriting the existing device');

  // Browser feedback and URI contents are verified without invoking an OS protocol handler.
  await api('/api/hosts', 'PUT', { ...savedHost, name: 'Workstation Edited', connectionMethods: [{ type: 'WINBOX', port: 8291 }] });
  await page.locator('#inventoryButton').click();
  await page.locator('#refreshInventory').click();
  await page.locator(`.inventory-tools[data-id="${savedHost.id}"]`).click();
  await page.locator('#toolMenu [data-tool=MIK]').waitFor();
  // An external-scheme navigation has no handler in headless Linux; the dialog must remain usable.
  await page.locator('#toolMenu [data-tool=MIK]').click();
  await page.locator('#clientLaunchDialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#clientTarget').inputValue(), '192.0.2.50');
  const launchUrl = new URL(await page.locator('#clientLaunchLink').getAttribute('href'));
  assert.equal(launchUrl.protocol, 'emsipam-client:');
  assert.equal(launchUrl.searchParams.get('host'), '192.0.2.50');
  assert.equal(launchUrl.searchParams.get('port'), '8291');
  assert.equal(launchUrl.searchParams.has('password'), false);
  await page.locator('#clientTarget').click();
  assert.equal(await page.locator('#clientTarget').evaluate(el=>el.selectionEnd-el.selectionStart), '192.0.2.50'.length);
  await page.screenshot({ path: path.join(outputDir, 'client-connection.png'), fullPage: true });
  await page.locator('#clientLaunchDialog [data-close]').click();
  const clientGuide = await context.newPage();
  await clientGuide.goto('/client.html');
  const download = clientGuide.locator('a[download]');
  const archive = await context.request.get(await download.getAttribute('href'));
  assert.equal(archive.status(), 200);
  assert.equal((await archive.body()).subarray(0,2).toString(), 'PK');
  await clientGuide.screenshot({ path: path.join(outputDir, 'client-guide.png'), fullPage: true });
  await clientGuide.close();
  const ipamPreview = await context.newPage();
  await ipamPreview.goto('/#/ipam/test-space/192.0.2.0%2F24');
  await ipamPreview.locator('#sheetSelect').waitFor();
  await ipamPreview.locator('.display-mode[data-mode="table"]').click();
  await ipamPreview.locator('.vertical-subnet-table tbody tr').first().waitFor();
  const tableSize=await ipamPreview.locator('.vertical-subnet-table').first().evaluate(table=>{
    const tr=table.tBodies[0].rows[8],td=tr.cells[0],button=td.querySelector('.map-ip-cell');
    const row=tr.getBoundingClientRect(),content=button.getBoundingClientRect();
    const th=table.tHead.rows[0].cells[0].getBoundingClientRect();
    return {rowH:row.height,cellH:content.height,headH:th.height,
      buttonContained:content.top>=row.top-1&&content.bottom<=row.bottom+1};
  });
  assert.ok(tableSize.rowH>=30&&tableSize.rowH<=38,'/24 vertical IP rows must be compact: '+JSON.stringify(tableSize));
  assert.ok(tableSize.headH>=28&&tableSize.headH<=38,'/24 header must be compact: '+JSON.stringify(tableSize));
  assert.ok(tableSize.buttonContained,'/24 IP and device label must stay within the table row');
  await ipamPreview.screenshot({path:path.join(outputDir,'ipam-24-compact-table.png'),fullPage:true});
  await ipamPreview.locator('.display-mode[data-mode="classic"]').click();
  await ipamPreview.locator('.ip-map .ip-cell').first().waitFor();
  const gridSize=await ipamPreview.locator('.ip-map .ip-cell').first().evaluate(cell=>{
    const r=cell.getBoundingClientRect(),label=cell.querySelector('.host-name');
    return {height:r.height,labelContained:!label||label.getBoundingClientRect().bottom<=r.bottom+1};
  });
  assert.ok(gridSize.height>=39&&gridSize.height<=47,'/24 graphical cells should fit two lines tightly: '+JSON.stringify(gridSize));
  assert.ok(gridSize.labelContained,'/24 graphical cell must not crop its host label');
  await ipamPreview.screenshot({path:path.join(outputDir,'ipam-24-compact-grid.png'),fullPage:true});
  await ipamPreview.locator('.display-mode[data-mode="table"]').click();
  await ipamPreview.locator('.vertical-subnet-table tbody tr').first().waitFor();
  await ipamPreview.screenshot({ path: path.join(outputDir, 'ipam.png'), fullPage: true });
  // A single Import button accepts the same Portable JSON export as Excel/CSV.
  const beforePortablePreview = await api('/api/spaces/test-space/data');
  await ipamPreview.locator('#sheetPortableImport').click();
  await ipamPreview.locator('#bulkIpamDialog').waitFor({state:'visible'});
  assert.equal(await ipamPreview.locator('#bulkIpamSpace').inputValue(),'test-space');
  const accept=await ipamPreview.locator('#bulkIpamFile').getAttribute('accept');
  for(const extension of ['.json','.xlsx','.csv'])assert.ok(accept.includes(extension));
  const importRequests = [];
  const recordImport = request => { if (new URL(request.url()).pathname.startsWith('/api/imports/')) importRequests.push(request.url()); };
  ipamPreview.on('request', recordImport);
  try {
    for (const [name, buffer] of [['empty.csv', Buffer.alloc(0)], ['binary.csv', Buffer.from([0xff, 0xfe, 0x49, 0])],
      ['wrong-schema.xlsx', Buffer.from('[]')]]) {
      await ipamPreview.locator('#bulkIpamFile').setInputFiles({ name, mimeType: 'text/csv', buffer });
      await ipamPreview.locator('#bulkIpamForm [type=submit]').click();
      await ipamPreview.waitForFunction(() => /UTF-8|معتبر/.test(document.getElementById('bulkIpamPreview').textContent));
      await ipamPreview.locator('#bulkIpamForm [type=submit]:not([disabled])').waitFor();
      assert.equal(await ipamPreview.locator('#bulkIpamCommit').isDisabled(), true);
    }
    assert.deepEqual(importRequests, [], 'invalid non-workbook content must not reach a write or preview route');
    await ipamPreview.locator('#bulkIpamFile').setInputFiles({ name: 'truncated.csv', mimeType: 'text/csv', buffer: Buffer.from([0x50, 0x4b, 3, 4]) });
    const [badZip] = await Promise.all([
      ipamPreview.waitForResponse(r => new URL(r.url()).pathname === '/api/imports/ipam/preview'),
      ipamPreview.locator('#bulkIpamForm [type=submit]').click(),
    ]);
    assert.equal(badZip.status(), 400, 'ZIP signature alone is not a valid Excel workbook');
    await ipamPreview.locator('#bulkIpamForm [type=submit]:not([disabled])').waitFor();
    assert.equal(await ipamPreview.locator('#bulkIpamCommit').isDisabled(), true);
    assert.deepEqual(await api('/api/spaces/test-space/data'), beforePortablePreview);
  } finally { ipamPreview.off('request', recordImport); }
  check('unified picker rejects empty/binary/wrong-schema input and server rejects truncated XLSX without writes');
  await ipamPreview.locator('#bulkIpamFile').setInputFiles({
    name:'export-without-extension',mimeType:'application/octet-stream',
    buffer:Buffer.from('\ufeff' + ' '.repeat(1024) + JSON.stringify({format:'EMS-IPAM-SUBNET',formatVersion:1,
      source:{cidr:'192.0.2.0/24'},prefixes:[],hosts:[{ip:'192.0.2.48',name:'Portable preview'}]}))
  });
  await ipamPreview.locator('#bulkIpamForm [type=submit]').click();
  await ipamPreview.locator('#bulkIpamCommit:not([disabled])').waitFor();
  assert.ok((await ipamPreview.locator('#bulkIpamPreview').innerText()).includes('Portable JSON'));
  // Refusing dirty-form cancellation keeps the preview; accepting must close it without importing.
  ipamPreview.once('dialog', dialog => dialog.dismiss());
  await ipamPreview.locator('#bulkIpamDialog [data-close]').first().click();
  assert.equal(await ipamPreview.locator('#bulkIpamDialog').isVisible(), true);
  assert.equal(await ipamPreview.locator('#bulkIpamCommit').isDisabled(), false);
  ipamPreview.once('dialog', dialog => dialog.accept());
  await ipamPreview.locator('#bulkIpamDialog [data-close]').first().click();
  await ipamPreview.locator('#bulkIpamDialog').waitFor({state:'hidden'});
  assert.deepEqual(await api('/api/spaces/test-space/data'), beforePortablePreview, 'preview/cancel must not write');
  await ipamPreview.locator('#overviewBack').click();
  await ipamPreview.locator('#ipamExcelImport').click();
  await ipamPreview.locator('#bulkIpamDialog').waitFor({state:'visible'});
  assert.equal(await ipamPreview.locator('#bulkIpamSpace').inputValue(),'test-space');
  assert.equal(await ipamPreview.locator('#ipamPortableImport').count(),0);
  await ipamPreview.locator('#bulkIpamDialog [data-close]').first().click();
  check('Unified IPAM Import detects Portable JSON and accepts Excel/CSV in the same dialog');
  await ipamPreview.close();
  check('IPAM /24 table and graphical grid compactness with non-overlapping text');
  check('MIK link, IP-only default target, selectable fallback, client guide and ZIP download');

  // Fresh browser preferences default OFF; display changes never write prefix data.
  const colorSpace = await api('/api/spaces', 'POST', {
    companyId: 'test-co', name: 'Inherited display fixture', cidr: '198.18.64.0/22', color: '#aabbcc',
  }, 201);
  for (const [cidr, color] of [['198.18.64.0/23', '#3157d5'], ['198.18.65.0/24', '#ffffff'],
    ['198.18.64.128/25', '#11aa55'], ['198.18.64.0/26', '#ffffff']]) {
    await api('/api/prefixes', 'POST', { spaceId: colorSpace.id, cidr, name: 'Stored ' + cidr, color, inheritColorToChildren: true });
  }
  const colorBefore = await api(`/api/spaces/${colorSpace.id}/data`);
  const siblingBeforeColors = await api('/api/spaces/test-space/data');
  const colorContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 980 },
    storageState: { cookies: (await context.storageState()).cookies, origins: [] } });
  const colorPage = await colorContext.newPage();
  colorPage.setDefaultTimeout(12000);
  colorPage.on('pageerror', error => errors.push(error.message));
  const colorWrites = [];
  colorPage.on('request', request => {
    if (!['GET', 'HEAD'].includes(request.method())) colorWrites.push(request.method() + ' ' + request.url());
  });
  const colorToggle = colorPage.locator('.ipam-inheritance-display');
  const renderedColor = async (selector, property = '--range-color') =>
    colorPage.locator(selector).evaluate((element, key) => getComputedStyle(element).getPropertyValue(key).trim(), property);
  const assertOverviewColors = async inherited => {
    assert.equal(await renderedColor('.root-row-open[data-cidr="198.18.64.0/24"]'), inherited ? '#3157d5' : '#eef2f7');
    assert.equal(await renderedColor('.root-row-open[data-cidr="198.18.65.0/24"]'), '#ffffff', 'exact white survives either display setting');
    assert.equal(await renderedColor('.root-row-open[data-cidr="198.18.66.0/24"]'), inherited ? '#aabbcc' : '#eef2f7');
    assert.equal(await renderedColor('.root-prefix-open[data-cidr="198.18.64.0/22"]'), '#aabbcc', 'Space keeps its own stored color');
    assert.equal(await renderedColor('.root-prefix-open[data-cidr="198.18.64.0/23"]'), '#3157d5', 'parent keeps its own stored color');
  };
  const assertDetailColors = async (mode, inherited) => {
    const selector = mode === 'table' ? '.table-prefix' : '.tree-node';
    for (const [cidr, expected] of [['198.18.64.128/25', '#11aa55'], ['198.18.64.0/26', '#ffffff'],
      ['198.18.64.64/26', inherited ? '#3157d5' : '#eef2f7'],
      ['198.18.64.128/26', inherited ? '#11aa55' : '#eef2f7'],
      ['198.18.64.0/27', inherited ? '#ffffff' : '#eef2f7']]) {
      assert.equal(await renderedColor(`${selector}[data-cidr="${cidr}"]`), expected, `${mode}: ${cidr}`);
    }
    assert.equal(await renderedColor('.sheet-banner', '--sheet-color'), inherited ? '#3157d5' : '#eef2f7');
  };
  try {
    await colorPage.goto(`/#/ipam/${colorSpace.id}`);
    await colorToggle.waitFor();
    assert.equal(await colorPage.evaluate(() => localStorage.getItem('ems-show-inherited-subnet-colors')), null);
    assert.equal(await colorToggle.isChecked(), false, 'fresh browser defaults OFF');
    await assertOverviewColors(false);
    await colorToggle.check();
    await assertOverviewColors(true);
    await colorPage.reload();
    await colorToggle.waitFor();
    assert.equal(await colorToggle.isChecked(), true, 'explicit ON survives reload');
    await assertOverviewColors(true);
    await colorPage.locator('.overview-mode[data-mode="cards"]').click();
    assert.equal(await renderedColor('.subnet-tile[data-cidr="198.18.64.0/24"]', '--tile-color'), '#3157d5');
    await colorToggle.uncheck();
    assert.equal(await renderedColor('.subnet-tile[data-cidr="198.18.64.0/24"]', '--tile-color'), '#eef2f7');
    assert.equal(await renderedColor('.subnet-tile[data-cidr="198.18.65.0/24"]', '--tile-color'), '#ffffff');
    await colorPage.goto(`/#/ipam/${colorSpace.id}/198.18.64.0%2F24`);
    await colorToggle.waitFor();
    assert.equal(await colorToggle.isChecked(), false, 'OFF persists across navigation');
    for (const mode of ['table', 'tree']) {
      await colorPage.locator(`.display-mode[data-mode="${mode}"]`).click();
      await assertDetailColors(mode, false);
      await colorToggle.check();
      await assertDetailColors(mode, true);
      await colorToggle.uncheck();
      await assertDetailColors(mode, false);
    }
    await colorPage.reload();
    await colorToggle.waitFor();
    assert.equal(await colorToggle.isChecked(), false, 'explicit OFF survives reload');
    await assertDetailColors('tree', false);
    assert.equal(await colorPage.evaluate(() => localStorage.getItem('ems-show-inherited-subnet-colors')), 'false');
    assert.deepEqual(colorWrites, [], 'display-only toggle must not send any write request');
    assert.deepEqual(await api(`/api/spaces/${colorSpace.id}/data`), colorBefore, 'all stored colors, names and IDs remain unchanged');
    assert.deepEqual(await api('/api/spaces/test-space/data'), siblingBeforeColors, 'sibling data remains unchanged');
    check('inherited color display defaults OFF, preserves exact/white colors and data, and persists across overview/card/table/tree views');
    // Persisted ownership is separate from the display preference. Opting a
    // parent out blocks distant ancestors but leaves exact child colors intact.
    await colorToggle.check();
    await colorPage.goto(`/#/ipam/${colorSpace.id}`);
    await colorPage.locator('.overview-mode[data-mode="table"]').click();
    await colorPage.locator('.range-label-action[data-cidr="198.18.64.0/23"]').click();
    const inheritChoice = colorPage.locator('#prefixInheritColorToChildren');
    await inheritChoice.waitFor({ state: 'visible' });
    assert.equal(await inheritChoice.isChecked(), true);
    await inheritChoice.uncheck();
    await colorPage.locator('#prefixForm [type=submit]').click();
    await colorPage.locator('#prefixDialog').waitFor({ state: 'hidden' });
    await colorPage.reload();
    await colorToggle.waitFor();
    assert.equal(await colorToggle.isChecked(), true, 'display remains ON independently');
    assert.equal(await renderedColor('.root-row-open[data-cidr="198.18.64.0/24"]'), '#eef2f7', 'nearest opt-out blocks Space fallback');
    assert.equal(await renderedColor('.root-row-open[data-cidr="198.18.65.0/24"]'), '#ffffff');
    await colorPage.locator('.range-label-action[data-cidr="198.18.64.0/23"]').click();
    await inheritChoice.waitFor({ state: 'visible' });
    assert.equal(await inheritChoice.isChecked(), false, 'saved per-prefix OFF survives reload');
    await colorPage.locator('#prefixDialog [data-close]').first().click();
    await colorPage.locator('.range-label-action[data-cidr="198.18.66.0/23"]').click();
    await inheritChoice.waitFor({ state: 'visible' });
    assert.equal(await inheritChoice.isChecked(), false, 'new prefix editor defaults OFF');
    assert.equal(await colorPage.locator('#prefixName').getAttribute('required'), null, 'coloring does not require a typed name');
    await colorPage.locator('#prefixDialog [data-close]').first().click();
    await colorPage.goto(`/#/ipam/${colorSpace.id}/198.18.64.0%2F24`);
    await colorPage.locator('.display-mode[data-mode="table"]').click();
    assert.equal(await renderedColor('.table-prefix[data-cidr="198.18.64.64/26"]'), '#eef2f7');
    assert.equal(await renderedColor('.table-prefix[data-cidr="198.18.64.128/26"]'), '#11aa55', 'nearer opted-in child still propagates');
    assert.equal(await renderedColor('.table-prefix[data-cidr="198.18.64.0/26"]'), '#ffffff');
    const afterChoice = await api(`/api/spaces/${colorSpace.id}/data`);
    const parentBefore = colorBefore.prefixes.find(p => p.cidr === '198.18.64.0/23');
    const parentAfter = afterChoice.prefixes.find(p => p.id === parentBefore.id);
    assert.equal(parentAfter.inheritColorToChildren, false);
    const { updatedAt: oldTime, ...oldFields } = parentBefore;
    const { updatedAt: newTime, ...newFields } = parentAfter;
    assert.deepEqual(newFields, { ...oldFields, inheritColorToChildren: false });
    assert.deepEqual(afterChoice.prefixes.filter(p => p.id !== parentBefore.id), colorBefore.prefixes.filter(p => p.id !== parentBefore.id));
    assert.deepEqual(await api('/api/spaces/test-space/data'), siblingBeforeColors);
    check('per-prefix color propagation defaults OFF, persists independently, and preserves exact child white and nearer opt-in');
  } finally {
    await colorContext.close();
    await api(`/api/spaces/${colorSpace.id}`, 'DELETE');
  }

  await page.locator('#deviceTypesButton').click();
  const row = page.locator('#deviceTypesList .user-row').filter({ has: page.getByText('Test Device', { exact: true }) });
  await row.locator('.edit-device-type').click();
  await page.locator('#deviceTypeName').fill('Office Computer');
  await page.locator('#deviceTypeForm [type=submit]').click();
  await page.locator('#deviceTypesList').getByText('Office Computer', { exact: true }).waitFor();
  assert.equal((await api('/api/inventory')).items.find((h) => h.id === savedHost.id).type, 'Office Computer');
  await page.locator('#deviceTypesList .user-row').filter({ has: page.getByText('Office Computer', { exact: true }) }).locator('.delete-device-type').click();
  await page.waitForFunction(() => document.getElementById('deviceTypeError').textContent.length > 0);
  assert.ok((await api('/api/device-types')).items.some((i) => i.name === 'Office Computer'));
  await page.locator('#deviceTypeName').fill('Disposable Type');
  await page.locator('#deviceTypeForm [type=submit]').click();
  const unusedRow = page.locator('#deviceTypesList .user-row').filter({ has: page.getByText('Disposable Type', { exact: true }) });
  await unusedRow.locator('.delete-device-type').click();
  await unusedRow.waitFor({ state: 'hidden' });
  assert.ok(!(await api('/api/device-types')).items.some((i) => i.name === 'Disposable Type'));
  check('type rename propagates; used type deletion blocked; unused type deletion works');
  await page.screenshot({ path: path.join(outputDir, 'device-types.png'), fullPage: true });

  await page.locator('#radiosButton').click();

  // Persist real map coordinates via the Radio API, then verify the actual OSM-frame overlay.
  await api('/api/radio/location','PUT',{hostId:'ap2',latitude:35.689200,longitude:51.389000});
  await api('/api/radio/location','PUT',{hostId:'st2',latitude:35.696900,longitude:51.395600});
  await page.locator('.radio-ap-choice[data-id=ap2]').click();
  await page.locator('#radioGeoFrame').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#radioGeoDistances')?.textContent.includes('Station Two'));
  await page.waitForFunction(()=>document.querySelector('#radioGeoDistances')?.textContent.includes('km') ||
    document.querySelector('#radioGeoDistances')?.textContent.includes(' m'));
  const geographicFrame=page.frameLocator('#radioGeoFrame');
  await geographicFrame.locator('.radio-pin.ap').waitFor();
  await geographicFrame.locator('.radio-pin.station').waitFor();
  assert.equal(await geographicFrame.locator('.radio-link').count(),1);
  const savedRadioLocations=await api('/api/radio/locations?apId=ap2');
  assert.equal(savedRadioLocations.items.length,2);
  await page.locator('.radio-geo-panel').screenshot({path:path.join(outputDir,'radio-geographic-map.png')});
  check('Radio geographic map persists AP and station GPS and renders actual OSM overlay, link and distance');

  await page.locator('.radio-station-list').getByText('Station Two', { exact: true }).waitFor();
  assert.equal(await page.locator('.radio-station-list').getByText('Station One', { exact: true }).count(), 0);

  // Radio 2.3: two actual saved AP→Station groups, independently selectable on one map.
  await page.locator('.radio-ap-choice[data-id="ap1"]').click();
  await page.locator('#radioGeoTarget').selectOption('ap1');
  await page.locator('#radioGeoLatitude').fill('35.6800');
  await page.locator('#radioGeoLongitude').fill('51.3800');
  await page.locator('#radioGeoSave').click();
  await page.waitForFunction(() => !document.getElementById('radioGeoSave')?.disabled);
  await page.locator('#radioGeoTarget').selectOption('st1');
  await page.locator('#radioGeoLatitude').fill('35.6810');
  await page.locator('#radioGeoLongitude').fill('51.3810');
  await page.locator('#radioGeoSave').click();
  await page.waitForFunction(() => !document.getElementById('radioGeoSave')?.disabled);
  await page.locator('.radio-ap-choice[data-id="ap2"]').click();
  await page.locator('#radioMapAll').click();
  const multiFrame=page.frameLocator('#radioGeoFrame');
  await multiFrame.locator('line.radio-link[data-station-id="st1"][data-ap-id="ap1"]').waitFor({state:'attached'});
  await multiFrame.locator('line.radio-link[data-station-id="st2"][data-ap-id="ap2"]').waitFor({state:'attached'});
  assert.equal(await multiFrame.locator('line.radio-link').count(),2);
  assert.equal(await multiFrame.locator('.radio-pin.ap').count(),2);
  assert.equal(await multiFrame.locator('.radio-pin.station').count(),2);
  // Regression: selecting a coordinate MUST NOT change the map zoom or center.
  const radioTiles=()=>multiFrame.locator('#radioTiles img').evaluateAll(images=>images.map(img=>[img.src,img.style.left,img.style.top]));
  const tilesBeforeRadioPick=await radioTiles();
  const longitudeBeforePick=await page.locator('#radioGeoLongitude').inputValue();
  await multiFrame.locator('#radioMap').click({position:{x:200,y:185}});
  await page.waitForFunction(old=>document.getElementById('radioGeoLongitude')?.value!==old,longitudeBeforePick);
  await page.waitForTimeout(80);
  assert.deepEqual(await radioTiles(),tilesBeforeRadioPick,'Selecting a radio position must not jump to another area.');
  await page.locator('#radioGeoFocus').click();
  await multiFrame.locator('#fitRadio').click();
  await multiFrame.locator('line.radio-link[data-station-id="st2"][data-ap-id="ap2"]').waitFor({state:'attached'});

  assert.equal(await page.locator('.radio-doc-grid').count(),0);
  assert.equal(await page.locator('.radio-doc-compact').count(),1);
  assert.ok((await page.locator('#radioGeoFrame').evaluate(el=>el.getBoundingClientRect().height))>=540);
  await page.locator('.radio-map-choose-station[data-id="st1"]').uncheck();
  await multiFrame.locator('line.radio-link[data-station-id="st1"]').waitFor({state:'detached'});
  assert.equal(await multiFrame.locator('line.radio-link[data-station-id="st2"]').count(),1);
  await page.locator('.radio-map-choose-station[data-id="st1"]').check();
  await multiFrame.locator('line.radio-link[data-station-id="st1"]').waitFor({state:'attached'});
  await page.locator('.radio-map-choose-ap[data-id="ap1"]').uncheck();
  await multiFrame.locator('line.radio-link[data-station-id="st1"]').waitFor({state:'detached'});
  assert.equal(await multiFrame.locator('line.radio-link[data-station-id="st2"]').count(),1);
  await page.locator('#radioMapNone').click();
  await page.waitForFunction(() => document.getElementById('radioMapSelectedCount')?.textContent.includes('0 AP'));
  await page.locator('#radioMapAll').click();
  await multiFrame.locator('line.radio-link[data-station-id="st1"][data-ap-id="ap1"]').waitFor({state:'attached'});
  assert.equal(await multiFrame.locator('line.radio-link').count(),2);
  check('Radio 2.3 multi-AP map, parent links, visibility controls and unified Station panel');
  await page.screenshot({path:path.join(outputDir,'radio-multi-ap-dashboard.png'),fullPage:true});

  await page.locator('#addSelectedStation').click();
  assert.equal(await page.locator('#radioQuickParent').inputValue(), 'ap2');
  assert.equal(await page.locator('#radioQuickMode').inputValue(), 'station');
  await page.screenshot({ path: path.join(outputDir, 'radios.png'), fullPage: true });
  for (const width of [1440, 820, 390]) {
    await page.setViewportSize({ width, height: 980 });
    const dimensions = await page.evaluate(() => ({ content: document.documentElement.scrollWidth, view: innerWidth }));
    assert.ok(dimensions.content <= dimensions.view + 1, `Radio page overflows at ${width}: ${JSON.stringify(dimensions)}`);
  }
  await page.screenshot({ path: path.join(outputDir, 'radios-mobile.png'), fullPage: true });
  await page.locator('.nav-group summary').click();
  await page.locator('#radiosButton').click();
  await page.locator('.radio-station-list').getByText('Station Two', { exact: true }).waitFor();
  assert.equal(await page.locator('.nav-group').getAttribute('open'), null);
  await page.setViewportSize({ width: 1440, height: 980 });
  check('AP selection shows only its stations; parent retained; responsive widths and mobile submenu');

  await page.locator('#networkAccessButton').click();
  await page.locator('.access-records').getByText('Workstation Edited', { exact: true }).waitFor();
  // Screenshot regression: the MAC / IP / Device headings must start at the same
  // inline edge as their corresponding cells, including English and Persian direction.
  const alignment=await page.locator('.access-records .inventory-table').evaluate(table=>{
    const initialDir=table.getAttribute('dir'),outputs={};
    const inset=(el)=>{
      const cell=el.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(el);
      const glyph=range.getBoundingClientRect(),direction=getComputedStyle(el).direction;
      return direction==='rtl'?cell.right-glyph.right:glyph.left-cell.left;
    };
    for(const direction of ['ltr','rtl']){
      table.setAttribute('dir',direction);
      outputs[direction]=[1,2,3].map(i=>{
        const heading=table.querySelector('thead th:nth-child('+i+')');
        const data=table.querySelector('tbody tr:first-child td:nth-child('+i+')');
        return {column:i,heading:inset(heading),data:inset(data),
          headingAlign:getComputedStyle(heading).textAlign,dataAlign:getComputedStyle(data).textAlign};
      });
    }
    if(initialDir===null)table.removeAttribute('dir');else table.setAttribute('dir',initialDir);
    return outputs;
  });
  for(const [mode,columns] of Object.entries(alignment)){
    for(const cell of columns){
      assert.ok(Math.abs(cell.heading-cell.data)<=5,
        'Network Access '+mode+' heading '+cell.column+' offset from data: '+JSON.stringify(cell));
    }
  }
  check('MAC / IP / Device table headings aligned with values in LTR and RTL');
  await page.locator('#personnelTab').click();
  await page.locator('#managePersonnel').click();
  await page.locator('#personnelName').fill('Test Person');
  await page.locator('#personnelForm [type=submit]').click();
  await page.locator('#personnelList').getByText('Test Person', { exact: true }).waitFor();
  await page.locator('#personnelDialog [data-close]').first().click();
  await page.locator('.access-records').getByText('Test Person', { exact: true }).waitFor();
  const persons = await api('/api/personnel?q=Test&offset=0&limit=1');
  assert.equal(persons.total, 1); assert.equal(persons.items[0].fullName, 'Test Person');
  const exported = await context.request.get('/api/personnel/export?q=Test');
  assert.equal(exported.status(), 200); assert.match(await exported.text(), /Test Person/);
  check('MAC and Personnel tabs; name-only personnel create; refresh, search and export');

  await page.locator('button.module-nav-link[data-module-id="radius"]').click();
  await page.locator('.r-tabs button[data-tab="clients"]').waitFor({ state: 'visible' });
  assert.match(page.url(), /#\/module\/radius$/);
  await page.locator('#companySelect').waitFor({state:'hidden'});
  assert.equal(await page.locator('#spaceSelect').isVisible(), false);

  await page.locator('.r-tabs button[data-tab="collections"]').click();
  await page.locator('#rAdd').click();
  assert.equal(await page.locator('#rCollectionForm [name="companyId"]').count(), 0);
  await page.locator('#rCollectionForm [name="name"]').fill('Browser Hotspot');
  assert.equal(await page.locator('#rCollectionForm [name="members"]').count(), 0);
  await page.locator('#rCollectionForm [type=submit]').click();
  await page.locator('.r-list').getByText('Browser Hotspot', { exact: true }).waitFor();

  await page.locator('.r-tabs button[data-tab="clients"]').click();
  await page.locator('#rSecretsOpen').click();
  assert.equal(await page.locator('#rSecretForm [name="companyId"]').count(), 0);
  await page.locator('#rSecretForm [name="name"]').fill('Browser Shared Secret');
  await page.locator('#rSecretForm [name="secret"]').fill('shortsec');
  await page.locator('#rSecretForm [type=submit]').click();
  await page.locator('.r-secret-list').getByText('Browser Shared Secret', { exact: true }).waitFor();
  const secretRow = page.locator('.r-secret-list tbody tr').filter({ hasText: 'Browser Shared Secret' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await secretRow.locator('.rRevealSecret').click();
  await page.waitForFunction(() => document.querySelector('#rCredentialValue')?.value === 'shortsec');
  await page.locator('#rCredentialCopy').click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'shortsec');
  await page.locator('#rCredentialHide').click();
  assert.equal(await page.locator('#rCredentialValue').inputValue(), '');
  assert.equal(await page.locator('#rCredentialDialog').evaluate(el => el.open), false);
  await page.locator('#rSecretClose').click();

  await page.locator('#rAdd').click();
  assert.equal(await page.locator('#rClientForm [name="companyId"]').count(), 0);
  await page.locator('#rClientForm [name="label"]').fill('Browser NAS');
  await page.locator('#rClientForm [name="nasIp"]').fill('192.0.2.200');
  await page.locator('#rClientForm [name="secretProfileId"]').selectOption({ label: 'Browser Shared Secret' });
  const collectionChoice = page.locator('#rClientCollections .r-rule-check').filter({ hasText: 'Browser Hotspot' });
  await collectionChoice.locator('.rClientCollection').check();
  await page.locator('#rClientForm [type=submit]').click();
  await page.locator('.r-list').getByText('Browser NAS', { exact: true }).waitFor();
  const radiusDevices = await api('/api/radius-ops/devices');
  const browserNas = radiusDevices.items.find((item) => item.label === 'Browser NAS');
  assert.equal(browserNas.companyId, null); assert.ok(browserNas); assert.equal(browserNas.nasIp, '192.0.2.200');
  assert.equal(browserNas.secretProfileName, 'Browser Shared Secret');
  assert.deepEqual(browserNas.collectionNames, ['Browser Hotspot']);
  assert.equal(Object.hasOwn(browserNas, 'secret'), false);

  await page.locator('.r-tabs button[data-tab="groups"]').click();
  await page.locator('#rAdd').click();
  assert.equal(await page.locator('#rGroupForm [name="companyId"]').count(), 0);
  await page.locator('#rGroupForm [name="name"]').fill('Network Admin');
  await page.locator('#rGroupForm [name="ciscoPrivilege"]').fill('15');
  await page.locator('#rGroupForm [name="mikrotikPreset"]').selectOption('full');
  await page.locator('#rGroupForm [type=submit]').click();
  await page.locator('.r-list').getByText('Network Admin', { exact: true }).waitFor();

  await page.locator('.r-tabs button[data-tab="collections"]').click();
  const collectionRow = page.locator('.r-list tbody tr').filter({ hasText: 'Browser Hotspot' });
  await collectionRow.getByText('Browser NAS', { exact: false }).waitFor();
  await page.screenshot({path:path.join(outputDir,'radius-1.1.0-collections.png'),fullPage:true});

  await page.locator('.r-tabs button[data-tab="users"]').click();
  await page.locator('#rAdd').click();
  assert.equal(await page.locator('#rUserForm [name="companyId"]').count(), 0);
  await page.locator('#rUserForm [name="username"]').fill('browseradmin');
  await page.locator('#rUserForm [name="label"]').fill('Browser Admin');
  await page.locator('#rUserForm [name="password"]').fill('1234');
  const accessRow = page.locator('.r-rule-row').filter({ hasText: 'Browser Hotspot' });
  await accessRow.locator('.rRuleCheck').check();
  await accessRow.locator('.rRuleProfile').selectOption({ label: 'Network Admin' });
  await page.locator('#rUserForm [type=submit]').click();
  await page.locator('.r-list').getByText('browseradmin', { exact: true }).waitFor();
  const radiusUsers = await api('/api/radius-ops/accounts');
  const browserUser = radiusUsers.items.find((item) => item.username === 'browseradmin');
  assert.equal(browserUser.companyId, null); assert.ok(browserUser); assert.equal(browserUser.accessRules.length, 1);
  assert.equal(browserUser.accessRules[0].collectionName, 'Browser Hotspot');
  assert.equal(browserUser.accessRules[0].profileName, 'Network Admin');
  assert.equal(Object.hasOwn(browserUser, 'password'), false);
  await page.screenshot({path:path.join(outputDir,'radius-1.1.0-users.png'),fullPage:true});
  const userRow = page.locator('.r-list tbody tr').filter({ hasText: 'browseradmin' });
  await userRow.locator('.rRevealPassword').click();
  await page.waitForFunction(() => document.querySelector('#rCredentialValue')?.value === '1234');
  await page.screenshot({ path: path.join(outputDir, 'radius-password-display.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#rCredentialValue')?.value === '');
  // Viewing the saved value must not erase an unsaved replacement in the edit form.
  await userRow.locator('.rEdit').click();
  await page.locator('#rUserForm [name=password]').fill('unsaved-replacement');
  await page.locator('#rUserForm .rRevealPassword').click();
  await page.waitForFunction(() => document.querySelector('#rCredentialValue')?.value === '1234');
  await page.locator('#rCredentialClose').click();
  assert.equal(await page.locator('#rUserForm [name=password]').inputValue(), 'unsaved-replacement');
  await page.locator('#rCancel').click();
  for (const [route, value] of [[`/api/radius-ops/accounts/${browserUser.id}/reveal-password`, '1234'], [`/api/radius-ops/secret-profiles/${browserNas.secretProfileId}/reveal`, 'shortsec']]) {
    const response = await context.request.post(route, { data: {}, headers: { 'X-EMS-CSRF': '1' } });
    assert.equal(response.status(), 200);
    assert.match(response.headers()['cache-control'], /no-store/);
    assert.equal((await response.json()).value, value);
    await api(route, 'GET', undefined, 404);
    const anonymous = await browser.newContext({ baseURL });
    await api(route, 'POST', {}, 401, anonymous.request);
    await anonymous.close();
  }
  check('Admin can reveal, copy and hide saved RADIUS credentials without changing unsaved edits; responses are not cached');

  await page.locator('.r-tabs button[data-tab="clients"]').click();
  await page.locator('#rOpenConfig').click();
  await page.locator('#rConfigForm [name="clientId"]').selectOption({ label: 'Browser NAS — 192.0.2.200' });
  await page.locator('#rConfigForm [name="vendor"]').selectOption('cisco-ios');
  await page.locator('#rConfigForm [name="radiusIp"]').fill('192.0.2.5');
  await page.locator('#rConfigForm [type=submit]').click();
  await page.locator('#rConfigText').getByText(/aaa new-model/).waitFor();
  const configText = await page.locator('#rConfigText').textContent();
  assert.match(configText, /radius server EMS-RADIUS/);
  assert.match(configText, /SET_SHARED_SECRET_HERE/);
  assert.equal(configText.includes('shortsec'), false);
  assert.equal(configText.includes('1234'), false);
  check('RADIUS simple client/group/user flow persists and manual config is generated');

  await page.locator('#rConfigClose').click();
  await page.locator('.r-tabs button[data-tab="clients"]').click();
  await page.locator('.r-list').getByText('Browser NAS', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(outputDir, 'radius.png'), fullPage: true });

  // New integration panel: real DB records, no synthetic product screenshot.
  await page.locator('button.module-nav-link[data-module-id="operations-overview"]').click();
  await page.locator('.ov-tabs button').first().waitFor();
  assert.equal(await page.locator('.ov-tabs button').count(),5);
  await page.locator('.ov-root .ov-stat').first().waitFor();
  await page.screenshot({path:path.join(outputDir,'operations-ipam.png'),fullPage:true});
  await page.locator('.ov-tabs button').nth(1).click();
  await page.locator('.ov-facts').waitFor();
  await page.screenshot({path:path.join(outputDir,'operations-sites.png'),fullPage:true});
  await page.locator('.ov-tabs button').nth(2).click();
  await page.locator('.ov-panel select.ov-select').selectOption('ap2');
  await page.locator('.ov-graph').waitFor();
  await page.locator('.ov-table').getByText('Station Two',{exact:true}).waitFor();
  assert.equal(await page.locator('.ov-table').getByText('Station One',{exact:true}).count(),0);
  await page.screenshot({path:path.join(outputDir,'operations-radio.png'),fullPage:true});
  await page.locator('.ov-tabs button').nth(3).click();
  await page.locator('.ov-table').getByText('Browser Hotspot',{exact:true}).waitFor();
  await page.screenshot({path:path.join(outputDir,'operations-radius.png'),fullPage:true});
  let unexpectedScan=false;
  const countMapWrites = req => {
    if (req.url().includes('/api/network-map/') && req.method()!=='GET') unexpectedScan=true;
  };
  page.on('request',countMapWrites);
  await page.locator('.ov-tabs button').nth(4).click();
  await page.locator('.ov-toolbar select.ov-select').selectOption('test-co');
  await page.locator('.ov-root .ov-metrics').waitFor();
  assert.equal(unexpectedScan,false,'overview must not initiate collection or layout writes');
  page.off('request',countMapWrites);
  await page.screenshot({path:path.join(outputDir,'operations-network-snapshot.png'),fullPage:true});
  check('Operations Overview five tabs use saved records, preserve AP ownership and avoid automatic scans');
  await page.locator('button.module-nav-link[data-module-id="radius"]').click();
  await page.locator('.r-tabs').waitFor();


  // Keep map-only overlapping inventory out of earlier module layout fixtures.
  const inventoryBeforeTrace=(await api('/api/inventory')).items.map(h=>h.id).sort();
  const traceSpace=await api('/api/spaces','POST',{companyId:'test-co',name:'Overlapping fixture',cidr:'192.0.2.0/23'},201);
  await api('/api/hosts','PUT',{spaceId:'test-space',ip:'192.0.2.60',name:'Trace candidate A',mac:'02:00:00:00:00:60'});
  await api('/api/hosts','PUT',{spaceId:traceSpace.id,ip:'192.0.2.60',name:'Trace candidate B',mac:'02:00:00:00:00:61'});
  await page.reload();
  // Static sidebar elements can be visible before asynchronous bootstrap registers click handlers.
  await page.locator('button.module-nav-link[data-module-id="radius"]').waitFor({state:'visible'});
  // Finish restoring the RADIUS route after reload before navigating away.
  // Module navigation is registered before the asynchronous route content renders.
  await page.locator('.r-tabs').waitFor({state:'visible'});
  // Isolated NAC draft UI: no RADIUS live change, network access or switch commands.
  await page.locator('#networkAccessButton').click();
  await page.locator('#nacProfilesTab').click();
  await page.locator('#nacProfileName').waitFor({state:'visible'});
  assert.match(page.url(), /#\/module\/network-access$/);
  await page.locator('#nacProfileName').fill('Browser Guest 77');
  await page.locator('#nacKnownMode').selectOption('accept-vlan');
  await page.locator('#nacKnownVlan').fill('14');
  await page.locator('#nacUnknownMode').selectOption('guest-vlan');
  await page.locator('#nacGuestVlan').fill('77');
  await page.locator('#nacProfileEnabled').check();
  await page.locator('#nacSaveProfile').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#nacProfileChoice option')].some(o => o.textContent === 'Browser Guest 77'));
  const browserNacProfile = (await api('/api/nac/overview')).profiles.find(p=>p.name==='Browser Guest 77');
  assert.ok(browserNacProfile);
  await page.locator('#nacNasChoice').selectOption(browserNas.id);
  await page.locator('#nacBindingProfile').selectOption(browserNacProfile.id);
  await page.locator('#nacBindingEnabled').check();
  await page.locator('#nacSaveBinding').click();
  await page.waitForFunction(async ({nasId,profileId}) => {
    const res=await fetch('/api/nac/overview',{credentials:'same-origin'});
    if(!res.ok)return false;
    const data=await res.json();
    return data.nas?.some(n=>n.id===nasId && n.profileId===profileId && n.bindingEnabled===true);
  },{nasId:browserNas.id,profileId:browserNacProfile.id});
  await page.waitForFunction((nasId) => document.getElementById('nacNasChoice')?.value===nasId
    && document.getElementById('nacBindingEnabled')?.checked, browserNas.id);
  const nacApiPreview = await api('/api/nac/preview?nasId='+browserNas.id+'&mac=02:12:34:56:78:9a');
  assert.equal(nacApiPreview.result.portOutcome,'guest-vlan-if-switch-configured',JSON.stringify(nacApiPreview));
  await page.locator('#nacPreviewMac').fill('02:12:34:56:78:9a');
  await page.locator('#nacRunPreview').click();
  await page.waitForFunction(() => document.getElementById('nacPreviewResult')?.textContent.includes('guest-vlan-if-switch-configured'));
  assert.match(await page.locator('#nacPreviewResult').textContent(), /"vlan": 77/);
  await page.locator('#nacVendorChoice').selectOption('cisco-legacy');
  await page.locator('#nacRadiusIp').fill('192.0.2.20');
  await page.locator('#nacInterface').fill('Gi1/0/4');
  await page.locator('#nacShowConfig').click();
  await page.waitForFunction(() => document.getElementById('nacConfig')?.value.includes('REPLACE_SHARED_SECRET'));
  assert.match(await page.locator('#nacConfig').inputValue(), /dot1x guest-vlan 77/);
  await page.locator('#nacRuleMac').fill('02:12:34:56:78:9a');
  await page.locator('#nacRuleMode').selectOption('reject');
  await page.locator('#nacSaveRule').click();
  await page.locator('#nacRules').getByText('02:12:34:56:78:9a', {exact:false}).waitFor();
  await page.locator('#nacRunPreview').click();
  await page.waitForFunction(() => document.getElementById('nacPreviewResult')?.textContent.includes('"portOutcome": "blocked"'));
  await page.screenshot({path:path.join(outputDir,'nac-profile-draft.png'),fullPage:true});
  for (const width of [390,1440]) {
    await page.setViewportSize({width,height:980});
    const info=await page.locator('.nac-grid').evaluate(el=>({content:el.scrollWidth,view:el.clientWidth}));
    assert.ok(info.content <= info.view+1, 'NAC profile overflow at '+width);
  }
  await api('/api/nac/preview?nasId='+browserNas.id+'&mac=02:12:34:56:78:9a');
  check('NAC per-switch guest profile, MAC override, simulator, read-only CLI and responsive UI');
  await page.locator('button.module-nav-link[data-module-id="network-map"]').click();
  await page.locator('#nmManualNodes').waitFor({state:'visible'});
  await page.locator('[data-nm-tab="settings"]').click();
  await page.locator('#nmSettings').waitFor({state:'visible'});
  await page.locator('#nmUsername').fill('browser-readonly');
  await page.locator('#nmPassword').fill('Browser-Map-Password');
  await page.locator('#nmTargets').fill('192.0.2.10 | cisco | Browser Core\n192.0.2.12 | cisco | Disconnected fixture\n192.0.2.13 | cisco | Uncollected root');
  await page.locator('#nmRoot').fill('192.0.2.10');
  await page.locator('#nmSettings [type="submit"]').click();
  await page.locator('#nmScan').waitFor({state:'visible'});
  const mapSettings=await api('/api/network-map/settings?companyId=test-co');
  assert.equal(mapSettings.hasPassword,true);
  assert.equal(JSON.stringify(mapSettings).includes('Browser-Map-Password'),false);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  assert.equal(await page.locator('.nm-canvas').count(),1);
  check('Smart Network Map saves encrypted read-only settings without starting discovery');
  await page.screenshot({path:path.join(outputDir,'network-map-settings.png'),fullPage:true});

  const bundleBefore=await api('/api/network-map/state?companyId=test-co'),bundleWrites=[];
  const onBundleRequest=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')bundleWrites.push(req.url());};
  page.on('request',onBundleRequest);
  const downBundle=bundleBefore.topology.links.find(l=>l.sourcePort==='Eth1/2');
  assert.equal(downBundle.state,'down');
  const chooseBundle=async()=>{
    const link=page.locator(`[data-link="${downBundle.id}"]`);
    await link.focus();await link.press('Enter');
    await page.locator('.nm-link-state[data-state="down"]').waitFor();
  };
  await chooseBundle();
  assert.equal(await page.locator(`[data-link="${downBundle.id}"] .nm-link.down.nm-highlight`).count(),1);
  const sourceBundle=page.locator('.nm-link-endpoint[data-endpoint="source"]');
  const targetBundle=page.locator('.nm-link-endpoint[data-endpoint="target"]');
  assert.equal(await sourceBundle.locator('[data-bundle="Po50"]').count(),1);
  assert.equal(await targetBundle.locator('[data-bundle="Po2"]').count(),1);
  assert.equal(await sourceBundle.locator('.nm-bundle-member').count(),3);
  assert.equal(await targetBundle.locator('.nm-bundle-member').count(),2);
  assert.match(await sourceBundle.locator('[data-member-state="suspended"]').textContent(),/Eth1\/2.*تعلیق‌شده/);
  assert.match(await sourceBundle.locator('[data-member-state="standby"]').textContent(),/Eth1\/3.*آماده‌به‌کار/);
  assert.match(await page.locator('#nmDetail').textContent(),/نه تست زنده/);
  await page.screenshot({path:path.join(outputDir,'network-map-bundle-detail.png'),fullPage:true});
  await page.locator('#nmLinkDevice1').click();
  assert.match(await page.locator('.nm-detail-head').textContent(),/Synthetic IOS/);
  await chooseBundle();
  const bundleAfter=await api('/api/network-map/state?companyId=test-co');
  assert.deepEqual(bundleAfter,bundleBefore,'opening and highlighting bundle evidence must not change map/layout/time');
  page.off('request',onBundleRequest);assert.deepEqual(bundleWrites,[]);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  check('Saved LAG detail distinguishes suspended and standby members, independent endpoint bundles and highlight without discovery');

  const rosWrites=[];
  const onRosRequest=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')rosWrites.push(req.url());};
  page.on('request',onRosRequest);
  for(const [port,name,protocol] of [['ether2','bond-lacp','802.3ad'],['ether4','bond backup','active-backup']]){
    const savedLink=bundleBefore.topology.links.find(l=>l.targetPort===port);
    assert.equal(savedLink.state,'down');assert.equal(savedLink.targetBundle.kind,'routeros-bond');
    const element=page.locator(`[data-link="${savedLink.id}"]`);
    await element.focus();await element.press('Enter');
    const detail=page.locator(`.nm-link-endpoint[data-endpoint="target"] [data-bundle="${name}"]`);
    await detail.waitFor();assert.match(await detail.textContent(),new RegExp(protocol));
    assert.equal(await detail.locator('.nm-bundle-member').count(),2);
    assert.match(await detail.locator('[data-member-state="inactive"]').textContent(),/غیرفعال \(قطع یا پشتیبان\)/);
    assert.equal(await element.locator('.nm-link.down.nm-highlight').count(),1);
    assert.match(await page.locator('#nmDetail').textContent(),/نه تست زنده/);
  }
  await page.screenshot({path:path.join(outputDir,'network-map-routeros-bonding.png'),fullPage:true});
  assert.deepEqual(await api('/api/network-map/state?companyId=test-co'),bundleBefore);
  page.off('request',onRosRequest);assert.deepEqual(rosWrites,[]);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  check('Saved RouterOS LACP and active-backup details retain independent members and inactive evidence without a scan or write');

  const manualBefore=await api('/api/network-map/state?companyId=test-co'),manualRequests=[];
  const onManualRequest=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')manualRequests.push(new URL(req.url()).pathname);};
  page.on('request',onManualRequest);
  // The second node used to become both default endpoints, producing a self-link error.
  const secondMapNode=manualBefore.topology.nodes[1].id;
  await page.locator(`[data-id="${secondMapNode}"]`).focus();
  await page.locator(`[data-id="${secondMapNode}"]`).press('Enter');
  await page.locator('#nmManualLinks').click();
  assert.equal(await page.locator('#nmManualSource').inputValue(),secondMapNode);
  assert.notEqual(await page.locator('#nmManualTarget').inputValue(),secondMapNode);
  await page.locator('#nmManualSource').selectOption('198.51.100.20');
  await page.locator('#nmManualTarget').selectOption('198.51.100.21');
  await page.locator('#nmManualSourcePort').fill('Ethernet1/20');
  await page.locator('#nmManualTargetPort').fill('GigabitEthernet1/0/20');
  await page.locator('#nmManualLabel').fill('<img src=x onerror=alert(1)> Synthetic cable');
  // Re-selecting the same device preserves typing; changing it invalidates only its own port.
  await page.locator('#nmManualSource').selectOption('198.51.100.20');
  assert.equal(await page.locator('#nmManualSourcePort').inputValue(),'Ethernet1/20');
  await page.locator('#nmManualSource').selectOption('198.51.100.21');
  assert.equal(await page.locator('#nmManualSourcePort').inputValue(),'');
  assert.equal(await page.locator('#nmManualTargetPort').inputValue(),'GigabitEthernet1/0/20');
  await page.locator('#nmManualSourcePort').fill('Gi1/0/30');
  assert.equal(await page.locator('#nmManualTarget').evaluate(el=>el.validity.customError),true);
  await page.locator('#nmManualSave').click();
  assert.deepEqual(manualRequests,[],'Self-link validation must not submit or mutate the saved map');
  await page.locator('#nmManualTarget').selectOption('198.51.100.20');
  assert.equal(await page.locator('#nmManualTargetPort').inputValue(),'');
  assert.equal(await page.locator('#nmManualSourcePort').inputValue(),'Gi1/0/30');
  assert.equal(await page.locator('#nmManualTarget').evaluate(el=>el.validity.customError),false);
  assert.equal(await page.locator('#nmManualLabel').inputValue(),'<img src=x onerror=alert(1)> Synthetic cable');
  await page.locator('#nmManualSource').selectOption('198.51.100.20');
  await page.locator('#nmManualTarget').selectOption('198.51.100.21');
  await page.locator('#nmManualSourcePort').fill('Ethernet1/20');
  await page.locator('#nmManualTargetPort').fill('GigabitEthernet1/0/20');
  await page.locator('#nmManualSave').click();
  await page.locator('#nmManualDialog').waitFor({state:'hidden'});
  let manualState=await api('/api/network-map/state?companyId=test-co');
  const manualId=manualState.topology.manualLinks[0].id,manualRoute='/api/network-map/manual-links/'+manualId.slice(7)+'?companyId=test-co';
  const manualGraphic=page.locator(`[data-link="${manualId}"]`);
  await manualGraphic.focus();await manualGraphic.press('Enter');
  await page.locator('.nm-link-state[data-state="unknown"]').waitFor();
  assert.match(await page.locator('#nmDetail').textContent(),/دستی.*تأیید نشده/);
  assert.match(await page.locator('#nmDetail').textContent(),/<img src=x/);
  assert.equal(await page.locator('#nmDetail img').count(),0);
  assert.equal(manualState.topology.manualLinks[0].observedAt,null);
  assert.equal(manualState.topology.updatedAt,manualBefore.topology.updatedAt);
  await page.screenshot({path:path.join(outputDir,'network-map-manual-link.png'),fullPage:true});
  await page.locator('#nmManualEditSelected').click();
  assert.equal(await page.locator('#nmManualSource').inputValue(),'198.51.100.20');
  assert.equal(await page.locator('#nmManualTarget').inputValue(),'198.51.100.21');
  assert.equal(await page.locator('#nmManualSourcePort').inputValue(),'Eth1/20');
  assert.equal(await page.locator('#nmManualTargetPort').inputValue(),'Gi1/0/20');
  const manualValues={source:'198.51.100.20',target:'198.51.100.21',sourcePort:'Eth1/20',targetPort:'Gi1/0/20'};
  await api(manualRoute,'PUT',{...manualValues,revision:1,label:'Concurrent saved label'});
  await page.locator('#nmManualLabel').fill('Stale edit must not win');
  const manualStaleResponse=page.waitForResponse(r=>r.url().includes('/manual-links/')&&r.request().method()==='PUT');
  await page.locator('#nmManualSave').click();assert.equal((await manualStaleResponse).status(),409);
  await page.locator('#nmManualError').getByText(/Reload/).waitFor();
  assert.equal((await api('/api/network-map/state?companyId=test-co')).topology.manualLinks[0].label,'Concurrent saved label');
  await page.locator('#nmManualReload').click();
  await page.waitForFunction(()=>document.querySelector('#nmManualLabel')?.value==='Concurrent saved label');
  await page.locator('#nmManualLabel').fill('Verified UI cable record');
  await page.locator('#nmManualSave').click();await page.locator('#nmManualDialog').waitFor({state:'hidden'});
  await page.reload();await page.locator('button.module-nav-link[data-module-id="network-map"]').click();
  await page.locator('#nmCompany').selectOption('test-co');
  await page.locator(`[data-link="${manualId}"]`).waitFor();
  await page.locator('#nmManualLinks').click();
  assert.match(await page.locator(`[data-manual-id="${manualId}"]`).textContent(),/Verified UI cable record/);
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:980});
    const size=await page.locator('#nmManualDialog').evaluate(el=>({content:el.scrollWidth,view:el.clientWidth}));
    assert.ok(size.content<=size.view+1,'Manual editor must fit at '+width);
  }
  await page.screenshot({path:path.join(outputDir,'network-map-manual-editor.png'),fullPage:true});
  const manualDeletedResponse=page.waitForResponse(r=>r.url().includes('/manual-links/')&&r.request().method()==='DELETE');
  await page.locator(`[data-manual-delete="${manualId}"]`).click();assert.equal((await manualDeletedResponse).status(),200);
  await page.locator(`[data-manual-id="${manualId}"]`).waitFor({state:'detached'});
  await page.locator('#nmManualClose').click();
  manualState=await api('/api/network-map/state?companyId=test-co');
  assert.deepEqual(manualState.topology.manualLinks,[]);assert.equal(manualState.topology.manualRevision,4);
  assert.deepEqual(manualState.topology.nodes,manualBefore.topology.nodes);
  assert.deepEqual(manualState.topology.links,manualBefore.topology.links);
  assert.deepEqual(manualState.layout,manualBefore.layout);
  assert.deepEqual(await api('/api/network-map/settings?companyId=test-co'),mapSettings);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  page.off('request',onManualRequest);
  assert.ok(manualRequests.length>=4);assert.ok(manualRequests.every(p=>p.startsWith('/api/network-map/manual-links')),'manual edit must not scan, probe or save connection settings');
  check('Manual link UI creates unverified cable, escapes labels, rejects stale edits, reloads and deletes without device contact');

  // A contradictory manual endpoint is a review item, not a live fault or automatic repair.
  const reconcileBefore=await api('/api/network-map/state?companyId=test-co');
  const observedCable=reconcileBefore.topology.links.find(l=>l.sourcePort&&l.targetPort);
  assert.ok(observedCable);
  const reconcileWrites=[],onReconcileWrite=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')reconcileWrites.push(new URL(req.url()).pathname);};
  page.on('request',onReconcileWrite);
  await page.locator('#nmManualLinks').click();
  await page.locator('#nmManualSource').selectOption(observedCable.source);
  await page.locator('#nmManualTarget').selectOption(observedCable.target);
  await page.locator('#nmManualSourcePort').fill(observedCable.sourcePort);
  await page.locator('#nmManualTargetPort').fill('documented-other-port');
  await page.locator('#nmManualLabel').fill('Review synthetic endpoint mismatch');
  await page.locator('#nmManualSave').click();await page.locator('#nmManualDialog').waitFor({state:'hidden'});
  const reconcileSaved=await api('/api/network-map/state?companyId=test-co'),reviewId=reconcileSaved.topology.manualLinks[0].id;
  assert.ok(reconcileSaved.topology.manualLinkChecks[0].conflictingLinkIds.includes(observedCable.id));
  assert.equal(reconcileSaved.topology.links.find(l=>l.id===reviewId).state,'unknown');
  const writesBeforeReview=reconcileWrites.length;
  for(const language of ['fa','en']){
    if(await page.locator('#languageSelect').inputValue()!==language){
      await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption(language)]);
      await page.locator('button.module-nav-link[data-module-id="network-map"]').click();
      await page.locator('#nmCompany').selectOption('test-co');
    }
    await page.locator('#nmReviewConflicts').click();
    const review=page.locator(`[data-reconcile-id="${reviewId}"]`);
    assert.match(await review.textContent(),language==='fa'?/مقصد ثبت‌شدهٔ متفاوت/:/Different recorded peer/);
    assert.match(await review.textContent(),new RegExp(observedCable.protocol));
    assert.ok((await review.textContent()).includes(observedCable.sourcePort));
    assert.ok((await review.textContent()).includes(observedCable.targetPort));
    assert.match(await review.textContent(),language==='fa'?/خرابی زنده را ثابت نمی‌کند/:/does not establish a live fault/);
    for(const width of [390,1440]){
      await page.setViewportSize({width,height:980});
      const size=await page.locator('#nmManualDialog').evaluate(el=>({content:el.scrollWidth,view:el.clientWidth}));
      assert.ok(size.content<=size.view+1,'Reconciliation list must fit at '+width);
    }
    await page.screenshot({path:path.join(outputDir,`network-map-cable-reconciliation-${language}.png`),fullPage:true});
    await page.locator(`[data-manual-review="${reviewId}"]`).click();
    await page.locator('#nmManualDialog').waitFor({state:'hidden'});
    assert.equal(await page.locator(`[data-link="${reviewId}"] .nm-highlight`).count(),1);
    assert.equal(await page.locator(`[data-link="${observedCable.id}"] .nm-highlight`).count(),1);
    await page.locator(`#nmDetail [data-reconcile-id="${reviewId}"]`).waitFor();
  }
  assert.equal(reconcileWrites.length,writesBeforeReview,'Review/highlight/language change must not mutate or collect');
  assert.deepEqual(await api('/api/network-map/state?companyId=test-co'),reconcileSaved);
  await Promise.all([page.waitForEvent('load'),page.locator('#languageSelect').selectOption('fa')]);
  await page.locator('button.module-nav-link[data-module-id="network-map"]').click();await page.locator('#nmCompany').selectOption('test-co');
  await page.locator('#nmReviewConflicts').click();
  await page.locator(`[data-manual-delete="${reviewId}"]`).click();
  await page.locator(`[data-manual-id="${reviewId}"]`).waitFor({state:'detached'});
  await page.locator('#nmManualClose').click();
  await page.locator('#nmReviewConflicts').waitFor({state:'detached'});
  const reconcileAfter=await api('/api/network-map/state?companyId=test-co');
  assert.deepEqual(reconcileAfter.topology.links,reconcileBefore.topology.links);
  assert.deepEqual(reconcileAfter.topology.nodes,reconcileBefore.topology.nodes);
  assert.deepEqual(reconcileAfter.layout,reconcileBefore.layout);
  assert.deepEqual(reconcileAfter.topology.manualLinkChecks,[]);
  assert.deepEqual(await api('/api/network-map/settings?companyId=test-co'),mapSettings);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  page.off('request',onReconcileWrite);
  assert.ok(reconcileWrites.every(p=>p.startsWith('/api/network-map/manual-links')));
  check('Saved/manual cable endpoint mismatches show bilingual evidence, highlight both records, preserve data and clear after explicit deletion without discovery');

  const nodesBefore=await api('/api/network-map/state?companyId=test-co'),nodeWrites=[];
  const onNodeWrite=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')nodeWrites.push(new URL(req.url()).pathname);};
  page.on('request',onNodeWrite);
  await page.locator('[data-nm-tab="demo"]').click();
  await page.locator('[data-demo-node="unmanaged"]').focus();await page.locator('[data-demo-node="unmanaged"]').press('Enter');
  assert.match(await page.locator('#nmDemoDetail').textContent(),/Port 2.*eth0/);
  assert.deepEqual(await api('/api/network-map/state?companyId=test-co'),nodesBefore);
  assert.deepEqual(nodeWrites,[],'example must not change company data or collect');
  await page.locator('#nmDemoManual').click();
  for(const [name,kind,ports] of [['Synthetic unmanaged','unmanaged-switch','Port 1\nPort 2'],['Synthetic PC','pc','eth0']]){
    await page.locator('#nmNodeName').fill(name);await page.locator('#nmNodeKind').selectOption(kind);
    await page.locator('#nmNodePorts').fill(ports);await page.locator('#nmNodeLocation').fill('Synthetic rack');
    await page.locator('#nmNodeForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');
  }
  await page.locator('#nmNodeClose').click();
  let nodeState=await api('/api/network-map/state?companyId=test-co');
  const switchId=nodeState.topology.manualNodes.find(n=>n.name==='Synthetic unmanaged').id;
  const pcId=nodeState.topology.manualNodes.find(n=>n.name==='Synthetic PC').id;
  const chooseManualSwitch=async()=>{const el=page.locator(`[data-id="${switchId}"]`);await el.focus();await el.press('Enter');};
  // A free documented port opens a cable draft with the selected device and port intact.
  await page.locator(`[data-id="${pcId}"]`).focus();await page.locator(`[data-id="${pcId}"]`).press('Enter');
  const writesBeforeDraft=nodeWrites.length;
  await page.locator('[data-recorded-port="eth0"]').click();
  assert.equal(await page.locator('#nmManualSource').inputValue(),pcId);
  assert.notEqual(await page.locator('#nmManualTarget').inputValue(),pcId);
  assert.equal(await page.locator('#nmManualSourcePort').inputValue(),'eth0');
  assert.deepEqual(await page.locator('#nmSourcePorts option').evaluateAll(options=>options.map(o=>o.value)),['eth0']);
  await page.locator('#nmManualTarget').selectOption(switchId);
  assert.deepEqual(await page.locator('#nmTargetPorts option').evaluateAll(options=>options.map(o=>o.value)),['Port 1','Port 2']);
  await page.locator('#nmManualTargetPort').fill('Port 1');
  await page.screenshot({path:path.join(outputDir,'network-map-cable-endpoints.png'),fullPage:true});
  await page.locator('#nmManualClose').click();
  assert.equal(nodeWrites.length,writesBeforeDraft,'Opening or cancelling a port draft must not write or collect');
  assert.deepEqual(await api('/api/network-map/state?companyId=test-co'),nodeState);
  await chooseManualSwitch();
  assert.match(await page.locator('#nmDetail').textContent(),/کابلی برای این تجهیز ثبت نشده/);
  await page.locator('#nmManualNodeAddLink').click();
  assert.equal(await page.locator('#nmManualSource').inputValue(),switchId);
  await page.locator('#nmManualTarget').selectOption(pcId);
  await page.locator('#nmManualSourcePort').fill('Port 2');await page.locator('#nmManualTargetPort').fill('eth0');
  await page.locator('#nmManualSave').click();await page.locator('#nmManualDialog').waitFor({state:'hidden'});
  await chooseManualSwitch();
  assert.equal(await page.locator('[data-manual-cable]').count(),1);
  assert.match(await page.locator('[data-manual-cable]').textContent(),/Port 2.*eth0.*Synthetic PC/);
  await page.locator('[data-manual-cable]').click();
  assert.equal(await page.locator('.nm-link.unknown.nm-highlight').count(),1);
  await page.locator('#nmLinkDevice0').click();await page.locator('#nmEditManualNode').click();
  nodeState=await api('/api/network-map/state?companyId=test-co');
  await api('/api/network-map/manual-nodes/'+switchId.slice(12)+'?companyId=test-co','PUT',{
    revision:nodeState.topology.manualRevision,name:'Concurrent device name',deviceKind:'unmanaged-switch',address:'',model:'',notes:'',location:'Synthetic rack',portNames:['Port 1','Port 2']});
  await page.locator('#nmNodeName').fill('Stale device name');
  const staleNodeResponse=page.waitForResponse(r=>r.url().includes('/manual-nodes/')&&r.request().method()==='PUT');
  await page.locator('#nmNodeForm [type=submit]').click();assert.equal((await staleNodeResponse).status(),409);
  await page.locator('#nmNodeError').getByText(/Reload/).waitFor();
  assert.equal(await page.locator('#nmNodeName').inputValue(),'Stale device name');
  await page.locator('#nmNodeReload').click();
  await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='Concurrent device name');
  await page.locator('#nmNodeName').fill('Verified unmanaged');await page.locator('#nmNodeForm [type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('#nmNodeName')?.value==='');await page.locator('#nmNodeClose').click();
  await page.reload();await page.locator('button.module-nav-link[data-module-id="network-map"]').click();
  await page.locator('#nmCompany').selectOption('test-co');await page.locator(`[data-id="${switchId}"]`).waitFor();
  await chooseManualSwitch();
  assert.match(await page.locator('#nmDetail').textContent(),/Verified unmanaged/);
  assert.match(await page.locator('#nmDetail').textContent(),/Synthetic rack/);
  assert.equal(await page.locator('[data-recorded-port]').count(),2);
  assert.equal(await page.locator('[data-manual-cable]').count(),1);
  await page.screenshot({path:path.join(outputDir,'network-map-manual-device-ports.png'),fullPage:true});
  await page.locator('#nmEditManualNode').click();
  for(const id of [switchId,pcId]){
    const removed=page.waitForResponse(r=>r.url().includes('/manual-nodes/')&&r.request().method()==='DELETE');
    await page.locator(`[data-node-delete="${id}"]`).click();assert.equal((await removed).status(),200);
    await page.locator(`[data-node-delete="${id}"]`).waitFor({state:'detached'});
  }
  await page.locator('#nmNodeClose').click();
  nodeState=await api('/api/network-map/state?companyId=test-co');
  assert.deepEqual(nodeState.topology.manualNodes,[]);assert.deepEqual(nodeState.topology.manualLinks,[]);
  assert.deepEqual(nodeState.topology.nodes,nodesBefore.topology.nodes);assert.deepEqual(nodeState.topology.links,nodesBefore.topology.links);
  assert.deepEqual(nodeState.layout,nodesBefore.layout);assert.equal(nodeState.topology.updatedAt,nodesBefore.topology.updatedAt);
  assert.deepEqual(await api('/api/network-map/settings?companyId=test-co'),mapSettings);
  page.off('request',onNodeWrite);assert.ok(nodeWrites.length>=6);
  assert.ok(nodeWrites.every(p=>/^\/api\/network-map\/manual-(nodes|links)/.test(p)),'manual device flow must not scan, probe or change settings');
  check('Manual device cables show both ports and peer, highlight on selection, recover stale edits and persist without discovery; example is isolated');
  check('Cable drafts choose distinct endpoints, clear only changed-device ports, preserve saved edits and cancel without writes; documented-port suggestions persist');

  const replaceSavedSerial=(id,serial)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{server.off('message',receive);reject(new Error('Serial fixture update timed out'));},10000);
    function receive(message){if(message?.type!=='fixture-map-serial')return;clearTimeout(timer);server.off('message',receive);message.ok?resolve():reject(new Error(message.error));}
    server.on('message',receive);server.send({type:'fixture-map-serial',id,serial});
  });
  await assertManualAssociationBrowser({page,api,outputDir,replaceSavedSerial});
  check('Changed/missing serials suspend cable comparison; stale review is rejected, explicit review restores it, with no collection');
  check('Explicit device association previews in both languages, survives reload, compares saved cables and unlinks without merging records or discovery');

  const traceMutations=[];
  const traceRequest=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')traceMutations.push(req.url());};
  page.on('request',traceRequest);
  await page.locator('#nmTraceKind').selectOption('ip');
  await page.locator('#nmMac').fill('192.0.2.60');
  await page.locator('#nmTraceForm [type=submit]').click();
  await page.locator('.nm-ip-record').first().waitFor();
  assert.equal(await page.locator('.nm-ip-record').count(),2);
  assert.equal(await page.locator('[data-ip-mac]').count(),2);
  const ipText=await page.locator('.nm-ip-result').textContent();
  assert.match(ipText,/Test LAN/);assert.match(ipText,/Overlapping fixture/);assert.match(ipText,/نامطمئن/);assert.match(ipText,/ویرایش رکورد/);assert.match(ipText,/مشاهده IP\/MAC: دریافت نشده/);
  await page.locator('[data-ip-mac="02:00:00:00:00:60"]').click();
  await page.locator('.nm-trace-result').waitFor();
  assert.match(await page.locator('.nm-trace-result').textContent(),/mac-address-table/);
  assert.match(await page.locator('.nm-trace-result').textContent(),/قدیمی/);
  assert.match(await page.locator('#nmPortDetail').textContent(),/Gi1/);
  assert.equal(await page.locator('.nm-path-status').getAttribute('data-path-status'),'at-root');
  await page.locator('#nmMac').fill('192.0.2.99');
  await page.locator('#nmTraceForm [type=submit]').click();
  await page.locator('.nm-ip-result').getByText(/رکورد IP یافت نشد/).waitFor();
  assert.equal(await page.locator('[data-ip-mac]').count(),0);
  await page.locator('#nmTraceKind').selectOption('mac');
  await page.locator('#nmMac').fill('02:00:00:00:00:61');
  await page.locator('#nmTraceForm [type=submit]').click();
  await page.locator('.nm-trace-result').waitFor();
  assert.match(await page.locator('#nmPortDetail').textContent(),/Gi2/);
  assert.equal(await page.locator('.nm-ip-result').count(),0);
  await page.locator('#nmClearTrace').click();
  assert.equal(await page.locator('#nmTraceResult').textContent(),'');
  page.off('request',traceRequest);assert.deepEqual(traceMutations,[]);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  check('IP trace shows every candidate and provenance; MAC trace preserved; no collection writes');

  const pathWrites=[];
  const pathRequest=req=>{if(req.url().includes('/api/network-map/')&&req.method()!=='GET')pathWrites.push(req.url());};
  const tracePath=async(mac,status)=>{
    await page.locator('#nmMac').fill(mac);
    const reply=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/network-map/trace'&&u.searchParams.get('mac')===mac;});
    await page.locator('#nmTraceForm [type=submit]').click();
    assert.equal((await reply).status(),200);
    await page.locator(`.nm-path-status[data-path-status="${status}"]`).waitFor();
  };
  const setTraceRoot=async(root)=>{
    page.off('request',pathRequest);
    await page.locator('[data-nm-tab="settings"]').click();
    await page.locator('#nmRoot').fill(root);
    await page.locator('#nmSettings [type=submit]').click();
    await page.locator('#nmScan').waitFor({state:'visible'});
    assert.equal(await page.locator('#nmTraceResult').textContent(),'','changing root invalidates paths calculated for the previous root');
    page.on('request',pathRequest);
  };
  page.on('request',pathRequest);
  await tracePath('02:00:00:00:00:60','at-root');
  assert.match(await page.locator('.nm-path-status').textContent(),/مشاهده روی سوئیچ ریشه/);
  await tracePath('02:00:00:00:00:62','no-path');
  assert.match(await page.locator('.nm-path-status').textContent(),/قطعی زنده تأیید نشده/);
  assert.match(await page.locator('.nm-trace-result').textContent(),/mac-address-table/);
  assert.match(await page.locator('.nm-trace-result').textContent(),/قدیمی/);
  assert.match(await page.locator('#nmPortDetail').textContent(),/Gi9/);
  await page.screenshot({path:path.join(outputDir,'network-map-missing-path.png'),fullPage:true});
  await setTraceRoot('');
  await tracePath('02:00:00:00:00:62','root-unset');
  await setTraceRoot('192.0.2.13');
  await tracePath('02:00:00:00:00:62','root-unavailable');
  await setTraceRoot('192.0.2.12');
  await tracePath('02:00:00:00:00:62','at-root');
  await setTraceRoot('192.0.2.10');
  await page.locator('#nmClearTrace').click();
  page.off('request',pathRequest);
  assert.deepEqual(pathWrites,[]);
  assert.equal((await api('/api/network-map/snapshots?companyId=test-co')).items.length,0);
  check('MAC path distinguishes missing root, absent root, disconnected observation and root-local observation without discovery');

  await assertScopedMapBrowser({browser,api,baseURL,outputDir});
  check('Bilingual saved-port details highlight exact cables, keep bond MACs separate and open authorized paths without writes');
  check('Company-scoped map reads and bilingual Space-only IP lookup enforce grants, preserve inventory and never reveal Company topology or probe devices');

  // Restore the inventory fixture before unrelated module and viewer checks.
  await api('/api/hosts/test-space/192.0.2.60','DELETE');
  await api(`/api/hosts/${traceSpace.id}/192.0.2.60`,'DELETE');
  await api(`/api/spaces/${traceSpace.id}`,'DELETE');
  assert.deepEqual((await api('/api/inventory')).items.map(h=>h.id).sort(),inventoryBeforeTrace);

  await page.locator('button.module-nav-link[data-module-id="reports"]').click();
  await page.locator('#reportsMetrics').waitFor({ state: 'visible' });
  assert.match(page.url(), /#\/module\/reports$/);
  assert.equal(await page.locator('#reportsMetrics .report-metric').count(), 8);
  const reportSummary = await api('/api/reports/summary');
  assert.equal(reportSummary.summary.branches, 0);
  assert.equal(reportSummary.summary.radiusNas, 1);
  assert.equal(reportSummary.summary.radiusPolicies, 0);
  assert.equal((await page.locator('#reportsAuditBody').textContent()).includes('do-not-return'), false);
  check('Reports module summarizes optional modules and shows redacted audit activity');
  await page.locator('#companySelect').waitFor({state:'visible'});
  await page.screenshot({ path: path.join(outputDir, 'reports.png'), fullPage: true });

  await page.locator('#settingsButton').click();
  await page.locator('#settingsDialog').waitFor();
  assert.equal(await page.locator('#settingsDialog [data-settings-tab=personnel], #settingsDialog [data-settings-tab=device-types]').count(), 0);
  assert.equal(await page.locator('#settingsDialog form').count(), 1);
  await page.locator('#settingsManageDevices').waitFor({ state: 'visible' });
  await page.locator('#settingsManageDeviceTypes').waitFor({ state: 'visible' });
  await page.locator('#settingsManageDevices').click();
  await page.locator('#newInventoryDevice').waitFor({ state: 'visible' });
  await page.locator('#settingsButton').click();
  await page.locator('#settingsDialog').waitFor();
  await page.locator('#settingsManageDeviceTypes').click();
  await page.locator('#deviceTypesList').waitFor({ state: 'visible' });
  await page.locator('#settingsButton').click();
  await page.locator('#settingsDialog').waitFor();
  await page.locator('#settingsDialog [data-close]').first().click();
  assert.equal(await page.locator('#personnelButton').count(), 0);
  check('Settings opens; device shortcuts navigate to Inventory and Device Types; Personnel remains standalone');

  const donations = [
    { id: 'donationUsdt', address: 'TTtgCYCdWR8PxdacyWgaRPX6cj4raD2BxH', uri: 'tron:TTtgCYCdWR8PxdacyWgaRPX6cj4raD2BxH?req-asset=TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
    { id: 'donationBtc', address: 'bc1qy5ktdduz7p23nds67u4tmpa3se4cetxsnurzr0', uri: 'bitcoin:bc1qy5ktdduz7p23nds67u4tmpa3se4cetxsnurzr0' },
  ];
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#userMenuButton').click();
  await page.locator('#aboutButton').click();
  await page.locator('#donationTitle').getByText('حمایت از توسعه EMS_IPAM', { exact: true }).waitFor();
  for (const item of donations) {
    assert.equal(await page.locator(`#${item.id}`).inputValue(), item.address);
    assert.equal(await page.locator(`#${item.id}`).getAttribute('dir'), 'ltr');
    assert.equal(await page.locator(`#${item.id}`).evaluate(input => input.readOnly), true);
    const card = page.locator('.donation-card').filter({ has: page.locator(`#${item.id}`) });
    assert.equal(await card.locator('a').getAttribute('href'), item.uri);
    await card.locator('img').evaluate(async img => { await img.decode(); });
    await card.locator('[data-copy-donation]').click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), item.address);
    await page.locator('#donationCopyStatus').getByText('آدرس کپی شد.', { exact: true }).waitFor();
  }
  await page.locator('.donation-section').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outputDir, 'about-support.png') });
  for (const width of [390, 600, 1440]) {
    await page.setViewportSize({ width, height: 980 });
    const dimensions = await page.locator('#aboutDialog .modal-body').evaluate(el => ({ content: el.scrollWidth, view: el.clientWidth }));
    assert.ok(dimensions.content <= dimensions.view + 1, `Donation content overflows at ${width}`);
  }
  await page.locator('#aboutDialog [data-close]').click();
  await Promise.all([
    page.waitForEvent('load'),
    page.locator('#languageSelect').selectOption('en'),
  ]);
  await page.locator('#userMenuButton').click();
  await page.locator('#aboutButton').click();
  await page.locator('#donationTitle').getByText('Support EMS_IPAM', { exact: true }).waitFor();
  await page.locator('.donation-section').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outputDir, 'about-support-en.png') });
  // Exercise the LAN HTTP path with Clipboard API absent; no wallet is opened.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await page.locator('[data-copy-donation="donationUsdt"]').click();
  await page.locator('#donationCopyStatus').getByText('Address copied.', { exact: true }).waitFor();
  assert.equal(await page.locator('#donationUsdt').evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), donations[0].address);
  // A denied legacy copy must offer manual selection instead of claiming success.
  await page.evaluate(() => { document.execCommand = () => false; });
  await page.locator('[data-copy-donation="donationBtc"]').click();
  await page.locator('#donationCopyStatus').getByText('Address selected. Copy it manually using your device’s copy command.', { exact: true }).waitFor();
  assert.equal(await page.locator('#donationBtc').evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), donations[1].address);
  await page.locator('#aboutDialog [data-close]').click();
  check('Donation addresses, wallet links, bundled QRs, copy/fallback, English/Persian labels and responsive About dialog');

  await page.goto(baseURL + '/#/company/test-co');
  await page.locator('#addCurrentSpace').click();
  await page.locator('#spaceName').fill('Second VRF');
  await page.locator('#spaceCidr').fill('192.0.2.0/24');
  const duplicateResponse = page.waitForResponse(r => new URL(r.url()).pathname === '/api/spaces' && r.request().method() === 'POST');
  await page.locator('#spaceForm [type=submit]').click();
  assert.equal((await duplicateResponse).status(), 409);
  await page.locator('#spaceFormError').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#spaceFormError').textContent(), 'Each CIDR can be registered only once per branch. Reusing it in separate VRFs within a branch is not yet supported.');
  assert.equal(await page.locator('#spaceName').inputValue(), 'Second VRF');
  assert.equal(await page.locator('#spaceCidr').inputValue(), '192.0.2.0/24');
  await page.locator('#spaceDialog [data-close]').first().click();
  await page.locator('#addCurrentSpace').click();
  assert.equal(await page.locator('#spaceFormError').textContent(), '');
  await page.locator('#spaceDialog [data-close]').first().click();
  check('same-branch duplicate CIDR explains the VRF limit and preserves the form');

  const domainSelect = page.locator('#spaceRoutingDomain');
  await page.locator('#addCurrentSpace').click();
  assert.equal(await domainSelect.locator('option:checked').textContent(), 'Default');
  const [voiceDomain] = await domainSelect.selectOption({ label: 'Fixture voice / Default' });
  await page.locator('#spaceName').fill('Voice fixture');
  await page.locator('#spaceCidr').fill('198.18.50.0/24');
  const [createdSpace] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/spaces' && r.request().method() === 'POST'),
    page.locator('#spaceForm [type=submit]').click(),
  ]);
  assert.equal(createdSpace.status(), 201);
  const voiceSpaceId = (await createdSpace.json()).id;
  assert.equal((await api('/api/spaces/' + voiceSpaceId + '/data')).space.routingDomainId, voiceDomain);
  await page.locator('#editCurrentSpace').click();
  assert.equal(await domainSelect.inputValue(), voiceDomain);
  await page.locator('#spaceDescription').fill('Ordinary metadata edit');
  const [editedSpace] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/spaces/' + voiceSpaceId && r.request().method() === 'PUT'),
    page.locator('#spaceForm [type=submit]').click(),
  ]);
  assert.equal(editedSpace.status(), 200);
  assert.ok(!Object.hasOwn(editedSpace.request().postDataJSON(), 'routingDomainId'));
  assert.equal((await api('/api/spaces/' + voiceSpaceId + '/data')).space.routingDomainId, voiceDomain);
  await page.locator('#spaceDialog').waitFor({ state: 'hidden' });
  check('Space editor creates in a selected branch domain and preserves it on ordinary edits');

  // Add these synthetic branches after Radio/report checks to keep their fixtures isolated.
  const searchSites = [];
  // The stored name contains English and Persian dictionary entries. Search must display stored identity verbatim.
  const sharedSpaceName = 'Shared LAN / شعبه Default';
  const sharedSpaceLabel = `Space: ${sharedSpaceName} (198.51.100.0/24)`;
  for (const label of ['North', 'South']) {
    const company = await api('/api/companies', 'POST', { name: 'Synthetic ' + label, kind: 'branch' }, 201);
    const space = await api('/api/spaces', 'POST', { companyId: company.id, name: sharedSpaceName, cidr: '198.51.100.0/24' }, 201);
    await api('/api/hosts', 'PUT', { spaceId: space.id, ip: '198.51.100.50', name: label + ' search fixture' });
    searchSites.push({ label, companyId: company.id, spaceId: space.id });
  }
  await page.reload();
  await page.locator('#deviceTypesButton').waitFor({ state: 'visible' });
  for (const site of searchSites) {
    await page.locator('#searchInput').fill('');
    await page.locator('#searchInput').fill('198.51.100.50');
    const candidates = page.locator('#searchResults .search-item');
    await candidates.filter({ hasText: 'Branch: Synthetic South' }).waitFor();
    assert.equal(await candidates.count(), 2);
    const candidate = candidates.filter({ hasText: 'Branch: Synthetic ' + site.label });
    const content = await candidate.textContent();
    assert.ok(content.includes(sharedSpaceLabel));
    assert.ok(content.includes('Routing domain: Default'));
    assert.ok(content.includes('Source: ipam-inventory'));
    assert.ok(content.includes('Record updated: '));
    assert.equal(content.includes('Record updated: —'), false);
    assert.ok(content.includes('Live observation: unavailable'));
    const loaded = page.waitForResponse(response => response.url().includes('/api/spaces/' + site.spaceId + '/data') && response.status() === 200);
    await candidate.click();
    await loaded;
    await page.locator('#hostDialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#hostIp').inputValue(), '198.51.100.50');
    assert.equal(await page.locator('#hostName').inputValue(), site.label + ' search fixture');
    await page.locator('#hostDialog [data-close]').first().click();
  }
  check('duplicate-IP search shows Branch/Space and honest source/time; each selection loads its own Space');

  for (const site of searchSites) {
    await page.goto(baseURL + '/#/company/' + site.companyId);
    await page.locator('.edit-space[data-space="' + site.spaceId + '"]').click();
    assert.equal(await page.locator('#spaceOwnerName').inputValue(), 'Synthetic ' + site.label);
    assert.deepEqual(await domainSelect.locator('option').allTextContents(), ['Default']);
    assert.ok(await page.locator('#spaceOwnerName').evaluate(input => input.readOnly));
    await page.locator('#spaceDialog [data-close]').first().click();
  }
  check('Space editor shows the owning branch for both identically named ranges');

  for (const site of searchSites) {
    site.prefixId = (await api('/api/prefixes', 'POST', {
      spaceId: site.spaceId, cidr: '198.51.100.0/25', name: 'Shared search prefix',
    })).id;
  }
  for (const language of ['en', 'fa']) {
    if (language === 'fa') {
      await Promise.all([page.waitForEvent('load'), page.locator('#languageSelect').selectOption(language)]);
      await page.locator('#deviceTypesButton').waitFor({ state: 'visible' });
    }
    const branchLabel = language === 'en' ? 'Branch' : 'شعبه';
    const sourceLabel = language === 'en' ? 'Source' : 'منبع';
    const updatedLabel = language === 'en' ? 'Record updated' : 'ویرایش رکورد';
    const observation = language === 'en' ? 'Live observation: unavailable' : 'مشاهده زنده: ناموجود';
    for (const site of searchSites) {
      await page.locator('#searchInput').fill('');
      await page.locator('#searchInput').fill('Shared search prefix');
      const candidates = page.locator('#searchResults .search-item');
      await candidates.filter({ hasText: branchLabel + ': Synthetic South' }).waitFor();
      assert.equal(await candidates.count(), 2);
      const candidate = candidates.filter({ hasText: branchLabel + ': Synthetic ' + site.label });
      const content = await candidate.textContent();
      assert.ok(content.includes(sharedSpaceLabel));
      assert.ok(content.includes((language === 'en' ? 'Routing domain' : 'دامنهٔ مسیریابی') + ': Default'));
      assert.ok(content.includes(sourceLabel + ': ipam-inventory'));
      assert.ok(content.includes(updatedLabel + ': '));
      assert.equal(content.includes(updatedLabel + ': —'), false);
      assert.ok(content.includes(observation));
      const loaded = page.waitForResponse(response => response.url().includes('/api/spaces/' + site.spaceId + '/data') && response.status() === 200);
      await candidate.click();
      await loaded;
      await page.locator('#prefixDialog').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#prefixId').inputValue(), site.prefixId);
      assert.equal(await page.locator('#prefixCidr').inputValue(), '198.51.100.0/25');
      assert.equal(await page.locator('#prefixName').inputValue(), 'Shared search prefix');
      await page.locator('#prefixDialog [data-close]').first().click();
    }
  }
  check('duplicate-prefix search preserves branch identity, evidence labels and selection in English and Persian');

  // Still in Persian. An inventory absence must never imply network availability.
  for (const mixed of [false, true]) {
    if (mixed) await api('/api/hosts', 'PUT', {
      spaceId: searchSites[0].spaceId, ip: '198.51.100.51', name: 'North registered only',
    });
    for (const site of searchSites) {
      const registered = mixed && site.label === 'North';
      await page.locator('#searchInput').fill('');
      await page.locator('#searchInput').fill('198.51.100.51');
      const candidates = page.locator('#searchResults .search-item');
      await candidates.filter({ hasText: 'شعبه: Synthetic South' }).waitFor();
      assert.equal(await candidates.count(), 2);
      const candidate = candidates.filter({ hasText: 'شعبه: Synthetic ' + site.label });
      const content = await candidate.textContent();
      assert.ok(content.includes(sharedSpaceLabel));
      assert.ok(content.includes('دامنهٔ مسیریابی: Default'));
      assert.ok(content.includes('منبع: ipam-inventory'));
      assert.ok(content.includes('مشاهده زنده: ناموجود'));
      assert.equal(content.includes('در موجودی ثبت نشده؛ آزادبودن تأیید نشده'), !registered);
      assert.equal(content.includes('ویرایش رکورد: —'), !registered);
      const loaded = page.waitForResponse(response => response.url().includes('/api/spaces/' + site.spaceId + '/data') && response.status() === 200);
      await candidate.click();
      await loaded;
      await page.locator('#hostDialog').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#hostIp').inputValue(), '198.51.100.51');
      assert.equal(await page.locator('#hostName').inputValue(), registered ? 'North registered only' : '');
      await page.locator('#hostDialog [data-close]').first().click();
    }
  }
  // Opening an unregistered candidate must not create a host.
  const searchInventory = (await api('/api/inventory')).items.filter(h => h.ip === '198.51.100.51');
  assert.equal(searchInventory.length, 1);
  assert.equal(searchInventory[0].spaceId, searchSites[0].spaceId);
  check('unregistered and mixed IP candidates select their own Space without claiming availability or creating hosts');

  for (const site of searchSites) for (let n = 100; n < 121; n++) {
    await api('/api/hosts', 'PUT', { spaceId: site.spaceId, ip: '198.51.100.' + n, name: 'Paging fixture ' + site.label + ' ' + n });
  }
  await api('/api/prefixes', 'POST', { spaceId: searchSites[0].spaceId, cidr: '198.51.100.128/26', name: 'Paging fixture range' });
  await page.locator('#searchInput').fill('Paging fixture');
  await page.locator('#searchMoreHosts').waitFor();
  await Promise.all([
    page.waitForResponse(r => r.url().includes('kind=host') && r.url().includes('offset=0')),
    page.locator('#searchMoreHosts').click(),
  ]);
  await page.waitForFunction(() => document.querySelectorAll('#searchResults .search-item').length === 41);
  assert.equal(await page.locator('#searchResults').isVisible(), true, 'host paging must not trigger outside-click dismissal');
  assert.ok((await page.locator('#searchResults').textContent()).includes('Paging fixture range'));
  await Promise.all([
    page.waitForResponse(r => r.url().includes('kind=host') && r.url().includes('offset=40')),
    page.locator('#searchMoreHosts').click(),
  ]);
  await page.waitForFunction(() => document.querySelectorAll('#searchResults .search-item').length === 43);
  assert.equal(await page.locator('#searchMoreHosts').count(), 0);
  const loadedPageHost = page.waitForResponse(r => r.url().includes('/api/spaces/' + searchSites[1].spaceId + '/data') && r.status() === 200);
  await page.locator('#searchResults .search-item').filter({ hasText: 'Paging fixture South 120' }).click();
  await loadedPageHost;
  await page.locator('#hostDialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#hostName').inputValue(), 'Paging fixture South 120');
  await page.locator('#hostDialog [data-close]').first().click();
  // Delay a real HTTP response (no fabricated data), then clear the query.
  let releaseSearch, searchReceived;
  const heldSearch = new Promise(resolve => { releaseSearch = resolve; });
  const receivedSearch = new Promise(resolve => { searchReceived = resolve; });
  await page.route('**/api/search?**', async route => {
    const response = await route.fetch();
    searchReceived();
    await heldSearch;
    await route.fulfill({ response });
  });
  await page.locator('#searchInput').fill('Paging fixture South');
  await receivedSearch;
  await page.locator('#searchInput').fill('');
  const staleResponse = page.waitForResponse(r => r.url().includes('/api/search?'));
  releaseSearch();
  await staleResponse;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#searchResults').evaluate(el => el.classList.contains('hidden')), true);
  assert.equal(await page.locator('#searchInput').inputValue(), '');
  await page.unroute('**/api/search?**');
  check('host load-more retains other kinds, reaches later-page hosts and ignores cleared-query responses');

  const pagingPrefixIds = new Map();
  for (const site of searchSites) for (let n = 128; n <= 208; n += 4) {
    const id = (await api('/api/prefixes', 'POST', { spaceId: site.spaceId, cidr: '198.51.100.' + n + '/30', name: 'Prefix paging ' + site.label + ' ' + n })).id;
    pagingPrefixIds.set(site.label + ':' + n, id);
  }
  await api('/api/hosts', 'PUT', { spaceId: searchSites[0].spaceId, ip: '198.51.100.230', name: 'Prefix paging retained host' });
  for (const site of searchSites) {
    await page.locator('#searchInput').fill('');
    await page.locator('#searchInput').fill('Prefix paging');
    await page.locator('#searchMorePrefixes').waitFor();
    for (const offset of [0, 40]) {
      await Promise.all([
        page.waitForResponse(r => r.url().includes('kind=prefix') && r.url().includes('offset=' + offset) && r.status() === 200),
        page.locator('#searchMorePrefixes').click(),
      ]);
      await page.waitForFunction(count => document.querySelectorAll('#searchResults .search-item').length === count, offset === 0 ? 41 : 43);
      assert.equal(await page.locator('#searchResults').isVisible(), true);
      assert.equal(await page.locator('#searchResults .search-item').filter({ hasText: 'Prefix paging retained host' }).count(), 1);
    }
    assert.equal(await page.locator('#searchMorePrefixes').count(), 0);
    assert.equal(await page.locator('#searchMoreHosts').count(), 1, 'host paging state remains independent');
    const candidate = page.locator('#searchResults .search-item').filter({ hasText: 'Prefix paging ' + site.label + ' 208' });
    assert.ok((await candidate.textContent()).includes('شعبه: Synthetic ' + site.label));
    assert.ok((await candidate.textContent()).includes('منبع: ipam-inventory'));
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/spaces/' + site.spaceId + '/data') && r.status() === 200),
      candidate.click(),
    ]);
    await page.locator('#prefixDialog').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#prefixId').inputValue(), pagingPrefixIds.get(site.label + ':208'));
    assert.equal(await page.locator('#prefixCidr').inputValue(), '198.51.100.208/30');
    await page.locator('#prefixDialog [data-close]').first().click();
  }
  // Hold an actual prefix page while changing to a different query.
  await page.locator('#searchInput').fill('Prefix paging');
  await page.locator('#searchMorePrefixes').waitFor();
  let releasePrefixPage, prefixPageReceived;
  const heldPrefixPage = new Promise(resolve => { releasePrefixPage = resolve; });
  const receivedPrefixPage = new Promise(resolve => { prefixPageReceived = resolve; });
  await page.route('**/api/search?kind=prefix&**', async route => {
    const response = await route.fetch();
    prefixPageReceived();
    await heldPrefixPage;
    await route.fulfill({ response });
  });
  await page.locator('#searchMorePrefixes').click();
  await receivedPrefixPage;
  assert.equal(await page.locator('#searchMorePrefixes').isDisabled(), true);
  await page.locator('#searchInput').fill('Shared search prefix');
  await page.waitForFunction(() => document.querySelectorAll('#searchResults .search-item').length === 2);
  const latePrefixPage = page.waitForResponse(r => r.url().includes('kind=prefix'));
  releasePrefixPage();
  await latePrefixPage;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#searchResults .search-item').count(), 2);
  assert.equal(await page.locator('#searchResults .search-item').filter({ hasText: 'Prefix paging' }).count(), 0);
  assert.equal(await page.locator('#searchInput').inputValue(), 'Shared search prefix');
  await page.unroute('**/api/search?kind=prefix&**');
  check('prefix load-more retains hosts, selects exact later-page branch IDs and ignores a stale page after query changes');

  // Interrupt transport once per page; successful retries still use the real API.
  for (const { kind, query, button, retryLabel, language } of [
    { kind: 'host', query: 'Paging fixture', button: '#searchMoreHosts', retryLabel: 'تلاش دوباره برای دریافت میزبان‌ها', language: 'fa' },
    { kind: 'prefix', query: 'Prefix paging', button: '#searchMorePrefixes', retryLabel: 'Retry loading ranges', language: 'en' },
  ]) {
    if (await page.locator('#languageSelect').inputValue() !== language) {
      await Promise.all([page.waitForEvent('load'), page.locator('#languageSelect').selectOption(language)]);
      await page.locator('#deviceTypesButton').waitFor();
    }
    await page.locator('#searchInput').fill('');
    await page.locator('#searchInput').fill(query);
    await page.locator(button).waitFor();
    const requests = [];
    let failNextPage;
    const pattern = '**/api/search?kind=' + kind + '&**';
    await page.route(pattern, async route => {
      const params = new URL(route.request().url()).searchParams;
      requests.push({ query: params.get('q'), offset: params.get('offset') });
      if (failNextPage) {
        failNextPage = false;
        await route.abort('failed');
      } else await route.continue();
    });
    try {
      for (const offset of [0, 40]) {
        failNextPage = true;
        const before = await page.locator('#searchResults .search-item').allTextContents();
        await Promise.all([
          page.waitForEvent('requestfailed', request => request.url().includes('kind=' + kind) && request.url().includes('offset=' + offset)),
          page.locator(button).click(),
        ]);
        await page.locator('#searchResults [role=alert]').waitFor();
        assert.equal(await page.locator('#searchResults').isVisible(), true);
        assert.deepEqual(await page.locator('#searchResults .search-item').allTextContents(), before, 'failed page preserves all existing results');
        assert.equal(await page.locator(button).isEnabled(), true, 'failed page remains retryable');
        assert.equal(await page.locator(button).textContent(), retryLabel);
        await Promise.all([
          page.waitForResponse(r => r.url().includes('kind=' + kind) && r.url().includes('offset=' + offset) && r.status() === 200),
          page.locator(button).click(),
        ]);
        await page.waitForFunction(count => document.querySelectorAll('#searchResults .search-item').length === count, offset === 0 ? 41 : 43);
        assert.equal(await page.locator('#searchResults [role=alert]').count(), 0);
        const contents = await page.locator('#searchResults .search-item').allTextContents();
        assert.equal(new Set(contents).size, contents.length, 'retry must not duplicate results');
      }
      assert.deepEqual(requests, ['0', '0', '40', '40'].map(offset => ({ query, offset })), 'retry must retain the query and offset');
      assert.equal(await page.locator(button).count(), 0, 'successful final retry reaches terminal state');
    } finally {
      await page.unroute(pattern);
    }
  }
  check('host and prefix paging preserve results on transport failure and retry the same first and later pages');

  // Both synthetic branches have multiple host and prefix pages for the same search.
  const overlapQuery = '198.51.100.';
  const expectedRows = [];
  for (const kind of ['host', 'prefix']) {
    const { items, pagination } = await api('/api/search?kind=' + kind + '&q=' + overlapQuery + '&limit=100');
    assert.ok(items.length > 40 && items.length <= 80);
    assert.equal(pagination.hasMore, false);
    for (const item of items) {
      const address = item.ip || item.cidr;
      expectedRows.push([item.name || address, address, 'Branch: ' + item.companyName].join('|'));
    }
  }
  await page.locator('#searchInput').fill(overlapQuery);
  const pageButtons = { host: '#searchMoreHosts', prefix: '#searchMorePrefixes' };
  for (const [offset, delayed, first] of [[0, 'host', 'prefix'], [40, 'prefix', 'host']]) {
    const matchesPage = (url, kind) => url.pathname === '/api/search'
      && url.searchParams.get('kind') === kind && url.searchParams.get('q') === overlapQuery
      && url.searchParams.get('offset') === String(offset);
    const delayedPage = url => matchesPage(url, delayed);
    const release = Promise.withResolvers();
    await page.route(delayedPage, async route => {
      const response = await route.fetch();
      await release.promise;
      await route.fulfill({ response });
    });
    try {
      await Promise.all([
        page.waitForRequest(request => delayedPage(new URL(request.url()))),
        page.locator(pageButtons[delayed]).click(),
      ]);
      await Promise.all([
        page.waitForResponse(response => matchesPage(new URL(response.url()), first) && response.ok()),
        page.locator(pageButtons[first]).click(),
      ]);
      await page.locator(pageButtons[first] + ':disabled').waitFor({ state: 'hidden' });
      assert.equal(await page.locator(pageButtons[delayed]).isDisabled(), true);
      const delivered = page.waitForResponse(response => delayedPage(new URL(response.url())) && response.ok());
      release.resolve();
      await delivered;
      await page.locator(pageButtons[delayed] + ':disabled').waitFor({ state: 'hidden' });
    } finally {
      release.resolve();
      await page.unroute(delayedPage);
    }
  }
  const visibleRows = await page.locator('#searchResults .search-item').evaluateAll(rows => rows.map(row => {
    const [address, branch] = row.querySelectorAll('small');
    return [row.querySelector('b').textContent, address.textContent, branch.textContent].join('|');
  }));
  assert.deepEqual(visibleRows.sort(), expectedRows.sort(), 'both page orders must retain every host and range in its branch exactly once');
  assert.equal(await page.locator('#searchMoreHosts, #searchMorePrefixes').count(), 0);
  check('overlapping host and range pages preserve every branch result in both response orders');

  // The mixed page holds one host and 39 candidates. Two more Spaces share the IP.
  const candidateIp = '203.0.113.77';
  const candidateSites = new Map();
  for (let i = 0; i < 42; i++) {
    const name = 'Synthetic candidate branch ' + String(i).padStart(2, '0');
    const company = await api('/api/companies', 'POST', { name, kind: 'branch' }, 201);
    const space = await api('/api/spaces', 'POST', { companyId: company.id, name: 'Shared LAN', cidr: '203.0.113.0/24' }, 201);
    candidateSites.set(name, space.id);
    if (i === 0) await api('/api/hosts', 'PUT', { spaceId: space.id, ip: candidateIp, name: 'Registered in branch 00' });
  }
  await page.reload();
  await page.locator('#deviceTypesButton').waitFor();
  await page.locator('#searchInput').fill(candidateIp);
  const moreCandidateSpaces = page.getByRole('button', { name: 'More networks where this IP is unregistered', exact: true });
  await moreCandidateSpaces.waitFor();
  const hits = page.locator('#searchResults .search-item');
  const branchNames = () => hits.locator('small').filter({ hasText: /^Branch: / }).allTextContents();
  const before = await branchNames();
  assert.equal(before.length, 40);
  const laterName = [...candidateSites.keys()].find(name => !before.includes('Branch: ' + name));
  assert.ok(laterName);
  await Promise.all([
    page.waitForResponse(r => r.ok() && r.url().includes('kind=free-ip') && r.url().includes('offset=39')),
    moreCandidateSpaces.click(),
  ]);
  await page.locator('#searchMoreFreeIps').waitFor({ state: 'detached' });
  assert.deepEqual((await branchNames()).sort(), [...candidateSites.keys()].map(name => 'Branch: ' + name).sort());
  assert.equal(await hits.filter({ hasText: 'Registered in branch 00' }).count(), 1);
  const laterCandidate = hits.filter({ hasText: 'Branch: ' + laterName });
  assert.ok((await laterCandidate.textContent()).includes('Not in inventory; availability unverified'));
  await Promise.all([
    page.waitForResponse(r => r.ok() && new URL(r.url()).pathname === '/api/spaces/' + candidateSites.get(laterName) + '/data'),
    laterCandidate.click(),
  ]);
  await page.locator('#hostDialog').waitFor();
  assert.equal(await page.locator('#hostIp').inputValue(), candidateIp);
  assert.equal(await page.locator('#hostName').inputValue(), '');
  await page.locator('#hostDialog [data-close]').first().click();
  const saved = (await api('/api/inventory')).items.filter(host => host.ip === candidateIp);
  assert.deepEqual(saved.map(host => host.spaceId), [candidateSites.get('Synthetic candidate branch 00')]);
  check('unregistered IP paging preserves mixed results and opens a later branch without creating a host');

  await api('/api/users', 'POST', { username: 'viewer-test', password: 'ReadOnly-Test-123', role: 'viewer', companyIds: ['test-co'], moduleIds: ['ipam', 'inventory', 'radio'] }, 201);
  const viewer = await browser.newContext({ baseURL });
  await api('/api/auth/login', 'POST', { username: 'viewer-test', password: 'ReadOnly-Test-123' }, 200, viewer.request);
  assert.equal((await api('/api/inventory', 'GET', undefined, 200, viewer.request)).items.length, 7);
  await api('/api/device-types', 'POST', { name: 'Forbidden' }, 403, viewer.request);
  await api('/api/hosts', 'PUT', { spaceId: 'test-space', ip: '192.0.2.99', name: 'Forbidden' }, 403, viewer.request);
  await api('/api/personnel', 'GET', undefined, 403, viewer.request);
  await api(`/api/radius-ops/accounts/${browserUser.id}/reveal-password`, 'POST', {}, 403, viewer.request);
  await api(`/api/radius-ops/secret-profiles/${browserNas.secretProfileId}/reveal`, 'POST', {}, 403, viewer.request);
  await viewer.close();
  check('viewer can read assigned inventory; cannot mutate hosts/types or list personnel');

  // Earlier checks exercise the production CIDR rule. Change only this disposable fixture here.
  const ready = once(server, 'message', { signal: AbortSignal.timeout(12000) });
  server.send('rehearse-domain-cidr');
  const [reply] = await ready;
  assert.equal(reply.ok, true, reply.error);

  const overlapIp = '198.19.72.19';
  const overlapSpaces = [];
  for (const [domainName, domainId] of [['Default', null], ['Fixture voice / Default', voiceDomain]]) {
    const { id: spaceId } = await api('/api/spaces', 'POST', {
      companyId: 'test-co', name: 'Overlap LAN', cidr: '198.19.72.0/24', routingDomainId: domainId,
    }, 201);
    const { id: hostId } = await api('/api/hosts', 'PUT', { spaceId, ip: overlapIp, name: 'Overlap host' });
    overlapSpaces.push({ spaceId, hostId, domainName });
  }
  await api('/api/users', 'POST', {
    username: 'overlap-reader', password: 'ReadOnly-Test-123', role: 'viewer',
    spaceIds: [overlapSpaces[1].spaceId], moduleIds: ['ipam', 'inventory'],
  }, 201);
  const restricted = await browser.newContext({ baseURL });
  await restricted.addInitScript(() => localStorage.setItem('ems-language', 'en'));
  await api('/api/auth/login', 'POST', { username: 'overlap-reader', password: 'ReadOnly-Test-123' }, 200, restricted.request);
  const readerPage = await restricted.newPage();
  await readerPage.goto(baseURL);
  await page.reload();
  for (const [tab, allowed] of [[page, overlapSpaces], [readerPage, [overlapSpaces[1]]]]) {
    const input = tab.locator('#searchInput');
    const results = tab.locator('#searchResults .search-item');
    for (const target of allowed) {
      await input.fill('');
      await input.fill(overlapIp);
      const hit = results.filter({ has: tab.getByText('Routing domain: ' + target.domainName, { exact: true }) });
      await hit.waitFor();
      assert.equal(await results.count(), allowed.length);
      assert.ok((await hit.textContent()).includes('Space: Overlap LAN (198.19.72.0/24)'));
      await Promise.all([
        tab.waitForResponse(r => r.ok() && new URL(r.url()).pathname === '/api/spaces/' + target.spaceId + '/data'),
        hit.click(),
      ]);
      await tab.locator('#hostDialog').waitFor({ state: 'visible' });
      assert.equal(await tab.locator('#hostId').inputValue(), target.hostId);
      assert.equal(await tab.locator('#hostIp').inputValue(), overlapIp);
      await tab.locator('#hostDialog [data-close]').first().click();
    }
  }
  await restricted.close();
  check('same-branch overlapping host results open the correct Space and host for admin and scoped reader');

  // IPAM bulk upload is isolated to this disposable browser database and Space.
  const exampleCsv = Buffer.from('IP,Name,Description\n192.0.2.80,Bulk Router,Imported example\n192.0.2.81,Test Switch,Test note');
  const upload = { destinationSpaceId:'test-space', filename:'example.csv', base64:exampleCsv.toString('base64') };
  const initialPreview = await api('/api/imports/ipam/preview','POST',upload);
  assert.deepEqual(initialPreview.summary, { total:2, valid:2, invalid:0, existing:0, newRecords:2 });
  const initialCommit = await api('/api/imports/ipam/commit','POST',{ ...upload,mode:'skip' });
  assert.equal(initialCommit.result.created,2);
  assert.equal((await api('/api/imports/ipam/commit','POST',{ ...upload,mode:'skip' })).result.skipped,2);
  const updateCsv = Buffer.from('IP,Name,Description\n192.0.2.50,Updated by Excel,Preserves MAC VLAN and type');
  const updated = await api('/api/imports/ipam/commit','POST',{
    destinationSpaceId:'test-space',filename:'changed.csv',base64:updateCsv.toString('base64'),mode:'update',
  });
  assert.equal(updated.result.updated,1);
  const afterBulk = (await api('/api/spaces/test-space/data')).hosts;
  const updatedHost = afterBulk.find((host) => host.ip === '192.0.2.50');
  assert.equal(updatedHost.name,'Updated by Excel');
  assert.equal(updatedHost.notes,'Preserves MAC VLAN and type');
  assert.equal(updatedHost.mac,'02:00:00:00:00:50');
  assert.equal(updatedHost.vlan,'20');
  assert.equal(updatedHost.type,'Office Computer');
  const csvExport = await context.request.get('/api/spaces/test-space/hosts.csv');
  assert.equal(csvExport.status(),200);
  assert.match(await csvExport.text(),/192\.0\.2\.80,Bulk Router,Imported example/);
  check('CSV import preview, duplicate skip, update preserving inventory fields and CSV export');

  await page.goto('/#/ipam/test-space');
  await page.locator('#ipamExcelImport').waitFor();
  await page.locator('#ipamCsvExport').waitFor();
  const ribbon = page.locator('section.panel > .ipam-distribution');
  assert.equal(await ribbon.locator('i').count(),1);
  const sidebarToggle=page.locator('#sidebarToggle');
  await sidebarToggle.click();
  assert.equal(await page.locator('#appView').evaluate((node)=>node.classList.contains('sidebar-collapsed')),true);
  await sidebarToggle.click();
  assert.equal(await page.locator('#appView').evaluate((node)=>node.classList.contains('sidebar-collapsed')),false);
  await page.locator('#ipamExcelImport').click();
  await page.locator('#bulkIpamDialog').waitFor();
  await page.locator('#bulkIpamFile').setInputFiles({ name:'csv-renamed.xlsx', mimeType:'application/octet-stream',
    buffer:Buffer.from('\ufeffIP;Name;Description\r\n192.0.2.82;From Panel;Created through preview') });
  await page.locator('#bulkIpamForm button[type=submit]').click();
  await page.locator('#bulkIpamCommit:not([disabled])').waitFor();
  await page.locator('#bulkIpamCommit').click();
  await page.locator('#bulkIpamDialog').waitFor({state:'hidden'});
  assert.equal((await api('/api/spaces/test-space/data')).hosts.find((host)=>host.ip==='192.0.2.82')?.name,'From Panel');
  check('visible Excel/CSV dialog confirms only after preview; sidebar collapses without losing IPAM route');

  // Reuse the real two-sheet workbook; requests still reach production HTTP routes.
  const xlsxOther = await api('/api/spaces', 'POST', {
    companyId: searchSites[1].companyId, name: 'Synthetic XLSX sibling', cidr: '192.0.2.0/24',
  }, 201);
  for (const ip of ['192.0.2.50', '192.0.2.94']) {
    await api('/api/hosts', 'PUT', { spaceId: xlsxOther.id, ip, name: 'Other branch unchanged' });
  }
  const xlsxBefore = await api('/api/spaces/test-space/data');
  const xlsxOtherBefore = await api('/api/spaces/' + xlsxOther.id + '/data');
  const xlsxOriginal = xlsxBefore.hosts.find(host => host.ip === '192.0.2.50');
  await page.reload();
  await page.goto('/#/ipam/test-space');
  await page.locator('#ipamExcelImport').click();
  assert.equal(await page.locator('#bulkIpamCompany').inputValue(), 'test-co');
  assert.equal(await page.locator('#bulkIpamSpace').inputValue(), 'test-space');
  await page.locator('#bulkIpamCompany').selectOption(searchSites[1].companyId);
  await page.locator('#bulkIpamSpace').selectOption(xlsxOther.id);
  await page.locator('#bulkIpamFile').setInputFiles(path.join(appDir, 'tests/fixtures/ipam-two-sheets.xlsx'));
  assert.equal(await page.locator('#bulkIpamCommit').isDisabled(), true);
  const previewXlsx = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.ok() && new URL(r.url()).pathname === '/api/imports/ipam/preview'),
      page.locator('#bulkIpamForm button[type=submit]').click(),
    ]);
    await page.locator('#bulkIpamCommit:not([disabled])').waitFor();
    return { body: response.request().postDataJSON(), result: await response.json() };
  };
  // Hold real preview responses, then invalidate the selection before they return.
  // Submit remains busy until that request settles, providing a deterministic
  // completion signal for the negative assertions (no fixed sleep or mock data).
  for (const kind of ['sheet', 'portable']) for (const change of ['file', 'destination', 'close/reopen']) {
    await page.locator('#bulkIpamCompany').selectOption(searchSites[1].companyId);
    await page.locator('#bulkIpamSpace').selectOption(xlsxOther.id);
    await page.locator('#bulkIpamFile').setInputFiles(kind === 'sheet'
      ? path.join(appDir, 'tests/fixtures/ipam-two-sheets.xlsx')
      : { name: 'held-preview.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        format: 'EMS-IPAM-SUBNET', formatVersion: 1, source: { cidr: '192.0.2.0/24' }, prefixes: [],
        hosts: [{ ip: '192.0.2.50', name: 'Held JSON' }, { ip: '192.0.2.94', name: 'New JSON' }],
      })) });
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const previewPath = kind === 'sheet' ? '/api/imports/ipam/preview' : '/api/imports/subnet/preview';
    const endpoint = '**' + previewPath;
    const holdPreview = async route => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    };
    await page.route(endpoint, holdPreview, { times: 1 });
    try {
      await Promise.all([
        page.waitForRequest(r => new URL(r.url()).pathname === previewPath),
        page.locator('#bulkIpamForm button[type=submit]').click(),
      ]);
      assert.equal(await page.locator('#bulkIpamForm button[type=submit]').isDisabled(), true);
      if (change === 'file') {
        await page.locator('#bulkIpamFile').setInputFiles({ name: 'replacement.csv', mimeType: 'text/csv',
          buffer: Buffer.from('IP,Name,Description\n192.0.2.95,Replacement,Must be previewed separately') });
      } else if (change === 'destination') {
        await page.locator('#bulkIpamCompany').selectOption('test-co');
        await page.locator('#bulkIpamSpace').selectOption('test-space');
      } else {
        await page.locator('#bulkIpamDialog [data-close]').first().click();
        await page.locator('#bulkIpamDialog').waitFor({ state: 'hidden' });
        await page.locator('#ipamExcelImport').click();
        await page.locator('#bulkIpamDialog').waitFor({ state: 'visible' });
      }
      release();
      await page.locator('#bulkIpamForm button[type=submit]:not([disabled])').waitFor();
      assert.equal(await page.locator('#bulkIpamCommit').isDisabled(), true, change + ' invalidates an in-flight preview');
      assert.deepEqual(await api('/api/spaces/test-space/data'), xlsxBefore);
      assert.deepEqual(await api('/api/spaces/' + xlsxOther.id + '/data'), xlsxOtherBefore);
    } finally {
      release();
      await page.unroute(endpoint, holdPreview);
    }
  }
  check('late import previews cannot authorize a changed file, destination or reopened dialog');
  await page.locator('#bulkIpamCompany').selectOption(searchSites[1].companyId);
  await page.locator('#bulkIpamSpace').selectOption(xlsxOther.id);
  await page.locator('#bulkIpamFile').setInputFiles({ name: 'workbook-renamed.json', mimeType: 'application/json',
    buffer: await fs.readFile(path.join(appDir, 'tests/fixtures/ipam-two-sheets.xlsx')) });
  const otherPreview = await previewXlsx();
  assert.equal(otherPreview.body.destinationSpaceId, xlsxOther.id);
  assert.deepEqual(otherPreview.result.summary, { total:3, valid:2, invalid:1, existing:2, newRecords:0 });
  assert.deepEqual(await api('/api/spaces/' + xlsxOther.id + '/data'), xlsxOtherBefore);
  await page.locator('#bulkIpamCompany').selectOption('test-co');
  await page.locator('#bulkIpamSpace').selectOption('test-space');
  assert.equal(await page.locator('#bulkIpamCommit').isDisabled(), true, 'changing destination invalidates the old preview');
  const selectedPreview = await previewXlsx();
  assert.equal(selectedPreview.body.destinationSpaceId, 'test-space');
  assert.equal(selectedPreview.body.filename, 'workbook-renamed.json');
  assert.deepEqual(selectedPreview.result.summary, { total:3, valid:2, invalid:1, existing:1, newRecords:1 });
  assert.deepEqual(await page.locator('#bulkIpamPreview tbody td').allTextContents(), [
    '192.0.2.50', 'سوئیچ آزمایشی', 'طبقه اول & اتاق <۱>',
    '192.0.2.94', 'رادیوی آزمایشی', 'خط اول\nخط دوم',
  ]);
  assert.deepEqual(await api('/api/spaces/test-space/data'), xlsxBefore, 'preview performs no writes');
  await page.locator('#bulkIpamMode').selectOption('update');
  const [xlsxCommit] = await Promise.all([
    page.waitForResponse(r => r.ok() && new URL(r.url()).pathname === '/api/imports/ipam/commit'),
    page.locator('#bulkIpamCommit').click(),
  ]);
  assert.equal(xlsxCommit.request().postDataJSON().destinationSpaceId, 'test-space');
  assert.deepEqual((await xlsxCommit.json()).result, { total:3, invalid:1, created:1, updated:1, skipped:0 });
  await page.locator('#bulkIpamDialog').waitFor({ state:'hidden' });
  const xlsxAfter = await api('/api/spaces/test-space/data');
  const xlsxUpdated = xlsxAfter.hosts.find(host => host.ip === '192.0.2.50');
  for (const field of ['id', 'mac', 'vlan', 'type']) assert.equal(xlsxUpdated[field], xlsxOriginal[field]);
  assert.equal(xlsxUpdated.name, 'سوئیچ آزمایشی');
  assert.equal(xlsxUpdated.notes, 'طبقه اول & اتاق <۱>');
  const xlsxCreated = xlsxAfter.hosts.find(host => host.ip === '192.0.2.94');
  assert.equal(xlsxCreated.name, 'رادیوی آزمایشی');
  assert.equal(xlsxCreated.notes, 'خط اول\nخط دوم');
  assert.ok(!xlsxAfter.hosts.some(host => ['192.0.2.95', '203.0.113.1'].includes(host.ip)));
  assert.deepEqual(xlsxAfter.space, xlsxBefore.space);
  assert.deepEqual(await api('/api/spaces/' + xlsxOther.id + '/data'), xlsxOtherBefore);
  await api('/api/hosts/test-space/' + xlsxCreated.ip, 'DELETE');
  await api('/api/spaces/' + xlsxOther.id, 'DELETE');
  check('XLSX file picker invalidates changed destinations and preserves Unicode, host identity and the other branch');

  // The same Excel/CSV modal must distinguish identical CIDRs/names within a branch.
  for (const [language, target] of [['en', overlapSpaces[1]], ['fa', overlapSpaces[0]]]) {
    if (await page.locator('#languageSelect').inputValue() !== language) {
      await Promise.all([page.waitForEvent('load'), page.locator('#languageSelect').selectOption(language)]);
    }
    const sibling = overlapSpaces.find(space => space.spaceId !== target.spaceId);
    const before = await api('/api/spaces/' + target.spaceId + '/data');
    const siblingBefore = await api('/api/spaces/' + sibling.spaceId + '/data');
    await page.goto('/#/ipam/' + overlapSpaces[0].spaceId);
    await page.locator('#ipamExcelImport').click();
    assert.equal(await page.locator('#bulkIpamCompany').inputValue(), 'test-co');
    const domainLabel = language === 'en' ? 'Routing domain' : 'دامنهٔ مسیریابی';
    const label = space => '198.19.72.0/24 — Overlap LAN — ' + domainLabel + ': ' + space.domainName;
    for (const space of overlapSpaces) {
      assert.equal(await page.locator('#bulkIpamSpace option[value="' + space.spaceId + '"]').textContent(), label(space));
    }
    await page.locator('#bulkIpamSpace').selectOption({ label: label(target) });
    assert.equal(await page.locator('#bulkIpamSpace').inputValue(), target.spaceId);
    const notes = 'Import destination: ' + target.domainName;
    await page.locator('#bulkIpamFile').setInputFiles({ name: 'domain-selection.csv', mimeType: 'text/csv',
      buffer: Buffer.from('IP,Name,Description\n' + overlapIp + ',Overlap host,' + notes) });
    const [preview] = await Promise.all([
      page.waitForResponse(r => r.ok() && new URL(r.url()).pathname === '/api/imports/ipam/preview'),
      page.locator('#bulkIpamForm button[type=submit]').click(),
    ]);
    await page.locator('#bulkIpamCommit:not([disabled])').waitFor();
    assert.equal(preview.request().postDataJSON().destinationSpaceId, target.spaceId);
    assert.deepEqual((await preview.json()).summary, { total:1, valid:1, invalid:0, existing:1, newRecords:0 });
    assert.deepEqual(await api('/api/spaces/' + target.spaceId + '/data'), before);
    assert.deepEqual(await api('/api/spaces/' + sibling.spaceId + '/data'), siblingBefore);
    await page.locator('#bulkIpamMode').selectOption('update');
    const [committed] = await Promise.all([
      page.waitForResponse(r => r.ok() && new URL(r.url()).pathname === '/api/imports/ipam/commit'),
      page.locator('#bulkIpamCommit').click(),
    ]);
    assert.equal(committed.request().postDataJSON().destinationSpaceId, target.spaceId);
    assert.deepEqual((await committed.json()).result, { total:1, invalid:0, created:0, updated:1, skipped:0 });
    await page.locator('#bulkIpamDialog').waitFor({ state:'hidden' });
    const after = await api('/api/spaces/' + target.spaceId + '/data');
    assert.equal(after.hosts.length, before.hosts.length);
    assert.equal(after.hosts.find(host => host.ip === overlapIp).id, target.hostId);
    assert.equal(after.hosts.find(host => host.ip === overlapIp).notes, notes);
    assert.deepEqual(after.space, before.space);
    assert.deepEqual(await api('/api/spaces/' + sibling.spaceId + '/data'), siblingBefore);
  }
  check('same-branch import selects routing-domain labels in English and Persian without changing sibling records');

  // Real export file -> unified preview -> skip -> replace in isolated Spaces.
  const portableSource = await api('/api/spaces', 'POST', {
    companyId: searchSites[1].companyId, name: 'Portable browser source', cidr: '198.18.91.0/24',
  }, 201);
  const portableTarget = await api('/api/spaces', 'POST', {
    companyId: 'test-co', name: 'Portable browser target', cidr: '198.18.91.0/24',
  }, 201);
  await api('/api/prefixes', 'POST', { spaceId: portableSource.id, cidr: '198.18.91.0/25', name: 'Portable range' });
  for (const last of [10, 11]) await api('/api/hosts', 'PUT', {
    spaceId: portableSource.id, ip: '198.18.91.' + last, name: '<سوئیچ & ' + last + '>',
  });
  const existingPortable = await api('/api/hosts', 'PUT', {
    spaceId: portableTarget.id, ip: '198.18.91.10', name: 'Keep until replace',
  });
  const exportedPortable = await api('/api/spaces/' + portableSource.id + '/export');
  const sourceBefore = await api('/api/spaces/' + portableSource.id + '/data');
  const portableBefore = await api('/api/spaces/' + portableTarget.id + '/data');
  const openPortable = async (pkg = exportedPortable) => {
    await page.goto('/#/ipam/' + portableTarget.id);
    await page.locator('#ipamExcelImport').click();
    await page.locator('#bulkIpamFile').setInputFiles({ name: 'export-with-csv-extension.csv', mimeType: 'text/csv',
      buffer: Buffer.from(JSON.stringify(pkg)) });
  };
  const previewPortable = async (expected = 200) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/imports/subnet/preview'),
      page.locator('#bulkIpamForm button[type=submit]').click(),
    ]);
    assert.equal(response.status(), expected);
    await page.locator('#bulkIpamForm button[type=submit]:not([disabled])').waitFor();
    return response.json();
  };
  await page.reload();
  await openPortable({ ...exportedPortable, hosts: [{ ip: '203.0.113.10' }] });
  await previewPortable(400);
  assert.equal(await page.locator('#bulkIpamCommit').isDisabled(), true);
  await page.locator('#bulkIpamDialog [data-close]').first().click();
  await page.locator('#bulkIpamDialog').waitFor({ state: 'hidden' });
  for (const mode of ['skip', 'replace']) {
    await openPortable();
    const preview = await previewPortable();
    assert.deepEqual(preview.summary.hosts, mode === 'skip'
      ? { total: 2, newRecords: 1, existing: 1, archived: 0 }
      : { total: 2, newRecords: 0, existing: 2, archived: 0 });
    assert.ok((await page.locator('#bulkIpamPreview').innerText()).includes('<سوئیچ & 10>'));
    assert.equal(await page.locator('#bulkIpamPreview img, #bulkIpamPreview script').count(), 0);
    if (mode === 'skip') assert.deepEqual(await api('/api/spaces/' + portableTarget.id + '/data'), portableBefore);
    await page.locator('#bulkIpamMode').selectOption(mode === 'replace' ? 'update' : 'skip');
    const [commit] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/imports/subnet'),
      page.locator('#bulkIpamCommit').click(),
    ]);
    assert.equal(commit.status(), 200);
    assert.equal(commit.request().postDataJSON().mode, mode);
    await page.locator('#bulkIpamDialog').waitFor({ state: 'hidden' });
    const target = await api('/api/spaces/' + portableTarget.id + '/data');
    assert.equal(target.hosts.find(h => h.ip === '198.18.91.10').id, existingPortable.id);
    assert.equal(target.hosts.find(h => h.ip === '198.18.91.10').name, mode === 'skip' ? 'Keep until replace' : '<سوئیچ & 10>');
    assert.equal(target.hosts.find(h => h.ip === '198.18.91.11').name, '<سوئیچ & 11>');
    assert.deepEqual(await api('/api/spaces/' + portableSource.id + '/data'), sourceBefore);
  }
  check('Portable JSON server preview rejects invalid content and round-trips exported records with skip/replace and stable destination IDs');

  // Company directory is a separate scope from an individual address Space.
  const directoryCompany = await api('/api/companies', 'POST', {
    name: 'Directory scope browser', phone: 'private-browser-phone', notes: 'private-browser-notes',
    contacts: [{ fullName: 'private-browser-contact' }],
    connections: [{ title: 'private-browser-link', ip: '203.0.113.242' }],
  }, 201);
  const directorySpaces = [];
  for (const [name, cidr] of [['Assigned LAN', '198.18.94.0/24'], ['Other LAN', '198.18.95.0/24']]) {
    directorySpaces.push(await api('/api/spaces', 'POST', { companyId: directoryCompany.id, name, cidr }, 201));
  }
  await api('/api/personnel', 'POST', { companyId: directoryCompany.id, fullName: 'private-browser-person' }, 201);
  await api('/api/users', 'POST', { username: 'directory-space-reader', password: 'ReadOnly-Test-123', role: 'viewer',
    spaceIds: [directorySpaces[0].id], moduleIds: ['ipam'] }, 201);
  const directoryBefore = await api('/api/companies/' + directoryCompany.id);
  const directoryViewer = await browser.newContext({ baseURL });
  try {
    await directoryViewer.addInitScript(() => {
      if (!localStorage.getItem('ems-language')) localStorage.setItem('ems-language', 'en');
    });
    await api('/api/auth/login', 'POST', { username: 'directory-space-reader', password: 'ReadOnly-Test-123' }, 200, directoryViewer.request);
    const tab = await directoryViewer.newPage();
    tab.on('pageerror', error => errors.push(error.message));
    await tab.goto('/#/companies');
    const openCompany = tab.locator('.open-company[data-company="' + directoryCompany.id + '"]');
    await openCompany.waitFor();
    assert.equal(await tab.locator('.company-card').count(), 1);
    assert.ok(!(await tab.locator('.company-card').innerText()).includes('private-browser-'));
    await openCompany.click();
    await tab.locator('.company-scope-notice').waitFor();
    assert.ok((await tab.locator('.company-scope-notice').innerText()).includes('assigned address spaces'));
    assert.deepEqual(await tab.locator('.open-space').evaluateAll(nodes => nodes.map(n => n.dataset.space)), [directorySpaces[0].id]);
    assert.equal(await tab.locator('.contact-card, .connection-card, .company-notes, #editCurrentCompany, #addCurrentSpace').count(), 0);
    assert.ok(!(await tab.locator('#page').innerText()).includes('private-browser-'));
    await tab.screenshot({ path: path.join(outputDir, 'panel-company-scope-en.png'), fullPage: true });
    await Promise.all([
      tab.waitForResponse(r => new URL(r.url()).pathname === '/api/search' && new URL(r.url()).searchParams.get('q') === 'private-browser-contact'),
      tab.locator('#searchInput').fill('private-browser-contact'),
    ]);
    await tab.locator('#searchResults .empty-state').waitFor();
    assert.equal(await tab.locator('#searchResults .search-item').count(), 0);
    await tab.locator('#searchInput').fill('');
    await tab.locator('.open-space').click();
    await tab.waitForURL('**/#/ipam/' + directorySpaces[0].id);
    assert.ok((await tab.locator('#page').innerText()).includes('198.18.94.0/24'));
    await tab.goto('/#/company/' + directoryCompany.id);
    // Document load precedes the asynchronous language catalog and panel boot.
    // Hold that response to reproduce the CI race without a timing-based sleep.
    const catalogPattern = '**/i18n/languages.json?*';
    let releaseCatalog;
    const catalogGate = new Promise(resolve => { releaseCatalog = resolve; });
    const holdCatalog = async route => { await catalogGate; await route.continue(); };
    await tab.route(catalogPattern, holdCatalog);
    try {
      await Promise.all([
        tab.waitForEvent('load'),
        tab.waitForRequest(r => new URL(r.url()).pathname === '/i18n/languages.json'),
        tab.locator('#languageSelect').selectOption('fa'),
      ]);
      assert.equal(await tab.locator('#languageSelect').inputValue(), '', 'load alone is not language readiness');
    } finally { releaseCatalog(); }
    await tab.locator('.company-scope-notice').waitFor();
    assert.equal(await tab.locator('#languageSelect').inputValue(), 'fa');
    assert.ok((await tab.locator('.company-scope-notice').innerText()).includes('محدود به رنج‌های تخصیص‌یافته'));
    await tab.unroute(catalogPattern, holdCatalog);
    await tab.screenshot({ path: path.join(outputDir, 'panel-company-scope-fa.png'), fullPage: true });
    await api('/api/companies/' + directoryCompany.id, 'PUT', { name: 'Forbidden edit' }, 403, directoryViewer.request);
    const managerTab = await context.newPage();
    try {
      managerTab.on('pageerror', error => errors.push(error.message));
      await managerTab.goto('/#/company/' + directoryCompany.id);
      await managerTab.locator('#editCurrentCompany').waitFor();
      assert.equal(await managerTab.locator('.open-space').count(), 2);
      assert.equal(await managerTab.locator('.company-scope-notice').count(), 0);
      assert.ok((await managerTab.locator('#page').innerText()).includes('private-browser-person'));
    } finally { await managerTab.close(); }
    assert.deepEqual(await api('/api/companies/' + directoryCompany.id), directoryBefore);
  } finally { await directoryViewer.close(); }
  check('Space-only Company UI explains restricted directory in both languages; search hides private contacts while admin view and data stay intact');

  assert.deepEqual(errors, []);
  check('no uncaught browser errors throughout tested flows');
  await fs.writeFile(path.join(outputDir, 'browser-result.json'), JSON.stringify({ status: 'passed', timestamp: new Date().toISOString(), database: 'PGlite test adapter; production pg driver not exercised', browser: browser.version(), checks }, null, 2) + '\n');
  console.log(`${checks.length} browser/API scenarios passed.`);
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(outputDir, 'failure.png'), fullPage: true });
    console.error(await page.locator('#inventoryCreateError, #hostFormError, #toast').allTextContents());
  }
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill('SIGTERM'); await exited; }
  await fs.writeFile(path.join(outputDir, 'embedded-server.log'), serverLog);
}
