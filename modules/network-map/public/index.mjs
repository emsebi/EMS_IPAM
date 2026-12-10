import {savedSerial,associationReview} from './association.mjs';
import {savedPortEvidence} from './ports.mjs';

export function createUi(ctx) {
  const {state,page,request,escapeHtml:esc,toast,formatDateTime:date,openToolMenu}=ctx;
  const L=(en,fa)=>state.language==='fa'?fa:en;
  let company='',tab='settings',settings={},hasPassword=false,topology={nodes:[],links:[]},layout={positions:{},background:''},records=[],types=[],job=null;
  let companies=[],canEdit=false,spaceScope=null;
  let selected='',selectedLink='',selectedPort='',trace=null,ipTrace=null,traceSequence=0,impactResult=null,highlightLinks=new Set(),highlightNodes=new Set(),monitor=false,timer=null,poll=null,generation=0,zoom=1;
  const active=()=>state.currentModuleId==='network-map'&&state.view==='module';
  const api=(path,method='GET',body)=>{
    if(method!=='GET'&&!canEdit)throw new Error(L('This map is read-only.','این نقشه فقط خواندنی است.'));
    return request(`/api/network-map${path}${path.includes('?')?'&':'?'}companyId=${encodeURIComponent(company)}`,{method,...(body===undefined?{}:{body})});
  };
  const status=n=>n.reachability==='unreachable'?'unreachable':n.status||'unknown';
  const statusLabel=s=>({online:L('Online','متصل'),partial:L('Partial data','اطلاعات ناقص'),unreachable:L('No response','پاسخ نمی‌دهد'),'auth-error':L('Login denied','خطای ورود'),'host-key-changed':L('SSH key changed','کلید SSH تغییر کرده'),'collection-error':L('Read error','خطای خواندن'),unknown:L('Not checked','بررسی نشده')})[s]||s;
  const when=v=>v?date(v):L('Not collected','دریافت نشده');
  const pathState=s=>({up:L('Up in saved evidence','فعال در شواهد ذخیره‌شده'),down:L('Not forwarding','غیرفعال برای عبور'),unknown:L('Unverified','تأییدنشده')})[s]||L('Unverified','تأییدنشده');
  const memberLabel=s=>({bundled:L('Bundled','عضو فعال'),'delay-lacp':L('Up · delay LACP','فعال · تأخیر LACP'),down:L('Down','قطع'),inactive:L('Inactive (down or backup)','غیرفعال (قطع یا پشتیبان)'),suspended:L('Suspended','تعلیق‌شده'),standby:L('Hot standby','آماده‌به‌کار'),individual:L('Individual; bundling unverified','مستقل؛ تجمیع تأییدنشده'),removed:L('Module removed','ماژول خارج‌شده'),waiting:L('Waiting','در انتظار'),unsuitable:L('Unsuitable','ناسازگار'),'min-links':L('Minimum links not met','حداقل لینک برقرار نیست'),failed:L('Aggregator failed','خطای تجمیع'),default:L('Default; forwarding unverified','پیش‌فرض؛ عبور تأییدنشده'),unknown:L('Unknown','نامشخص')})[s]||L('Unknown','نامشخص');
  const stale=n=>!n.collectedAt||Date.now()-Date.parse(n.collectedAt)>300000||!['online','partial'].includes(n.status);
  const field=(label,input)=>`<label class="nm-field"><span>${label}</span>${input}</label>`;
  const input=(id,value,type='text',extra='')=>`<input id="${id}" type="${type}" value="${esc(value??'')}" ${extra}>`;
  function listen(selector,event,fn){page.querySelector(selector)?.addEventListener(event,async e=>{try{await fn(e);}catch(error){toast(error.message);}});}
  function stop(){clearTimeout(timer);clearTimeout(poll);timer=poll=null;}
  async function load(){
    const token=++generation;
    page.innerHTML=`<section class="panel nm-empty">${L('Loading assigned map…','در حال دریافت نقشهٔ مجاز…')}</section>`;
    try{
      const m=await api('/state');
      if(token!==generation||!active())return false;
      const [r,s,t]=await Promise.all([m.scope?.kind==='spaces'?null:api('/macs'),m.capabilities?.edit?api('/settings'):null,m.capabilities?.edit?request('/api/device-types'):null]);
      if(token!==generation||!active())return false;
      canEdit=m.capabilities?.edit===true;spaceScope=m.scope?.kind==='spaces'?m.scope:null;
      settings=s?{...s.settings,archivePath:s.archivePath}:{rootId:m.rootId};hasPassword=!!s?.hasPassword;
      topology=m.topology;layout=m.layout;job=m.job;records=r?.items||[];types=t?.items||[];
      return true;
    }catch(error){
      if(token===generation&&active()){stop();page.innerHTML=`<section class="panel nm-empty" role="alert">${esc(error.message)}</section>`;}
      throw error;
    }
  }
  async function openPage(){
    stop();const token=++generation;
    trace=null;ipTrace=null;traceSequence++;impactResult=null;highlightLinks.clear();highlightNodes.clear();
    page.innerHTML=`<section class="panel nm-empty">${L('Loading assigned maps…','در حال دریافت نقشه‌های مجاز…')}</section>`;
    const access=await request('/api/network-map/companies').catch(error=>{if(token===generation&&active())page.innerHTML=`<section class="panel nm-empty" role="alert">${esc(error.message)}</section>`;throw error;});if(token!==generation||!active())return;
    companies=access.items;canEdit=access.capabilities?.edit===true;
    company=[state.currentCompanyId,company].find(id=>companies.some(c=>c.id===id))||companies[0]?.id||'';
    if(!company){page.innerHTML=`<section class="panel nm-empty" id="nmNoAccess">${canEdit?L('Create a company in IP Manager first.','ابتدا یک شرکت در IP Manager ثبت کنید.'):L('No Company, branch or address space is assigned.','هیچ شرکت، شعبه یا Space به شما تخصیص نیافته است.')}</section>`;return;}
    if(await load()){tab='map';render();scheduleJob();}
  }
  function shell(){
    const online=topology.nodes.filter(n=>['online','partial'].includes(status(n))).length,down=topology.nodes.filter(n=>status(n)==='unreachable').length;
    page.innerHTML=`<div class="nm-app"><header class="nm-header"><div><div class="nm-eyebrow">EMS_IPAM / NETWORK INTELLIGENCE</div><h2>${L('Smart Network Map','نقشه هوشمند شبکه')}</h2><p>${spaceScope?L('Saved IP inventory within your assigned address spaces.','فهرست IP ثبت‌شده در Spaceهای مجاز شما.'):L('Connections, ports and the path to every device.','اتصالات، پورت‌ها و مسیر رسیدن به هر تجهیز.')}</p></div><select id="nmCompany" aria-label="${L('Company','شرکت')}">${companies.map(c=>`<option value="${esc(c.id)}" ${company===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select></header>
      ${spaceScope?'':`<div class="nm-stats"><article><b>${topology.nodes.length}</b><span>${L('Devices','تجهیزات')}</span></article><article><b>${topology.links.length}</b><span>${L('Connections','اتصالات')}</span></article><article class="nm-green"><b>${online}</b><span>${L('Collected / reachable','اطلاعات دریافت‌شده')}</span></article><article class="nm-red"><b>${down}</b><span>${L('No response','بدون پاسخ')}</span></article><article class="nm-time"><span>${L('Last map collection','آخرین دریافت نقشه')}</span><strong>${esc(when(topology.updatedAt))}</strong></article></div>`}
      <nav class="nm-tabs" aria-label="${L('Network map sections','بخش‌های نقشه')}">${[['settings',L('Connection settings','تنظیمات اتصال')],['map',spaceScope?L('Assigned inventory','فهرست مجاز'):L('Network & devices','نقشه و تجهیزات')],['demo',L('Example map','نقشه نمونه')],['archive',L('Saved files','فایل‌های ذخیره‌شده')]].filter(([id])=>canEdit||['map','demo'].includes(id)).map(([id,label])=>`<button class="btn ${tab===id?'primary':''}" data-nm-tab="${id}">${label}</button>`).join('')}</nav>
      <div id="nmJob"></div><div id="nmBody"></div></div>`;
    listen('#nmCompany','change',async e=>{stop();company=e.target.value;state.currentCompanyId=company;monitor=false;trace=null;ipTrace=null;traceSequence++;impactResult=null;selected='';selectedLink='';highlightLinks.clear();highlightNodes.clear();if(await load()){tab='map';render();scheduleJob();}});
    page.querySelectorAll('[data-nm-tab]').forEach(b=>b.addEventListener('click',()=>{tab=b.dataset.nmTab;render();}));jobBanner();
  }
  function jobBanner(){
    const el=page.querySelector('#nmJob');if(!el)return;
    el.innerHTML=job?`<div class="nm-notice ${job.status==='failed'?'nm-danger':''}">${job.status==='running'?`${L('Reading devices','در حال خواندن تجهیزات')} · ${job.completed} / ${job.total} <button class="btn sm" id="nmCancel">${L('Stop after current devices','توقف پس از تجهیزات جاری')}</button>`:job.status==='failed'?esc(job.error):`${L('Last collection','آخرین دریافت')}: ${esc(({completed:L('Completed','تکمیل شد'),cancelled:L('Cancelled','متوقف شد'),limited:L('Device limit reached','سقف تعداد تجهیزات')})[job.status]||job.status)}`}</div>`:'';
    listen('#nmCancel','click',()=>api('/cancel','POST',{}));
  }
  function render(){if(!active())return;if(!canEdit&&!['map','demo'].includes(tab))tab='map';shell();if(tab==='settings')renderSettings();else if(tab==='map')renderMap();else if(tab==='demo')renderDemo();else renderArchive().catch(e=>toast(e.message));}
  function renderSettings(){
    page.querySelector('#nmBody').innerHTML=`<form id="nmSettings" class="nm-settings"><section class="panel"><h3>01 · ${L('Read-only connection account','حساب اتصال خواندنی')}</h3><p class="nm-muted">${L('One account for this company. The device must allow the read commands over SSH.','یک حساب برای تجهیزات این شرکت؛ حساب باید اجازه اجرای دستورهای خواندنی با SSH را داشته باشد.')}</p><div class="nm-form-grid">
      ${field(L('Username','نام کاربری'),input('nmUsername',settings.username,'text','required autocomplete="off"'))}
      ${field(L('Password','رمز ورود'),input('nmPassword','','password',`autocomplete="new-password" ${hasPassword?'':'required'} placeholder="${L(hasPassword?'Saved — leave blank to keep':'Enter password',hasPassword?'ذخیره شده؛ خالی بماند حفظ می‌شود':'رمز ورود را وارد کنید')}"`))}
      ${field(L('SSH port','پورت SSH'),input('nmSshPort',settings.port,'number','min="1" max="65535" required'))}
      ${field(L('Timeout (seconds)','مهلت پاسخ (ثانیه)'),input('nmTimeout',settings.timeout,'number','min="3" max="30" required'))}
      ${field(L('Concurrent connections','اتصال‌های همزمان'),input('nmConcurrency',settings.concurrency,'number','min="1" max="8" required'))}</div>
      <p class="nm-muted">${L('The first SSH key is remembered. A changed key blocks login. Passwords are stored separately from map files.','کلید SSH در نخستین اتصال ثبت می‌شود؛ تغییر کلید، ورود را متوقف می‌کند. رمزها جدا از فایل نقشه نگهداری می‌شوند.')}</p></section>
      <section class="panel"><h3>02 · ${L('Devices and scan boundaries','تجهیزات و محدوده پایش')}</h3><p class="nm-muted">${L('One device per line: IP | auto, cisco or mikrotik | optional name.','هر خط یک تجهیز: IP | auto یا cisco یا mikrotik | نام اختیاری')}</p>
      <textarea id="nmTargets" class="ltr mono" rows="6" placeholder="192.0.2.10 | cisco | Core">${esc((settings.devices||[]).map(d=>`${d.address} | ${d.platform} | ${d.name}`).join('\n'))}</textarea>
      <button type="button" class="btn" id="nmImportInventory">${L('Add registered switches and routers','افزودن سوئیچ‌ها و روترهای ثبت‌شده')}</button>
      <div class="nm-form-grid">${field(L('Additional IP ranges — optional','رنج‌های اضافی — اختیاری'),`<textarea id="nmScopes" rows="3" class="ltr mono" placeholder="192.0.2.0/24">${esc((settings.scopes||[]).join('\n'))}</textarea>`)}
      ${field(L('Root / core switch IP','IP سوئیچ مرکزی / مبنای مسیر'),input('nmRoot',settings.rootId,'text','class="ltr mono" placeholder="192.0.2.10"'))}</div>
      <label class="nm-check"><input id="nmNeighborOnly" type="checkbox" ${settings.neighborOnly?'checked':''}>${L('Follow CDP/LLDP neighbors only (ranges are allowed boundaries, not scan targets)','فقط دنبال کردن همسایه‌ها (رنج‌ها محدوده مجاز هستند، نه هدف اسکن)')}</label>
      <p class="nm-muted">${L('Up to 4096 addresses and 500 devices. Neighbors outside these boundaries appear as unverified nodes.','حداکثر ۴۰۹۶ آدرس و ۵۰۰ تجهیز. همسایه‌های خارج از این محدوده فقط به‌عنوان تجهیز بررسی‌نشده نمایش داده می‌شوند.')}</p></section>
      <section class="panel"><h3>03 · ${L('Readable snapshots and configuration exports','فایل خوانای اطلاعات و کانفیگ')}</h3><label class="nm-check"><input id="nmSaveConfig" type="checkbox" ${settings.saveConfig?'checked':''}>${L('Save a configuration export with every manual collection','همراه هر دریافت دستی، خروجی کانفیگ هم ذخیره شود')}</label>
      <p>${L('The latest 20 snapshots are kept as JSON files. Config exports mask secrets and need those secrets for a complete restore.','۲۰ برداشت آخر به‌صورت فایل JSON نگهداری می‌شوند. سکرت‌ها در خروجی کانفیگ پوشانده می‌شوند؛ بازیابی کامل به واردکردن آن‌ها نیاز دارد.')}</p><code class="ltr">${esc(settings.archivePath||'backups/network-map/')}</code></section>
      <div class="nm-actions"><button class="btn primary" type="submit">${L('Save settings','ذخیره تنظیمات')}</button><span class="nm-muted">${L('Saving does not start a scan.','ذخیره تنظیمات، پایش را شروع نمی‌کند.')}</span></div></form>`;
    listen('#nmImportInventory','click',async()=>{
      const {items}=await request('/api/inventory');const el=page.querySelector('#nmTargets'),lines=el.value.split('\n').filter(Boolean),ips=new Set(lines.map(s=>s.split('|')[0].trim()));
      for(const h of items||[])if(h.companyId===company&&/switch|router|سوئیچ|سوییچ|روتر/i.test(h.type||'')&&!ips.has(h.ip)){lines.push(`${h.ip} | ${/mikrotik/i.test(h.vendor||'')?'mikrotik':'auto'} | ${h.name||h.ip}`);ips.add(h.ip);}el.value=lines.join('\n');
    });
    listen('#nmSettings','submit',async e=>{e.preventDefault();const previousRoot=settings.rootId,val=id=>page.querySelector('#'+id).value;
      const devices=val('nmTargets').split('\n').filter(s=>s.trim()).map(line=>{const [address,platform,name]=line.split('|').map(s=>s.trim());return {address,platform:platform||'auto',name:name||address};});
      await api('/settings','PUT',{devices,scopes:val('nmScopes').split(/[\n,]+/).map(s=>s.trim()).filter(Boolean),username:val('nmUsername'),password:val('nmPassword'),port:Number(val('nmSshPort')),timeout:Number(val('nmTimeout')),concurrency:Number(val('nmConcurrency')),rootId:val('nmRoot'),neighborOnly:page.querySelector('#nmNeighborOnly').checked,saveConfig:page.querySelector('#nmSaveConfig').checked});
      page.querySelector('#nmPassword').value='';await load();
      if(settings.rootId!==previousRoot){trace=null;ipTrace=null;traceSequence++;impactResult=null;selected='';selectedLink='';selectedPort='';highlightLinks.clear();highlightNodes.clear();}
      tab='map';render();toast(L('Connection settings saved.','تنظیمات اتصال ذخیره شد.'));
    });
  }
  async function startScan(deviceId){await api('/scan','POST',deviceId?{deviceId}:{});const s=await api('/state');job=s.job;jobBanner();scheduleJob();}
  function scheduleJob(){
    clearTimeout(poll);if(job?.status!=='running'||!active())return;const token=generation;
    poll=setTimeout(async()=>{try{if(!active()||token!==generation)return;const data=await api('/state');if(token!==generation)return;job=data.job;jobBanner();if(job?.status==='running')scheduleJob();else{topology=data.topology;trace=null;ipTrace=null;traceSequence++;highlightLinks.clear();highlightNodes.clear();if(tab==='map')render();}}catch(e){toast(e.message);}},1500);
  }
  async function refreshHealth(){const token=generation,data=await api('/health','POST',{});if(token!==generation||!active())return;topology=data.topology;if(tab==='map'){drawGraph();renderDetail();}}
  function scheduleMonitor(){clearTimeout(timer);if(!monitor||!active())return;timer=setTimeout(async()=>{if(!active()){monitor=false;return;}try{if(job?.status!=='running')await refreshHealth();}catch(e){toast(e.message);}scheduleMonitor();},30000);}
  function renderSpaceLookup(){
    page.querySelector('#nmBody').innerHTML=`<section class="panel" id="nmSpaceLookup">
      <h3>${L('Find an IP in assigned address spaces','جست‌وجوی IP در Spaceهای مجاز')}</h3>
      <p class="nm-notice" id="nmSpaceNotice">${L('Limited access: Company topology, switch MAC tables and paths are not shared. Only saved inventory in your assigned address spaces is available.','دسترسی محدود: نقشهٔ شرکت، جدول MAC سوئیچ‌ها و مسیرها در دسترس شما نیستند. فقط فهرست ثبت‌شده در Spaceهای مجاز نمایش داده می‌شود.')}</p>
      <form id="nmSpaceForm" class="nm-settings"><div class="nm-form-grid">
        ${field(L('Address space / routing domain','فضای آدرس / دامنهٔ مسیریابی'),`<select id="nmSpaceFilter" translate="no"><option value="">${L('All assigned spaces','همهٔ Spaceهای مجاز')}</option>${spaceScope.spaces.map(s=>`<option value="${esc(s.id)}">${esc(s.name)} · ${esc(s.cidr)} · ${esc(s.routingDomainName||s.routingDomainId||L('Unknown','نامشخص'))}</option>`).join('')}</select>`)}
        ${field('IPv4',input('nmSpaceIp','','text','class="ltr mono" autocomplete="off" required maxlength="15"'))}
      </div><div class="nm-actions"><button class="btn primary" id="nmSpaceSubmit" type="submit">${L('Find saved IP','یافتن IP ثبت‌شده')}</button><button class="btn" id="nmSpaceClear" type="button">${L('Clear','پاک کردن')}</button></div></form>
      <p id="nmSpaceStatus" role="status"></p><div id="nmTraceResult"></div></section>`;
    const form=page.querySelector('#nmSpaceForm'),button=page.querySelector('#nmSpaceSubmit'),status=page.querySelector('#nmSpaceStatus');
    const clear=()=>{traceSequence++;ipTrace=null;trace=null;status.textContent='';button.disabled=false;renderTrace();};
    listen('#nmSpaceIp','input',clear);listen('#nmSpaceFilter','change',clear);
    listen('#nmSpaceClear','click',()=>{form.reset();clear();});
    listen('#nmSpaceForm','submit',async e=>{
      e.preventDefault();clear();const token=generation,sequence=++traceSequence;
      const owns=()=>token===generation&&sequence===traceSequence&&active()&&form.isConnected;
      const query=new URLSearchParams({ip:page.querySelector('#nmSpaceIp').value.trim(),spaceId:page.querySelector('#nmSpaceFilter').value});
      button.disabled=true;status.textContent=L('Searching saved inventory…','در حال جست‌وجوی اطلاعات ثبت‌شده…');
      try{const result=await api('/trace-ip?'+query);if(!owns())return;ipTrace=result;renderTrace();status.textContent='';}
      catch(error){if(owns())status.textContent=error.message;}
      finally{if(owns())button.disabled=false;}
    });
  }
  function renderMap(){
    if(spaceScope)return renderSpaceLookup();
    const conflicts=(topology.manualLinkChecks||[]).filter(c=>c.conflictingLinkIds.length).length;
    page.querySelector('#nmBody').innerHTML=`${canEdit?`<div class="nm-toolbar"><button id="nmScan" class="btn primary" ${hasPassword?'':'disabled'}>${L('Create / refresh map','ایجاد / به‌روزرسانی نقشه')}</button><button id="nmReset" class="btn" ${!topology.nodes.length||job?.status==='running'?'disabled':''}>${L('Delete current map','حذف نقشه فعلی')}</button><button id="nmManualNodes" class="btn">＋ ${L('Manual devices','تجهیزات دستی')}</button><button id="nmManualLinks" class="btn">${L('Manual links','لینک‌های دستی')}</button><button id="nmHealth" class="btn">${L('Check reachability','بررسی اتصال تجهیزات')}</button><label class="nm-check"><input id="nmMonitor" type="checkbox" ${monitor?'checked':''}>${L('Reachability every 30s','بررسی اتصال هر ۳۰ ثانیه')}</label></div>
      <p class="nm-muted">${L('Port and MAC tables update only when you explicitly refresh the map or device. Reachability checks use ICMP / TCP only.','اطلاعات پورت و MAC فقط با رفرش دستی نقشه یا دستگاه به‌روزرسانی می‌شود. پایش اتصال فقط ICMP / TCP را بررسی می‌کند.')}</p>`:`<p class="nm-notice" id="nmReadOnly">${L('Read-only Company / branch map · saved data only. Editing and device collection require an administrator.','نقشهٔ خواندنی شرکت / شعبه · فقط اطلاعات ذخیره‌شده. ویرایش و دریافت اطلاعات از تجهیزات نیازمند مدیر است.')}</p>`}
      ${canEdit&&conflicts?`<button id="nmReviewConflicts" class="btn nm-notice">${L('Review differing cable records','بررسی ثبت‌های متفاوت کابل')} (${conflicts})</button>`:''}
      <form id="nmTraceForm" class="nm-search"><span>⌕</span><select id="nmTraceKind" aria-label="${L('Search type','نوع جست‌وجو')}"><option value="mac">MAC</option><option value="ip">IPv4</option></select><input id="nmMac" class="ltr mono" list="nmSuggestions" autocomplete="off" placeholder="${L('Enter a MAC or IPv4 address','MAC یا آدرس IPv4 را وارد کنید')}"><datalist id="nmSuggestions"></datalist><button class="btn primary" type="submit">${L('Trace saved data','ردیابی اطلاعات ذخیره‌شده')}</button>${canEdit?`<button id="nmAddMac" class="btn" type="button">＋ ${L('Register MAC','ثبت MAC')}</button>`:''}<button id="nmClearTrace" class="btn" type="button">${L('Clear','پاک کردن')}</button></form>
      <div id="nmTraceResult"></div><div class="nm-map-grid"><section class="panel nm-map-panel"><div class="nm-map-tools"><input id="nmFindDevice" placeholder="${L('Find a device…','یافتن تجهیز…')}" aria-label="${L('Find a device','یافتن تجهیز')}">${canEdit?`<label class="btn nm-file">${L('Floor plan image','تصویر پس‌زمینه')}<input type="file" id="nmBackground" accept="image/png,image/jpeg,image/webp"></label>`:''}${canEdit?`<button id="nmRemoveBackground" class="btn sm">${L('Remove image','حذف تصویر')}</button>`:''}${canEdit?`<button id="nmSaveLayout" class="btn sm">${L('Save positions','ذخیره چیدمان')}</button>`:''}<button id="nmZoomOut" class="btn sm" aria-label="Zoom out">−</button><button id="nmZoomIn" class="btn sm" aria-label="Zoom in">＋</button><button id="nmFit" class="btn sm">${L('Fit','نمای کامل')}</button></div>
      <div class="nm-canvas"><svg id="nmGraph" viewBox="0 0 2000 1200" role="img" aria-label="${L('Network topology','نقشه اتصالات شبکه')}"></svg>${topology.nodes.length?'':`<div class="nm-empty-overlay"><b>${L('Your network starts here','نقشه شبکه از اینجا شروع می‌شود')}</b><p>${canEdit?L('Add manual devices and cables, or configure automatic discovery.','تجهیزات و لینک‌های دستی اضافه کنید یا تنظیمات کشف خودکار را انجام دهید.'):L('No saved map is available for this Company.','نقشهٔ ذخیره‌شده‌ای برای این شرکت موجود نیست.')}</p></div>`}</div>
      <div class="nm-legend">${[['online',L('Collected','اطلاعات دریافت‌شده')],['unreachable',L('No response','بدون پاسخ')],['partial',L('Incomplete / login issue','ناقص / خطای ورود')],['unknown',L('Unknown / stale','نامشخص / قدیمی')]].map(([s,l])=>`<span><i class="nm-dot ${s}"></i>${l}</span>`).join('')}<span>━ ${L('Port up','پورت متصل')}</span><span>┄ ${L('Unverified link','لینک تاییدنشده')}</span></div>
      <div id="nmImpact" class="nm-impact"></div></section><aside id="nmDetail" class="panel nm-detail"></aside></div>
      <dialog id="nmNodeDialog" class="nm-dialog nm-manual-dialog"></dialog><dialog id="nmMacDialog" class="nm-dialog"></dialog><dialog id="nmManualDialog" class="nm-dialog nm-manual-dialog"></dialog>`;
    listen('#nmManualNodes','click',()=>manualNodeDialog());
    listen('#nmManualLinks','click',()=>manualLinkDialog());
    listen('#nmReviewConflicts','click',()=>manualLinkDialog());
    listen('#nmScan','click',()=>startScan());listen('#nmHealth','click',refreshHealth);
    listen('#nmReset','click',async e=>{
      if(!window.confirm(L('Delete the current map and its layout? Saved files, MAC registry and connection settings are kept. No devices will be contacted.','نقشه فعلی و چیدمان آن حذف شود؟ فایل‌های قبلی، ثبت MAC و تنظیمات اتصال حفظ می‌شوند. هیچ ارتباطی با تجهیزات برقرار نمی‌شود.')))return;
      e.currentTarget.disabled=true;const token=generation;monitor=false;clearTimeout(timer);
      try{
        const data=await api('/reset','POST',{confirm:true});if(token!==generation||!active())return;
        generation++;clearTimeout(poll);topology=data.topology;layout=data.layout;job=null;trace=null;ipTrace=null;traceSequence++;impactResult=null;selected='';selectedLink='';selectedPort='';highlightLinks.clear();highlightNodes.clear();zoom=1;render();
        toast(L('Map deleted. Select Create map to start again.','نقشه حذف شد. برای شروع مجدد ایجاد نقشه را بزنید.'));
      }catch(error){if(token===generation&&active())render();throw error;}
    });
    listen('#nmMonitor','change',e=>{monitor=e.target.checked;scheduleMonitor();});
    listen('#nmTraceForm','submit',async e=>{e.preventDefault();const query=page.querySelector('#nmMac').value.trim();
      if(page.querySelector('#nmTraceKind').value==='mac'){ipTrace=null;return showMacTrace(query);}
      const token=generation,sequence=++traceSequence;trace=null;ipTrace=null;highlightLinks.clear();highlightNodes.clear();renderTrace();drawGraph();
      const result=await api('/trace-ip?ip='+encodeURIComponent(query));if(token!==generation||sequence!==traceSequence||!active())return;
      ipTrace=result;impactResult=null;selected='';selectedLink='';selectedPort='';
      highlightLinks=new Set(result.matches.flatMap(m=>m.trace.paths.flatMap(p=>p.links||[])));
      highlightNodes=new Set(result.matches.flatMap(m=>m.trace.observations.map(o=>o.nodeId)));renderTrace();drawGraph();renderDetail();});
    listen('#nmTraceKind','change',()=>{traceSequence++;trace=null;ipTrace=null;highlightLinks.clear();highlightNodes.clear();renderTrace();drawGraph();});
    listen('#nmMac','input',updateSuggestions);listen('#nmAddMac','click',()=>macDialog(page.querySelector('#nmTraceKind').value==='ip'?'':page.querySelector('#nmMac').value));
    listen('#nmClearTrace','click',()=>{traceSequence++;trace=null;ipTrace=null;highlightNodes.clear();highlightLinks.clear();page.querySelector('#nmMac').value='';renderTrace();drawGraph();});
    listen('#nmSaveLayout','click',async()=>{await api('/layout','PUT',layout);toast(L('Map positions saved.','چیدمان نقشه ذخیره شد.'));});
    listen('#nmRemoveBackground','click',async()=>{layout.background='';await api('/layout','PUT',layout);drawGraph();});
    listen('#nmBackground','change',async e=>{const file=e.target.files?.[0];if(!file)return;if(file.size>3*1024*1024)throw new Error(L('Maximum image size is 3 MB.','حداکثر اندازه تصویر ۳ مگابایت است.'));
      const image=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});const next={...layout,background:image};await api('/layout','PUT',next);layout=next;drawGraph();});
    listen('#nmZoomIn','click',()=>{zoom=Math.min(2.5,zoom+.25);drawGraph();});listen('#nmZoomOut','click',()=>{zoom=Math.max(.5,zoom-.25);drawGraph();});listen('#nmFit','click',()=>{zoom=1;drawGraph();});
    listen('#nmFindDevice','input',e=>{const q=e.target.value.toLowerCase();page.querySelectorAll('.nm-node').forEach(el=>{const n=topology.nodes.find(n=>n.id===el.dataset.id);el.classList.toggle('nm-dim',!!q&&![n.name,n.address].some(s=>String(s).toLowerCase().includes(q)));});});
    updateSuggestions();drawGraph();renderDetail();renderTrace();
  }
  const manualKinds=['router','firewall','switch','unmanaged-switch','ap','radio','server','pc','camera','printer','other'];
  const kindLabel=k=>({router:L('Router','روتر'),firewall:L('Firewall','فایروال'),switch:L('Managed switch','سوئیچ مدیریتی'),'unmanaged-switch':L('Unmanaged switch','سوئیچ غیرمدیریتی'),ap:L('Access point','اکسس پوینت'),radio:L('Radio','رادیو'),server:L('Server','سرور'),pc:L('Computer','کامپیوتر'),camera:L('Camera','دوربین'),printer:L('Printer','پرینتر'),other:L('Other','سایر')})[k]||k;
  const collectedNode=n=>n.origin!=='manual'&&!n.id.startsWith('peer:')&&Number.isFinite(Date.parse(n.collectedAt));
  const reviewLabel=status=>({reviewed:L('Saved serial matches the reviewed record','سریال ذخیره‌شده با رکورد بازبینی‌شده یکسان است'),'serial-changed':L('Serial changed — review required; cable comparison stopped','سریال تغییر کرده — بازبینی لازم است؛ مقایسه کابل متوقف شد'),unreviewed:L('Serial not reviewed — cable comparison stopped','سریال بازبینی نشده — مقایسه کابل متوقف شد'),'serial-unavailable':L('Saved serial unavailable — cable comparison stopped','سریال ذخیره‌شده ناموجود — مقایسه کابل متوقف شد'),absent:L('Associated device absent — cable comparison stopped','تجهیز مرتبط غایب — مقایسه کابل متوقف شد'),ambiguous:L('Ambiguous association — cable comparison stopped','ارتباط مبهم — مقایسه کابل متوقف شد')})[status]||status;
  function associationHtml(id,manual={}){
    if(!id)return `<p>${L('No association. Name or IP equality never associates devices automatically.','بدون ارتباط؛ برابری نام یا IP تجهیزات را خودکار مرتبط نمی‌کند.')}</p>`;
    const target=topology.nodes.find(n=>n.id===id&&collectedNode(n));
    const review=associationReview({...manual,discoveredNodeId:id,associationSerial:manual.discoveredNodeId===id?manual.associationSerial:''},topology);
    return `<div class="nm-reconcile"><b>${L('Explicit device association','ارتباط صریح هویت تجهیز')}</b><p>${esc(target?.name||L('Collected device absent','تجهیز کشف‌شده غایب است'))} · <span dir="ltr">${esc(target?.address||id)}</span></p><small>${L('Saved device ID','شناسه تجهیز ذخیره‌شده')}: ${esc(id)}</small>${target?`<small>${esc(statusLabel(status(target)))} · ${L('Collected','دریافت اطلاعات')}: ${esc(when(target.collectedAt))}${stale(target)?' · '+L('Old observation','مشاهدهٔ قدیمی'):''}</small>`:`<p>${L('Association retained; cable comparison is unavailable until this identity returns.','ارتباط حفظ شده؛ تا بازگشت این هویت، مقایسه کابل در دسترس نیست.')}</p>`}<section data-association-state="${esc(review.status)}"><b>${esc(reviewLabel(review.status))}</b><p>${L('Previously reviewed serial','سریال بازبینی‌شدهٔ قبلی')}: <code>${esc(review.reviewedSerial||'—')}</code></p><p>${L('Current saved serial','سریال فعلی ذخیره‌شده')}: <code>${esc(review.observedSerial||'—')}</code></p><small>${L('Serials are saved observations, not live verification. Missing or unchanged serials cannot prove physical hardware identity.','سریال‌ها مشاهدات ذخیره‌شده‌اند، نه تأیید زنده. سریال ناموجود یا یکسان، هویت فیزیکی سخت‌افزار را اثبات نمی‌کند.')}</small></section><p>${L('Used for cable comparison only. Both records and their layout remain separate; this is not live verification or a MAC path.','فقط برای مقایسه کابل؛ هر دو رکورد و چیدمان آن‌ها جدا حفظ می‌شوند. تأیید زنده یا مسیر MAC نیست.')}</p></div>`;
  }
  function manualNodeDialog(editId=''){
    if(!canEdit)return;
    const d=page.querySelector('#nmNodeDialog'),items=topology.manualNodes||[],n=items.find(n=>n.id===editId),revision=topology.manualRevision||0;
    const targets=topology.nodes.filter(collectedNode),association=n?.discoveredNodeId||'';
    d.innerHTML=`<form id="nmNodeForm"><h3>${L('Manual devices','تجهیزات دستی')}</h3><p class="nm-muted">${L('No credentials or management IP required. These devices are documented, not monitored.','بدون رمز یا IP مدیریتی؛ این تجهیزات فقط مستندسازی می‌شوند.')}</p><div class="nm-form-grid">
      ${field(L('Name','نام'),input('nmNodeName',n?.name,'text','required maxlength="160"'))}
      ${field(L('Type','نوع تجهیز'),`<select id="nmNodeKind">${manualKinds.map(k=>`<option value="${k}" ${k===(n?.deviceKind||'unmanaged-switch')?'selected':''}>${esc(kindLabel(k))}</option>`).join('')}</select>`)}
      ${field(L('IP — optional','IP — اختیاری'),input('nmNodeAddress',n?.address,'text','maxlength="64"'))}
      ${field(L('Model — optional','مدل — اختیاری'),input('nmNodeModel',n?.model,'text','maxlength="160"'))}
      ${field(L('Location / rack — optional','محل / رک — اختیاری'),input('nmNodeLocation',n?.location,'text','maxlength="160"'))}
      ${field(L('Notes — optional','توضیحات — اختیاری'),input('nmNodeNotes',n?.notes,'text','maxlength="500"'))}
      ${field(L('Port names — one per line (optional)','نام پورت‌ها — هر خط یک پورت (اختیاری)'),`<textarea id="nmNodePorts" rows="5" maxlength="21000" dir="ltr" placeholder="Port 1&#10;Port 2&#10;SFP1">${esc((n?.portNames||[]).join('\n'))}</textarea>`)}
      <p class="nm-muted">${L('Documented ports only; cable records remain intact when port names change.','پورت‌های مستندشده؛ با تغییر نام پورت‌ها، کابل‌های ثبت‌شده حذف نمی‌شوند.')}</p>
      ${field(L('Associate with saved discovery — optional','ارتباط با Discovery ذخیره‌شده — اختیاری'),`<select id="nmNodeAssociation"><option value="">${L('No association / remove association','بدون ارتباط / حذف ارتباط')}</option>${association&&!targets.some(t=>t.id===association)?`<option value="${esc(association)}" selected>${L('Absent','غایب')} · ${esc(association)}</option>`:''}${targets.map(t=>`<option value="${esc(t.id)}" ${t.id===association?'selected':''}>${esc(t.name)} · ${esc(t.address||t.id)}</option>`).join('')}</select>`)}</div>
      <div id="nmAssociationPreview" aria-live="polite">${associationHtml(association,n)}</div>
      <label id="nmSerialReviewLabel" hidden><input type="checkbox" id="nmSerialReview"> ${L('I reviewed the current saved serial; use it for this association.','سریال فعلی ذخیره‌شده را بازبینی کردم؛ برای این ارتباط استفاده شود.')}</label>
      <div class="nm-actions"><button class="btn primary" type="submit">${L('Save device','ذخیره تجهیز')}</button><button class="btn" type="button" id="nmNodeReload">${L('Reload saved devices','بارگذاری مجدد تجهیزات')}</button><button class="btn" type="button" id="nmNodeNew">${L('New device','تجهیز جدید')}</button><button class="btn" type="button" id="nmNodeClose">${L('Close','بستن')}</button></div></form>
      <p role="alert" id="nmNodeError"></p><div class="nm-manual-list">${items.map(x=>`<article class="panel"><b>${esc(x.name)}</b><p>${esc(kindLabel(x.deviceKind))} · ${esc(x.address||'—')}</p><div class="nm-actions"><button class="btn sm" data-node-edit="${esc(x.id)}">${L('Edit','ویرایش')}</button><button class="btn sm" data-node-delete="${esc(x.id)}">${L('Delete','حذف')}</button></div></article>`).join('')}</div>`;
    const token=generation,c=company;
    const accept=data=>{if(token!==generation||company!==c||!active())return false;topology=data.topology;trace=null;ipTrace=null;traceSequence++;impactResult=null;selected='';selectedLink='';highlightLinks.clear();highlightNodes.clear();d.close();render();return true;};
    listen('#nmNodeClose','click',()=>d.close());listen('#nmNodeNew','click',()=>manualNodeDialog());
    const updateReview=()=>{const id=d.querySelector('#nmNodeAssociation').value,target=topology.nodes.find(t=>t.id===id&&collectedNode(t));
      d.querySelector('#nmAssociationPreview').innerHTML=associationHtml(id,n);
      const checkbox=d.querySelector('#nmSerialReview');checkbox.checked=false;
      checkbox.disabled=!id||!savedSerial(target)||id!==association||associationReview(n||{},topology).status==='reviewed';
      d.querySelector('#nmSerialReviewLabel').hidden=checkbox.disabled;
    };
    updateReview();listen('#nmNodeAssociation','change',updateReview);
    listen('#nmNodeReload','click',async()=>{const data=await api('/state');if(accept(data))manualNodeDialog(editId);});
    listen('#nmNodeForm','submit',async e=>{e.preventDefault();const v=id=>d.querySelector('#'+id).value;try{
      const discoveredNodeId=v('nmNodeAssociation');
      const reReview=d.querySelector('#nmSerialReview').checked;
      const reviewedSerial=(discoveredNodeId!==association||reReview)?savedSerial(targets.find(t=>t.id===discoveredNodeId)):'';
      if((discoveredNodeId!==association||reReview)&&!window.confirm(L('Save this association and the displayed serial review? Only saved cable comparisons change, not discovery or forwarding evidence.','ارتباط و بازبینی سریال نمایش‌داده‌شده ذخیره شود؟ فقط مقایسه کابل ذخیره‌شده تغییر می‌کند، نه Discovery یا شواهد عبور ترافیک.')))return;
      const data=await api('/manual-nodes'+(n?'/'+n.id.slice(12):''),n?'PUT':'POST',{revision,name:v('nmNodeName'),deviceKind:v('nmNodeKind'),address:v('nmNodeAddress'),model:v('nmNodeModel'),notes:v('nmNodeNotes'),location:v('nmNodeLocation'),discoveredNodeId,...(reviewedSerial?{reviewedSerial}:{}),portNames:v('nmNodePorts').split(/\r?\n/).map(s=>s.trim()).filter(Boolean)});
      if(accept(data)){selected=data.id;renderDetail();drawGraph();manualNodeDialog();}
    }catch(error){if(token===generation&&active())d.querySelector('#nmNodeError').textContent=error.message;}});
    d.querySelectorAll('[data-node-edit]').forEach(b=>b.addEventListener('click',()=>manualNodeDialog(b.dataset.nodeEdit)));
    d.querySelectorAll('[data-node-delete]').forEach(b=>b.addEventListener('click',async()=>{if(!window.confirm(L('Delete this manual device and its manual cables?','این تجهیز دستی و کابل‌های دستی آن حذف شوند؟')))return;try{const data=await api('/manual-nodes/'+b.dataset.nodeDelete.slice(12),'DELETE',{revision});if(accept(data))manualNodeDialog();}catch(e){if(token===generation&&active())d.querySelector('#nmNodeError').textContent=e.message;}}));
    if(!d.open)d.showModal();
  }
  function renderDemo(){
    const sample=[
      ['fw','Firewall','firewall',460,70,'192.0.2.1'],
      ['core','Core switch','switch',460,190,'192.0.2.2'],
      ['access','Access switch','switch',210,320,'192.0.2.3'],
      ['unmanaged','Unmanaged switch','unmanaged-switch',710,320,''],
      ['server','File server','server',85,470,'192.0.2.10'],
      ['ap','Wi-Fi AP','ap',335,470,'192.0.2.20'],
      ['pc','Office PC','pc',585,470,'192.0.2.30'],
      ['cam','IP camera','camera',835,470,'192.0.2.40']
    ];
    const cables=[['fw','core','LAN1','Gi1/0/1'],['core','access','Gi1/0/2','Gi1/0/24'],['core','unmanaged','Gi1/0/3','Port 1'],['access','server','Gi1/0/5','eth0'],['access','ap','Gi1/0/6','LAN'],['unmanaged','pc','Port 2','eth0'],['unmanaged','cam','Port 3','LAN']];
    const byId=Object.fromEntries(sample.map(n=>[n[0],n]));
    page.querySelector('#nmBody').innerHTML=`<section class="panel"><h3>${L('Example: mixed office network','نمونه: شبکه ترکیبی یک دفتر')}</h3><p class="nm-notice">${L('Illustrative data only. No device connection, scan or company-data changes.','داده کاملاً نمونه؛ بدون اتصال، اسکن یا تغییر اطلاعات شرکت.')}</p><div class="nm-map-grid"><section class="panel"><svg viewBox="0 0 920 540" width="100%" role="img" aria-label="Example network topology">
      ${cables.map(([a,b,p,q])=>{const x=byId[a],y=byId[b];return `<g><line x1="${x[3]}" y1="${x[4]+32}" x2="${y[3]}" y2="${y[4]-32}" class="nm-link unknown"/><title>${esc(p+' ↔ '+q)}</title></g>`;}).join('')}
      ${sample.map(([id,name,k,x,y,ip])=>`<g class="nm-node unknown" data-demo-node="${id}" tabindex="0" role="button" aria-label="${esc(name)}" transform="translate(${x},${y})"><rect class="nm-node-body" x="-80" y="-32" width="160" height="64" rx="10"/><text class="nm-node-name" y="-5">${esc(name)}</text><text class="nm-node-ip" y="15">${esc(ip||kindLabel(k))}</text></g>`).join('')}</svg></section><aside class="panel" id="nmDemoDetail"><h4>${L('Select any device','یک تجهیز را انتخاب کنید')}</h4><p>${L('See its type, address and cable endpoints.','نوع، آدرس و دو سر کابل را ببینید.')}</p></aside></div>${canEdit?`<button id="nmDemoManual" class="btn primary">${L('Build your own manual map','ساخت نقشه دستی خودتان')}</button>`:''}</section>`;
    const show=id=>{const n=byId[id];page.querySelector('#nmDemoDetail').innerHTML=`<h3>${esc(n[1])}</h3><p>${esc(kindLabel(n[2]))} · ${esc(n[5]||'—')}</p><p>${L('Example connections','اتصالات نمونه')}</p>${cables.filter(c=>c[0]===id||c[1]===id).map(([a,b,p,q])=>`<p>${esc(byId[a][1]+' '+p+' ↔ '+byId[b][1]+' '+q)}</p>`).join('')}`;};
    page.querySelectorAll('[data-demo-node]').forEach(el=>{el.addEventListener('click',()=>show(el.dataset.demoNode));el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();show(el.dataset.demoNode);}});});
    listen('#nmDemoManual','click',()=>{tab='map';render();manualNodeDialog();});
  }
  const endpointName=id=>topology.nodes.find(n=>n.id===id)?.name||L('Absent endpoint','تجهیز غایب')+' · '+id;
  function manualCheckHtml(id){
    const check=topology.manualLinkChecks?.find(c=>c.manualId===id);
    if(!check)return '';
    const candidates=[...topology.links,...(topology.manualLinks||[])];
    const describe=key=>{
      const l=candidates.find(l=>l.id===key);if(!l)return '';
      const origin=l.origin==='manual'?L('Manual record · unverified','ثبت دستی · تأییدنشده'):L('Saved discovery','Discovery ذخیره‌شده')+' · '+l.protocol+' · '+when(l.observedAt)+(l.confidence==='stale'?' · '+L('Old observation','مشاهدهٔ قدیمی'):'');
      return `<li><span>${esc(endpointName(l.source))} (${esc(l.sourcePort||'?')}) ↔ ${esc(endpointName(l.target))} (${esc(l.targetPort||'?')})</span><small>${esc(origin)}</small></li>`;
    };
    return `<section class="nm-reconcile" data-reconcile-id="${esc(id)}">${check.missingNodeIds.length?`<p>${L('Endpoint absent; record retained','تجهیز غایب؛ رکورد حفظ شده')}</p>`:''}
      ${check.associations?.length?`<p>${L('Comparison uses explicit device associations:','مقایسه بر اساس ارتباط صریح تجهیزات:')} ${check.associations.map(a=>esc(endpointName(a.manualId))+' → '+esc(endpointName(a.discoveredId))).join(' · ')}</p>`:''}
      ${check.unavailableAssociationIds?.length?`<p>${L('Associated identity unavailable; no cable comparison.','هویت مرتبط در دسترس نیست؛ مقایسه کابل انجام نمی‌شود.')}</p>${(topology.associationChecks||[]).filter(r=>check.associations?.some(a=>a.manualId===r.manualId)&&r.status!=='reviewed').map(r=>`<p>${esc(reviewLabel(r.status))}</p>`).join('')}`:''}
      ${check.matchingLinkIds.length?`<p>${L('Same pair in saved discovery; not a new verification.','همان دو سر در Discovery ذخیره‌شده؛ تأیید جدید نیست.')}</p><ul>${check.matchingLinkIds.map(describe).join('')}</ul>`:''}
      ${check.conflictingLinkIds.length?`<p class="nm-notice"><b>${L('Different recorded peer on the same port','مقصد ثبت‌شدهٔ متفاوت برای همان پورت')}</b></p><ul>${check.conflictingLinkIds.map(describe).join('')}</ul><p>${L('Review the records and their dates. Nothing is merged or deleted automatically; this does not establish a live fault.','ثبت‌ها و تاریخ آن‌ها را بررسی کنید. ادغام یا حذف خودکار انجام نمی‌شود؛ این اختلاف، خرابی زنده را ثابت نمی‌کند.')}</p><button class="btn sm" data-manual-review="${esc(id)}">${L('Highlight these records','برجسته کردن این ثبت‌ها')}</button>`:''}
    </section>`;
  }
  function wireManualReview(container,dialog){
    container.querySelectorAll('[data-manual-review]').forEach(button=>button.addEventListener('click',()=>{
      const id=button.dataset.manualReview,check=topology.manualLinkChecks?.find(c=>c.manualId===id);if(!check)return;
      const keys=new Set([id,...check.matchingLinkIds,...check.conflictingLinkIds]);
      // A matched manual record is represented by its discovered cable on the drawing.
      for(const l of topology.links)if(l.manualRecordIds?.some(key=>keys.has(key)))keys.add(l.id);
      const visible=topology.links.filter(l=>keys.has(l.id));
      selectedLink=visible.find(l=>l.id===id||check.matchingLinkIds.includes(l.id))?.id||visible[0]?.id||'';
      selected='';selectedPort='';impactResult=null;trace=null;ipTrace=null;traceSequence++;
      highlightLinks=new Set(visible.map(l=>l.id));highlightNodes=new Set(visible.flatMap(l=>[l.source,l.target]));
      if(dialog?.open)dialog.close();renderTrace();renderDetail();drawGraph();
    }));
  }
  function manualLinkDialog(editId=''){
    if(!canEdit)return;
    const dialog=page.querySelector('#nmManualDialog'),items=topology.manualLinks||[],link=items.find(l=>l.id===editId),revision=topology.manualRevision||0;
    const sourceId=link?.source||(topology.nodes.some(n=>n.id===selected)?selected:topology.nodes[0]?.id);
    const targetId=link?.target||topology.nodes.find(n=>n.id!==sourceId)?.id;
    const endpoint=id=>topology.nodes.find(n=>n.id===id)?.name||L('Absent endpoint','تجهیز غایب')+' · '+id;
    const options=value=>`${value&&!topology.nodes.some(n=>n.id===value)?`<option value="${esc(value)}">${esc(endpoint(value))}</option>`:''}${topology.nodes.map(n=>`<option value="${esc(n.id)}" ${n.id===value?'selected':''}>${esc(n.name||n.id)} · ${esc(n.address||'')}</option>`).join('')}`;
    dialog.innerHTML=`<form id="nmManualForm"><h3>${L(link?'Edit manual link':'Record a manual link',link?'ویرایش لینک دستی':'ثبت لینک دستی')}</h3><p class="nm-muted">${L('Record a cable between existing map devices. This does not contact devices or confirm a live connection.','کابل بین تجهیزات موجود در نقشه را ثبت کنید. این کار با تجهیزات تماس نمی‌گیرد و اتصال زنده را تأیید نمی‌کند.')}</p><div class="nm-form-grid">
      ${field(L('Source device','تجهیز مبدأ'),`<select id="nmManualSource" required>${options(sourceId)}</select>`)}
      ${field(L('Source port','پورت مبدأ'),input('nmManualSourcePort',link?.sourcePort||'','text','required maxlength="80" list="nmSourcePorts"')+'<datalist id="nmSourcePorts"></datalist>')}
      ${field(L('Target device','تجهیز مقصد'),`<select id="nmManualTarget" required>${options(targetId)}</select>`)}
      ${field(L('Target port','پورت مقصد'),input('nmManualTargetPort',link?.targetPort||'','text','required maxlength="80" list="nmTargetPorts"')+'<datalist id="nmTargetPorts"></datalist>')}
      ${field(L('Label — optional','عنوان — اختیاری'),input('nmManualLabel',link?.label||'','text','maxlength="160"'))}</div>
      <div class="nm-actions"><button class="btn primary" id="nmManualSave" type="submit" ${topology.nodes.length<2?'disabled':''}>${L('Save manual link','ذخیره لینک دستی')}</button><button class="btn" id="nmManualReload" type="button">${L('Reload saved links','بارگذاری مجدد لینک‌ها')}</button><button class="btn" id="nmManualClose" type="button">${L('Close','بستن')}</button>${link?`<button class="btn" id="nmManualNew" type="button">${L('New link','لینک جدید')}</button>`:''}</div>
      <p class="nm-muted">${L('Records survive refresh and missing endpoints. Delete current map clears manual links too; saved snapshots remain unchanged.','رکوردها پس از رفرش و غیبت تجهیز حفظ می‌شوند. حذف نقشهٔ فعلی، لینک‌های دستی را هم پاک می‌کند؛ فایل‌های ذخیره‌شده تغییر نمی‌کنند.')}</p></form>
      <p id="nmManualError" role="alert"></p><div class="nm-manual-list">${items.map(l=>`<article class="panel" data-manual-id="${esc(l.id)}"><b>${esc(l.label||L('Manual cable','کابل دستی'))}</b><p>${esc(endpoint(l.source))} (${esc(l.sourcePort)}) ↔ ${esc(endpoint(l.target))} (${esc(l.targetPort)})</p><small>${L('Manual · unverified','دستی · تأییدنشده')}</small>${manualCheckHtml(l.id)}<div class="nm-actions"><button class="btn sm" data-manual-edit="${esc(l.id)}">${L('Edit','ویرایش')}</button><button class="btn sm" data-manual-delete="${esc(l.id)}">${L('Delete','حذف')}</button></div></article>`).join('')}</div>`;
    const token=generation,companyAtOpen=company;
    const accept=data=>{if(token!==generation||company!==companyAtOpen||!active())return false;
      topology=data.topology;trace=null;ipTrace=null;traceSequence++;impactResult=null;selectedLink='';highlightLinks.clear();highlightNodes.clear();return true;};
    listen('#nmManualReload','click',async()=>{const data=await api('/state');if(accept(data)){dialog.close();render();manualLinkDialog(editId);}});
    const suggestPorts=(side)=>{
      const node=topology.nodes.find(n=>n.id===dialog.querySelector('#nmManual'+side).value);
      const connected=topology.links.filter(l=>l.source===node?.id||l.target===node?.id).map(l=>l.source===node.id?l.sourcePort:l.targetPort);
      const ports=[...new Set([...(node?.portNames||[]),...(node?.ports||[]).map(p=>p.name),...connected].filter(Boolean))];
      dialog.querySelector('#nm'+side+'Ports').innerHTML=ports.map(p=>`<option value="${esc(p)}"></option>`).join('');
    };
    const validateEndpoints=()=>{
      const source=dialog.querySelector('#nmManualSource'),target=dialog.querySelector('#nmManualTarget');
      target.setCustomValidity(source.value&&source.value===target.value?L('Select two different devices.','دو تجهیز متفاوت انتخاب کنید.'): '');
    };
    for(const side of ['Source','Target']){
      const select=dialog.querySelector('#nmManual'+side);let previous=select.value;
      suggestPorts(side);
      listen('#nmManual'+side,'change',()=>{
        if(select.value!==previous){dialog.querySelector('#nmManual'+side+'Port').value='';previous=select.value;}
        suggestPorts(side);validateEndpoints();
      });
    }
    validateEndpoints();
    listen('#nmManualClose','click',()=>dialog.close());listen('#nmManualNew','click',()=>manualLinkDialog());
    listen('#nmManualForm','submit',async e=>{e.preventDefault();const val=id=>page.querySelector(id).value;
      const body={revision,source:val('#nmManualSource'),target:val('#nmManualTarget'),sourcePort:val('#nmManualSourcePort'),targetPort:val('#nmManualTargetPort'),label:val('#nmManualLabel')};
      let data;try{data=await api('/manual-links'+(link?'/'+link.id.slice(7):''),link?'PUT':'POST',body);}
      catch(error){if(token===generation&&active())dialog.querySelector('#nmManualError').textContent=error.message;throw error;}
      if(accept(data)){dialog.close();render();toast(L('Manual link saved; connection remains unverified.','لینک دستی ذخیره شد؛ اتصال همچنان تأییدنشده است.'));}});
    dialog.querySelectorAll('[data-manual-edit]').forEach(b=>b.addEventListener('click',()=>manualLinkDialog(b.dataset.manualEdit)));
    dialog.querySelectorAll('[data-manual-delete]').forEach(b=>b.addEventListener('click',async()=>{try{
      if(!window.confirm(L('Delete only this manual link record? Devices and saved observations are kept.','فقط این رکورد لینک دستی حذف شود؟ تجهیزات و شواهد ذخیره‌شده حفظ می‌شوند.')))return;
      const data=await api('/manual-links/'+b.dataset.manualDelete.slice(7),'DELETE',{revision});
      if(accept(data)){dialog.close();render();manualLinkDialog();}
    }catch(error){toast(error.message);}}));
    wireManualReview(dialog,dialog);
    if(!dialog.open)dialog.showModal();
  }
  function updateSuggestions(){const el=page.querySelector('#nmSuggestions');if(!el)return;const q=(page.querySelector('#nmMac').value||'').replace(/[.:-]/g,'').toLowerCase();const saved=new Map(records.map(r=>[r.mac,r]));for(const n of topology.nodes)for(const m of n.macs||[])if(!saved.has(m.mac))saved.set(m.mac,{mac:m.mac,name:n.name});el.innerHTML=[...saved.values()].filter(r=>r.mac.replaceAll(':','').includes(q)||String(r.name).toLowerCase().includes(q)).slice(0,40).map(r=>`<option value="${esc(r.mac)}">${esc(r.name||r.mac)}</option>`).join('');}
  function positions(){
    const root=settings.rootId||topology.nodes[0]?.id,levels=new Map(),queue=root?[root]:[];if(root)levels.set(root,0);
    while(queue.length){const id=queue.shift();for(const l of topology.links){const next=l.source===id?l.target:l.target===id?l.source:null;if(next&&!levels.has(next)){levels.set(next,levels.get(id)+1);queue.push(next);}}}
    const buckets=new Map();for(const n of topology.nodes){const level=Math.min(levels.get(n.id)??4,6);if(!buckets.has(level))buckets.set(level,[]);buckets.get(level).push(n);}
    const result={};for(const [level,nodes] of buckets)nodes.forEach((n,i)=>{result[n.id]=layout.positions[n.id]||{x:180+level*255,y:120+i*(960/Math.max(nodes.length,1))};});return result;
  }
  function drawGraph(){
    const svg=page.querySelector('#nmGraph');if(!svg)return;const pos=positions();svg.style.width=`${100*zoom}%`;svg.style.height=`${100*zoom}%`;
    svg.innerHTML=`${layout.background?`<image href="${esc(layout.background)}" width="2000" height="1200" preserveAspectRatio="xMidYMid meet" opacity="0.4"/>`:''}<g class="nm-links">${topology.links.map(l=>{const a=pos[l.source],b=pos[l.target];if(!a||!b)return '';const unavailable=[l.source,l.target].some(id=>status(topology.nodes.find(n=>n.id===id)||{})==='unreachable');return `<g data-link="${esc(l.id)}" tabindex="0" role="button" aria-label="${esc(l.sourcePort+' ↔ '+l.targetPort)}"><line class="nm-link ${unavailable?'unknown':esc(l.state)} ${highlightLinks.has(l.id)?'nm-highlight':''}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/><line class="nm-link-hit" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/><title>${esc(l.sourcePort+' ↔ '+l.targetPort+' · '+l.protocol+' · '+when(l.observedAt))}</title><text class="nm-port-label" x="${a.x*.7+b.x*.3}" y="${a.y*.7+b.y*.3-12}">${esc(l.sourceBundle?.name||l.sourcePort)}</text><text class="nm-port-label" x="${a.x*.3+b.x*.7}" y="${a.y*.3+b.y*.7-12}">${esc(l.targetBundle?.name||l.targetPort||'?')}</text></g>`;}).join('')}</g>
      ${topology.nodes.map(n=>{const p=pos[n.id],s=status(n),hasHighlight=highlightNodes.has(n.id);return `<g class="nm-node ${esc(s)} ${hasHighlight?'nm-selected':''} ${selected===n.id?'nm-current':''}" data-id="${esc(n.id)}" transform="translate(${p.x},${p.y})" tabindex="0" role="button" aria-label="${esc(n.name+' '+statusLabel(s))}"><rect class="nm-node-body" x="-104" y="-45" width="208" height="90" rx="14"/><rect class="nm-node-light" x="-91" y="-25" width="5" height="50" rx="2"/>${n.origin==='manual'?`<text class="nm-node-ip" y="-18">${esc(kindLabel(n.deviceKind))}</text>`:`<g class="nm-switch-icon">${Array.from({length:8},(_,i)=>`<rect x="${-70+i*17}" y="-27" width="11" height="9" rx="1"/>`).join('')}</g>`}<text class="nm-node-name" y="7">${esc((n.name||n.address).slice(0,24))}</text><text class="nm-node-ip" y="28">${esc(n.address)}${n.id===settings.rootId?' ★':''}</text>${stale(n)?'<circle class="nm-stale-dot" cx="91" cy="-30" r="5"/>':''}<title>${esc(statusLabel(s)+' · '+when(n.collectedAt))}</title></g>`;}).join('')}`;
    svg.querySelectorAll('.nm-node').forEach(el=>{
      let moved=false,start,origin;el.addEventListener('pointerdown',e=>{if(e.button!==0)return;start={x:e.clientX,y:e.clientY};origin=pos[el.dataset.id];moved=false;el.setPointerCapture(e.pointerId);});
      el.addEventListener('pointermove',e=>{if(!start||!canEdit)return;const rect=svg.getBoundingClientRect(),dx=(e.clientX-start.x)*2000/rect.width,dy=(e.clientY-start.y)*1200/rect.height;if(Math.abs(dx)+Math.abs(dy)>5)moved=true;if(!moved)return;
        const p={x:Math.max(110,Math.min(1890,origin.x+dx)),y:Math.max(50,Math.min(1150,origin.y+dy))};layout.positions[el.dataset.id]=p;el.setAttribute('transform',`translate(${p.x},${p.y})`);});
      el.addEventListener('pointerup',()=>{if(!start)return;start=null;if(moved){drawGraph();return;}selected=el.dataset.id;selectedLink='';selectedPort='';highlightLinks.clear();highlightNodes.clear();renderDetail();drawGraph();});
      el.addEventListener('keydown',e=>{if(e.key==='Enter'){selected=el.dataset.id;selectedLink='';selectedPort='';highlightLinks.clear();highlightNodes.clear();renderDetail();drawGraph();}});
    });
    svg.querySelectorAll('[data-link]').forEach(el=>{const choose=()=>{selectedLink=el.dataset.link;selected='';selectedPort='';impactResult=null;highlightNodes.clear();highlightLinks=new Set([selectedLink]);renderDetail();drawGraph();};el.addEventListener('click',choose);el.addEventListener('keydown',e=>{if(e.key==='Enter')choose();});});renderImpact();
  }
  function renderImpact(){const el=page.querySelector('#nmImpact');if(!el)return;el.innerHTML=impactResult?`<b>${L('Estimated impact of removal','برآورد اثر قطع مسیر / تجهیز')}</b><p>${!settings.rootId?L('Select the root switch in settings.','سوئیچ مرکزی را در تنظیمات مشخص کنید.'):impactResult.affected.length?impactResult.affected.map(id=>esc(topology.nodes.find(n=>n.id===id)?.name||id)).join('، '):L('An alternate physical route is present, or this link is outside the root component.','مسیر فیزیکی جایگزین وجود دارد یا این لینک در بخش متصل به سوئیچ مرکزی نیست.')}</p><small>${L('Topology estimate only. VLAN, STP, LAG and routing behavior are not verified.','این برآورد بر اساس اتصالات فیزیکی است؛ رفتار VLAN، STP، LAG و مسیریابی تأیید نشده است.')}</small>`:'';}
  function renderDetail(){
    const el=page.querySelector('#nmDetail');if(!el)return;
    const link=topology.links.find(l=>l.id===selectedLink);
    if(link){
      const a=topology.nodes.find(n=>n.id===link.source),b=topology.nodes.find(n=>n.id===link.target);
      const bundleHtml=bundle=>bundle?`<div class="nm-bundle" data-bundle="${esc(bundle.name)}"><p><b>${esc(bundle.name)} · ${esc(bundle.protocol)} (${esc(bundle.flags)})</b></p>
        <p>${L('Members reported up','اعضای گزارش‌شده فعال')}: ${bundle.members.filter(m=>['bundled','delay-lacp'].includes(m.state)).length}/${bundle.members.length} · ${esc(pathState(bundle.state))}</p>
        <p class="nm-muted">${esc(when(bundle.observedAt))}${bundle.fresh?'':' · '+L('Old or unavailable collection','اطلاعات قدیمی یا ناموجود')}</p>
        ${bundle.members.map(m=>`<div class="nm-bundle-member" data-member-state="${esc(m.state)}"><code>${esc(m.port)} (${esc(m.flags)})</code> — ${esc(memberLabel(m.state))}</div>`).join('')}</div>`:'';
      el.innerHTML='<h3>'+L('Connection details','جزئیات ارتباط')+'</h3>'+[[a,link.sourcePort,link.sourceBundle,link.sourceEvidence],[b,link.targetPort,link.targetBundle,link.targetEvidence]].map(([n,p,bundle,evidence],i)=>`<section class="panel nm-link-endpoint" data-endpoint="${i===0?'source':'target'}"><b>${esc(n?.name||'—')}</b><div class="ltr">${esc(n?.address||'')} · ${esc(p||'?')}</div>
        <p>${L('Interface carrier','اتصال فیزیکی پورت')}: ${esc(evidence?.physicalState||'unknown')} · ${L('Path','مسیر')}: ${esc(pathState(evidence?.state))}</p>
        ${bundleHtml(bundle)}<button class="btn sm" id="nmLinkDevice${i}">${L('Open device','نمایش تجهیز')}</button></section>`).join('')+`<p class="nm-link-state" data-state="${esc(link.state)}">${esc(pathState(link.state))} · ${esc(link.protocol)} · ${esc(when(link.observedAt))}</p>${link.origin==='manual'?`<p class="nm-notice">${L('Manually recorded cable · connection not verified','کابل ثبت‌شدهٔ دستی · اتصال تأیید نشده')} · ${esc(link.label||'')}</p>${canEdit?`<button class="btn sm" id="nmManualEditSelected">${L('Edit manual link','ویرایش لینک دستی')}</button>`:''}`:link.manualRecordIds?.length?`<p>${L('A separate manual record also exists.','رکورد دستی جداگانه نیز وجود دارد.')}</p>`:''}<small>${L('Saved observations, not a live forwarding test. Bundle members are independent at each end; unknown remote cable pairs are not inferred.','شواهد ذخیره‌شده‌اند، نه تست زندهٔ عبور ترافیک. اعضای تجمیع در هر سمت مستقل‌اند؛ جفت کابل‌های نامشخص حدس زده نمی‌شود.')}</small><button id="nmLinkImpact" class="btn sm">${L('Outage impact','اثر قطعی')}</button>`;
      el.insertAdjacentHTML('beforeend',(link.origin==='manual'?[link.id]:(link.manualRecordIds||[])).map(manualCheckHtml).join(''));
      wireManualReview(el);
      [a,b].forEach((n,i)=>listen('#nmLinkDevice'+i,'click',()=>{selected=n?.id||'';selectedLink='';highlightLinks.clear();renderDetail();drawGraph();}));
      listen('#nmManualEditSelected','click',()=>manualLinkDialog(link.id));
      listen('#nmLinkImpact','click',async()=>{impactResult=await api('/impact?linkId='+encodeURIComponent(link.id));highlightNodes=new Set(impactResult.affected);drawGraph();});
      return;
    }
    const n=topology.nodes.find(n=>n.id===selected);
    if(!n){el.innerHTML=`<div class="nm-detail-placeholder"><div>◇</div><h3>${L('Device 360','نمای کامل تجهیز')}</h3><p>${L('Select a switch to see ports, capabilities and connection tools.','یک سوئیچ را انتخاب کنید تا پورت‌ها، قابلیت‌ها و ابزار اتصال نمایش داده شود.')}</p></div>`;return;}
    if(n.origin==='manual'){
      const cables=topology.links.filter(l=>l.source===n.id||l.target===n.id);
      const localPort=l=>l.source===n.id?l.sourcePort:l.targetPort;
      const ports=[...new Set([...(n.portNames||[]),...cables.map(localPort)])];
      const portGrid=ports.map(p=>{const assigned=cables.filter(l=>localPort(l)===p);return `<button class="nm-observation" data-recorded-port="${esc(p)}"><b dir="ltr">${esc(p)}</b><span>${assigned.length?L('Cable recorded','کابل ثبت شده'):L('No cable recorded','بدون کابل ثبت‌شده')}</span><small>${assigned.length?assigned.map(l=>esc(topology.nodes.find(x=>x.id===(l.source===n.id?l.target:l.source))?.name||'—')).join(' / '):L('Not a live link state','وضعیت زنده نیست')}</small></button>`;}).join('');
      el.innerHTML=`<div class="nm-detail-head"><div><h3>${esc(n.name)}</h3><code>${esc(n.address||'—')}</code></div></div><p class="nm-notice">${L('Manual record; not a live observation.','ثبت دستی؛ وضعیت زنده نیست.')}</p><dl class="nm-facts"><div><dt>${L('Type','نوع')}</dt><dd>${esc(kindLabel(n.deviceKind))}</dd></div><div><dt>${L('Model','مدل')}</dt><dd>${esc(n.model||'—')}</dd></div><div><dt>${L('Location / rack','محل / رک')}</dt><dd>${esc(n.location||'—')}</dd></div><div><dt>${L('Notes','توضیحات')}</dt><dd>${esc(n.notes||'—')}</dd></div></dl>${canEdit?`<button id="nmEditManualNode" class="btn">${L('Edit manual device','ویرایش تجهیز دستی')}</button>`:''}${canEdit?`<button id="nmManualNodeAddLink" class="btn" ${topology.nodes.length<2?'disabled':''}>${L('Add cable','افزودن کابل')}</button>`:''}<h4>${L('Documented ports','پورت‌های مستندشده')} (${ports.length})</h4><div class="nm-manual-ports">${portGrid||`<p class="nm-muted">${L('Add port names when editing the device.','هنگام ویرایش تجهیز، نام پورت‌ها را اضافه کنید.')}</p>`}</div><h4>${L('Recorded cables','کابل‌های ثبت‌شده')} (${cables.length})</h4>
      <div class="nm-manual-ports">${cables.map(l=>{const from=l.source===n.id,peer=topology.nodes.find(p=>p.id===(from?l.target:l.source));return `<button class="nm-observation" data-manual-cable="${esc(l.id)}"><b dir="ltr">${esc(from?l.sourcePort:l.targetPort)} ↔ ${esc(from?l.targetPort:l.sourcePort)}</b><span>${esc(peer?.name||L('Absent device','تجهیز غایب'))}</span><small>${L('Recorded connection · not live evidence','اتصال ثبت‌شده؛ شواهد زنده نیست')}</small></button>`;}).join('')||`<p class="nm-muted">${L('No cables recorded for this device.','کابلی برای این تجهیز ثبت نشده است.')}</p>`}</div>`;
      listen('#nmEditManualNode','click',()=>manualNodeDialog(n.id));
      if(n.discoveredNodeId){
        const target=topology.nodes.find(t=>t.id===n.discoveredNodeId&&collectedNode(t));
        el.insertAdjacentHTML('beforeend',associationHtml(n.discoveredNodeId,n)+(target?`<button class="btn sm" id="nmOpenAssociated">${L('Open associated saved device','نمایش تجهیز ذخیره‌شدهٔ مرتبط')}</button>`:''));
        listen('#nmOpenAssociated','click',()=>{selected=target.id;selectedPort='';selectedLink='';impactResult=null;highlightLinks.clear();highlightNodes=new Set([n.id,target.id]);renderDetail();drawGraph();});
      }
      listen('#nmManualNodeAddLink','click',()=>manualLinkDialog());
      el.querySelectorAll('[data-recorded-port]').forEach(button=>button.addEventListener('click',()=>{
        const assigned=cables.filter(l=>localPort(l)===button.dataset.recordedPort);
        if(assigned.length){highlightLinks=new Set(assigned.map(l=>l.id));drawGraph();return;}
        if(!canEdit||topology.nodes.length<2)return;
        manualLinkDialog();page.querySelector('#nmManualSource').value=n.id;
        page.querySelector('#nmManualSource').dispatchEvent(new Event('change'));
        page.querySelector('#nmManualSourcePort').value=button.dataset.recordedPort;
      }));
      el.querySelectorAll('[data-manual-cable]').forEach(button=>button.addEventListener('click',()=>{
        selectedLink=button.dataset.manualCable;selected='';selectedPort='';impactResult=null;
        highlightNodes.clear();highlightLinks=new Set([selectedLink]);renderDetail();drawGraph();
      }));return;
    }
    const features={MAB:{enabled:null},SNMP:{enabled:null},PoE:{enabled:null},AAA:{enabled:null},...n.features};
    el.innerHTML=`<div class="nm-detail-head"><div><h3>${esc(n.name)}</h3><code>${esc(n.address)}</code></div><span class="nm-pill ${esc(status(n))}">${esc(statusLabel(status(n)))}</span></div><div class="nm-actions">${canEdit?`<button id="nmConnect" class="btn sm" ${n.address?'':'disabled'}>${L('Connect · SSH / MIK','اتصال · SSH / MIK')}</button>`:''}${canEdit?`<button id="nmDeviceRefresh" class="btn primary sm" ${n.id.startsWith('peer:')?'disabled':''}>${L('Refresh device','رفرش دستگاه')}</button>`:''}<button id="nmDeviceImpact" class="btn sm">${L('Outage impact','اثر قطعی')}</button></div>
      <dl class="nm-facts">${[[L('Model','مدل'),n.model],[L('OS version','سیستم عامل'),n.os],[L('Serial','سریال'),n.serial],[L('Uptime','زمان روشن بودن'),n.uptime],[L('Data collected','دریافت اطلاعات'),when(n.collectedAt)],[L('Reachability checked','بررسی اتصال'),when(n.reachabilityAt||n.checkedAt)]].map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v||'—')}</dd></div>`).join('')}</dl>
      ${stale(n)?`<div class="nm-notice">${L('These port and MAC observations are old or unavailable. Refresh this device for current data.','اطلاعات پورت و MAC قدیمی یا ناموجود است؛ برای وضعیت فعلی دستگاه را رفرش کنید.')}</div>`:''}
      <div class="nm-capabilities">${Object.entries(features).map(([key,f])=>`<article class="${f.enabled===true?'enabled':f.enabled===false?'disabled':'unknown'}" title="${esc((f.source||'')+' · '+L('Supported: ','پشتیبانی: ')+(f.supported||'unknown'))}"><b>${esc(key)}</b><span>${f.enabled===true?L('Enabled','فعال'):f.enabled===false?L('Not configured','تنظیم نشده'):L('Unknown','نامشخص')}</span></article>`).join('')}</div>
      <div class="nm-port-head"><h4>${L('Switch ports','پورت‌های سوئیچ')}</h4><span>${(n.ports||[]).filter(p=>p.status==='up').length} / ${(n.ports||[]).length} ${L('up','متصل')}</span></div>
      <div class="nm-port-grid" dir="ltr">${(n.ports||[]).map(p=>`<button class="nm-port ${esc(p.status)} ${selectedPort===p.name?'chosen':''}" data-port="${esc(p.name)}" title="${esc(p.name+' · '+p.status+' · '+p.mode+' · VLAN '+(p.vlan||'?'))}"><span>${esc(p.name.replace(/^[A-Za-z-]+/,''))}</span><small>${p.mode==='trunk'?'T':p.mode==='access'?'A':'?'}</small></button>`).join('')||`<p>${L('No port data collected.','اطلاعات پورت دریافت نشده است.')}</p>`}</div><div id="nmPortDetail"></div>`;
    const associated=(topology.manualNodes||[]).filter(m=>m.discoveredNodeId===n.id);
    if(associated.length){
      el.insertAdjacentHTML('beforeend',`<h4>${L('Associated manual records','رکوردهای دستی مرتبط')}</h4>${associated.map(m=>`<button class="btn sm" data-associated-manual="${esc(m.id)}">${esc(m.name)} · ${canEdit?L('Review / edit association','بررسی / ویرایش ارتباط'):L('View manual record','نمایش رکورد دستی')}</button>`).join('')}`);
      el.querySelectorAll('[data-associated-manual]').forEach(b=>b.addEventListener('click',()=>{if(canEdit)manualNodeDialog(b.dataset.associatedManual);else{selected=b.dataset.associatedManual;selectedPort='';selectedLink='';renderDetail();drawGraph();}}));
    }
    listen('#nmConnect','click',e=>openToolMenu(e,n.address,[{type:'SSH',port:settings.port},{type:'MIK',port:8291}],{}));
    listen('#nmDeviceRefresh','click',()=>startScan(n.id));
    listen('#nmDeviceImpact','click',async()=>{impactResult=await api('/impact?nodeId='+encodeURIComponent(n.id));highlightNodes=new Set(impactResult.affected);highlightLinks.clear();drawGraph();});
    el.querySelectorAll('[data-port]').forEach(b=>b.addEventListener('click',()=>{
      selectedPort=b.dataset.port;impactResult=null;traceSequence++;trace=null;ipTrace=null;
      const {links}=savedPortEvidence(topology,n.id,selectedPort);
      highlightLinks=new Set(links.map(l=>l.id));highlightNodes=new Set([n.id,...links.flatMap(l=>[l.source,l.target])]);
      renderTrace();renderDetail();drawGraph();
    }));
    const p=n.ports?.find(p=>p.name===selectedPort);if(p)renderPortDetail(n,p);
  }
  function renderPortDetail(n,p){
    const el=page.querySelector('#nmPortDetail'),{links,macs}=savedPortEvidence(topology,n.id,p.name);
    const labels={name:L('Port','پورت'),description:L('Description','توضیحات'),status:L('Saved carrier state','وضعیت اتصال ذخیره‌شده'),mode:L('Mode','حالت'),vlan:'VLAN',duplex:'Duplex',speed:L('Speed','سرعت'),media:L('Media','رسانه'),adminMode:L('Administrative mode','حالت تنظیم‌شده'),nativeVlan:'Native VLAN',allowedVlans:L('Allowed VLANs','VLANهای مجاز'),bundle:L('Bundle','تجمیع')};
    el.innerHTML=`<h4 class="ltr" translate="no">${esc(p.name)}</h4><dl class="nm-facts">${Object.entries(p).map(([k,v])=>`<div><dt>${esc(labels[k]||k)}</dt><dd><bdi translate="no">${esc(v===null||v===undefined||v===''?'—':v)}</bdi></dd></div>`).join('')}</dl>
      <p class="nm-muted">${L('Data collected','دریافت اطلاعات')}: ${esc(when(n.collectedAt))} · ${stale(n)?L('Old or unavailable collection','اطلاعات قدیمی یا ناموجود'):L('Saved observations; not live','شواهد ذخیره‌شده؛ زنده نیست')}</p>
      <h4>${L('Cables on this port','کابل‌های این پورت')} (${links.length})</h4><div class="nm-manual-ports">${links.map(l=>{
        const from=l.source===n.id,peer=topology.nodes.find(other=>other.id===(from?l.target:l.source));
        return `<button type="button" class="nm-observation" data-port-link="${esc(l.id)}"><bdi translate="no">${esc(peer?.name||L('Absent device','تجهیز غایب'))}</bdi><span dir="ltr" translate="no">${esc(from?l.sourcePort:l.targetPort)} ↔ ${esc(from?l.targetPort:l.sourcePort)}</span><small>${l.origin==='manual'?L('Manually recorded; unverified','ثبت دستی؛ تأییدنشده'):esc(pathState(l.state))+' · '+esc(l.protocol||'—')}</small>${l.label?`<small translate="no">${esc(l.label)}</small>`:''}<small>${esc(when(l.observedAt))}</small></button>`;
      }).join('')||`<p class="nm-muted">${L('No cable recorded on this port.','کابلی روی این پورت ثبت نشده است.')}</p>`}</div>
      <h4>${L('Saved MAC rows on this port','ردیف‌های MAC ذخیره‌شده روی این پورت')} (${macs.length})</h4>
      <p class="nm-muted">${L('Forwarding-table rows do not prove a directly attached endpoint. Bundle-level MAC rows stay on the logical port; member cables are not inferred.','ردیف جدول MAC اثبات اتصال مستقیم دستگاه نیست. MAC تجمیع روی پورت منطقی باقی می‌ماند؛ کابل عضو حدس زده نمی‌شود.')}</p>
      <div class="nm-manual-ports">${macs.map(m=>`<article class="nm-observation" data-port-mac-row><bdi translate="no">${esc(m.mac||'—')}</bdi><span translate="no">VLAN ${esc(m.vlan??'—')} · ${esc(m.kind||'—')}</span>${m.traceMac?`<button type="button" class="btn sm" data-port-mac="${esc(m.traceMac)}">${L('View saved MAC path','نمایش مسیر ذخیره‌شده MAC')}</button>`:`<small>${L('Invalid saved MAC; path unavailable','MAC ذخیره‌شده نامعتبر؛ مسیر ناموجود')}</small>`}</article>`).join('')||`<p class="nm-muted">${L('No MAC rows collected for this port; this does not prove that no device is connected.','ردیف MAC برای این پورت دریافت نشده؛ این به معنی نبود دستگاه متصل نیست.')}</p>`}</div>
      <p class="nm-muted">${L('A = access · T = trunk · ? = unknown. Green = up, gray = down, amber = administratively disabled.','A = اکسس · T = ترانک · ? = نامشخص. سبز = متصل، خاکستری = بدون لینک، نارنجی = خاموش مدیریتی.')}</p>`;
    el.querySelectorAll('[data-port-link]').forEach(b=>b.addEventListener('click',()=>{
      selectedLink=b.dataset.portLink;selected='';selectedPort='';impactResult=null;highlightNodes.clear();highlightLinks=new Set([selectedLink]);renderDetail();drawGraph();
    }));
    el.querySelectorAll('[data-port-mac]').forEach(b=>b.addEventListener('click',()=>showMacTrace(b.dataset.portMac).catch(error=>toast(error.message))));
  }
  async function showMacTrace(mac){
    const token=generation,sequence=++traceSequence;
    const result=await api('/trace?mac='+encodeURIComponent(mac));if(token!==generation||sequence!==traceSequence||!active())return;
    trace=result;highlightLinks=new Set(trace.paths.flatMap(p=>p.links||[]));highlightNodes=new Set(trace.observations.map(o=>o.nodeId));impactResult=null;
    selected=trace.candidates.length===1?trace.candidates[0].nodeId:'';selectedPort=trace.candidates.length===1?trace.candidates[0].port:'';
    drawGraph();renderTrace();renderDetail();
  }
  function ipTraceHtml(){
    if(!ipTrace)return '';
    const label=({'not-found':L('No saved IP record','رکورد IP یافت نشد'),'missing-mac':L('No valid saved MAC','MAC معتبر ثبت نشده'),ambiguous:L('Multiple or incomplete matches','چند نتیجه یا اطلاعات ناقص'),'inventory-match':L('Inventory match','تطبیق با فهرست تجهیزات')})[ipTrace.resolution];
    return `<section class="panel nm-ip-result"><h3 class="ltr">${esc(ipTrace.ip)}</h3><b>${esc(label)} · ${L('Uncertain','نامطمئن')}</b><p>${ipTrace.topologyAccess===false?L('Saved inventory in your assigned address spaces only; this is not live ARP or a switch path.','فقط فهرست ثبت‌شده در Spaceهای مجاز شما؛ این اطلاعات مشاهدهٔ زندهٔ ARP یا مسیر سوئیچ نیست.'):L('Saved inventory assignments are not live ARP observations. Choose a MAC to inspect its saved switch evidence; equal MACs do not select a routing domain.','این تخصیص ثبت‌شده در فهرست تجهیزات است، نه مشاهده زنده ARP. برای دیدن اطلاعات ذخیره‌شده سوئیچ، یک MAC را انتخاب کنید؛ MAC یکسان، دامنهٔ مسیریابی را مشخص نمی‌کند.')}</p>
      ${ipTrace.truncated?`<p class="nm-notice">${L('Only the first 100 records are shown. Results are incomplete.','فقط ۱۰۰ رکورد نخست نمایش داده می‌شود؛ نتیجه کامل نیست.')}</p>`:''}
      <div class="nm-trace-observations">${ipTrace.records.map(r=>`<article class="nm-observation nm-ip-record" data-company-id="${esc(r.companyId||'')}" data-space-id="${esc(r.spaceId)}" data-domain-id="${esc(r.routingDomainId||'')}"><b translate="no" dir="auto">${esc(r.name||r.hostId)}</b><code translate="no">${esc(r.mac||'—')}</code><span>${L('Company / branch','شرکت / شعبه')}: <bdi translate="no" data-ip-context="company">${esc(r.companyName||r.companyId||L('Unknown','نامشخص'))}</bdi></span><span>${L('Address space','فضای آدرس')}: <bdi translate="no" data-ip-context="space">${esc(r.spaceName||r.spaceId)}</bdi> · <bdi translate="no" data-ip-context="cidr">${esc(r.cidr||'—')}</bdi></span><span>${L('Routing domain / VRF','دامنه مسیریابی / VRF')}: <bdi translate="no" data-ip-context="domain">${esc(r.routingDomainName||r.routingDomainId||L('Unknown','نامشخص'))}</bdi></span><small>${esc(r.source)} · ${L('Inventory updated','ویرایش رکورد')}: ${esc(when(r.recordUpdatedAt))}</small><small>${L('IP/MAC observation: not collected','مشاهده IP/MAC: دریافت نشده')}</small></article>`).join('')}</div>
      <div class="nm-actions">${ipTrace.matches.map(m=>`<button class="btn" type="button" data-ip-mac="${esc(m.mac)}">${L('View saved MAC path','نمایش مسیر ذخیره‌شده MAC')} · <span class="ltr mono">${esc(m.mac)}</span></button>`).join('')}</div></section>`;
  }
  function bindIpMatches(el){el.querySelectorAll('[data-ip-mac]').forEach(b=>b.addEventListener('click',()=>showMacTrace(b.dataset.ipMac).catch(e=>toast(e.message))));}
  function pathStatusHtml(observation){
    if(!observation.candidate)return '';
    const path=trace.paths.find(p=>p.nodeId===observation.nodeId&&p.port===observation.port);
    let status,label;
    if(!settings.rootId){status='root-unset';label=L('Select a root switch in connection settings to calculate a saved path.','برای محاسبه مسیر ذخیره‌شده، سوئیچ ریشه را در تنظیمات اتصال مشخص کنید.');}
    else if(!topology.nodes.some(n=>n.id===settings.rootId)){status='root-unavailable';label=L('The selected root switch is absent from the saved map. A path cannot be determined.','سوئیچ ریشه انتخاب‌شده در نقشه ذخیره‌شده موجود نیست؛ مسیر قابل تعیین نیست.');}
    else if(!Array.isArray(path?.links)){status='no-path';label=L('No saved path from the root switch. The port observation is retained; this does not confirm a live outage.','مسیر ذخیره‌شده‌ای از سوئیچ ریشه یافت نشد؛ مشاهده پورت حفظ شده و قطعی زنده تأیید نشده است.');}
    else if(path.links.length===0){status='at-root';label=L('Observed on the root switch; no inter-switch links are needed.','مشاهده روی سوئیچ ریشه است؛ مسیر بین‌سوئیچی ندارد.');}
    else return '';
    return `<small class="nm-path-status" data-path-status="${status}">${esc(label)}</small>`;
  }
  function renderTrace(){
    const el=page.querySelector('#nmTraceResult');if(!el)return;if(!trace){el.innerHTML=ipTraceHtml();bindIpMatches(el);return;}
    el.innerHTML=ipTraceHtml()+`<section class="panel nm-trace-result"><div class="nm-detail-head"><b class="ltr mono">${esc(trace.mac)}</b><span>${esc(trace.record?.name||L('Not registered','ثبت نشده'))}</span>${canEdit?`<button id="nmTraceRegister" class="btn sm">${trace.record?L('Edit record','ویرایش اطلاعات'):L('+ Register','+ ثبت')}</button>`:''}</div><p>${L('Manufacturer','سازنده')}: ${esc(trace.vendor.name|| (trace.vendor.kind==='locally-administered'?L('Private / randomized MAC','MAC خصوصی / تصادفی'):L('Unknown','نامشخص')))} <small class="nm-muted">${L('OUI identifies the interface manufacturer, not the exact device model.','OUI سازنده رابط را نشان می‌دهد؛ مدل دقیق تجهیز از آن مشخص نمی‌شود.')}</small></p>
      ${trace.observations.length?`<div class="nm-trace-observations">${trace.observations.map(o=>`<button class="nm-observation ${o.candidate?'candidate':''}" data-trace-node="${esc(o.nodeId)}" data-trace-port="${esc(o.port)}"><b>${esc(o.nodeName)} · ${esc(o.port)}</b><span>VLAN ${esc(o.vlan||'?')} · ${o.candidate?L('Possible endpoint','محل احتمالی تجهیز'):L('Transit / uplink','مسیر عبور / بالادست')}</span><small>${esc(o.source)} · ${esc(when(o.observedAt))}${o.stale?' · '+L('stale','قدیمی'):''}</small>${pathStatusHtml(o)}</button>`).join('')}</div>`:`<p>${L('No observation in saved MAC tables. Refresh the relevant devices to collect new data.','در جدول‌های ذخیره‌شده دیده نشده؛ برای دریافت اطلاعات جدید، تجهیزات مربوط را رفرش کنید.')}</p>`}
      <small class="nm-muted">${L('Highlighted paths follow the known physical topology. Unmanaged switches, multiple VLANs or old tables can make the endpoint uncertain.','مسیر برجسته بر اساس اتصالات شناخته‌شده است؛ سوئیچ غیرمدیریتی، چند VLAN یا جدول قدیمی می‌تواند محل نهایی را نامطمئن کند.')}</small></section>`;
    bindIpMatches(el);
    listen('#nmTraceRegister','click',()=>macDialog(trace.mac,trace.record));
    el.querySelectorAll('[data-trace-node]').forEach(b=>b.addEventListener('click',()=>{selected=b.dataset.traceNode;selectedPort=b.dataset.tracePort;renderDetail();drawGraph();}));
  }
  function macDialog(mac,record){
    if(!canEdit)return;
    const d=page.querySelector('#nmMacDialog');record=record||records.find(r=>r.mac===mac)||{};
    d.innerHTML=`<form id="nmMacForm"><h3>${L('Register / complete MAC details','ثبت / تکمیل اطلاعات MAC')}</h3>${field('MAC',input('nmRecordMac',mac,'text','required class="ltr mono"'))}${field(L('Name *','نام *'),input('nmRecordName',record.name,'text','required maxlength="160"'))}${field(L('Device type — optional','نوع تجهیز — اختیاری'),`<select id="nmRecordType"><option value="">—</option>${types.map(t=>`<option value="${esc(t.id)}" ${record.deviceTypeId===t.id||record.type===t.name?'selected':''}>${esc(t.name)}</option>`).join('')}</select>`)}${field(L('Owner — optional','مالک — اختیاری'),input('nmRecordOwner',record.owner))}${field(L('Notes — optional','توضیحات — اختیاری'),`<textarea id="nmRecordNotes">${esc(record.notes||'')}</textarea>`)}<p class="nm-muted">${L('Inventory registration only. This does not enable MAB or change access permissions.','این ثبت فقط در فهرست تجهیزات است؛ MAB یا مجوز دسترسی را فعال نمی‌کند.')}</p><div class="nm-actions"><button class="btn primary" type="submit">${L('Save','ثبت')}</button><button id="nmCloseMac" class="btn" type="button">${L('Close','بستن')}</button></div></form>`;
    d.showModal();listen('#nmCloseMac','click',()=>d.close());listen('#nmMacForm','submit',async e=>{e.preventDefault();const v=id=>d.querySelector('#'+id).value;await api('/macs','POST',{mac:v('nmRecordMac'),name:v('nmRecordName'),deviceTypeId:v('nmRecordType'),owner:v('nmRecordOwner'),notes:v('nmRecordNotes')});records=(await api('/macs')).items;d.close();updateSuggestions();if(trace){trace=await api('/trace?mac='+encodeURIComponent(trace.mac));renderTrace();}toast(L('MAC record saved.','MAC ثبت شد.'));});
  }
  async function renderArchive(){const token=generation,data=await api('/snapshots');if(token!==generation||tab!=='archive'||!active())return;page.querySelector('#nmBody').innerHTML=`<section class="panel"><h3>${L('Readable network snapshots','برداشت‌های خوانای شبکه')}</h3><p class="nm-muted">${L('JSON contains topology, port/MAC observations and a redacted configuration export. The latest 20 files are retained.','فایل JSON شامل نقشه، وضعیت پورت و MAC و خروجی کانفیگ بدون سکرت است. ۲۰ فایل آخر نگهداری می‌شوند.')}</p><div class="nm-archive">${data.items.map(s=>`<article><span>${esc(when(s.createdAt))}</span><a class="btn" href="/api/network-map/snapshots/${encodeURIComponent(s.id)}/download?companyId=${encodeURIComponent(company)}">${L('Download JSON','دریافت JSON')}</a></article>`).join('')||`<div class="nm-empty">${L('No snapshots yet. Create a map to save the first one.','هنوز فایلی ذخیره نشده؛ ایجاد نقشه اولین برداشت را ذخیره می‌کند.')}</div>`}</div></section>`;}
  return {openPage};
}
