import {distanceInput,locateDistance,spanKey} from './trace-distance.mjs';

export async function editDistances({E,btn,L,request,route,cable,canEdit,mount,owns}){
 const path='/api/fiber-planner/routes/'+encodeURIComponent(route.id)+'/distances/'+encodeURIComponent(cable.id);
 const dialog=E('dialog',{class:'fp-dialog fp-plant-dialog','data-distance-editor':''}),form=E('form'),status=E('p',{role:'status'}),rows=E('tbody',{}),summary=E('p',{'data-distance-total':''});
 let busy=true,doc,inputs=[];
 const active=()=>dialog.isConnected&&dialog.open&&owns();
 const label=(s,i)=>(i+1)+'. '+s.code+' · '+s.name;
 const save=E('button',{type:'submit',class:'btn primary',text:L('Save measured lengths','ذخیره طول‌های ثبت‌شده'),disabled:true,'data-distance-save':''});
 const close=btn(L('Close','بستن'),()=>{if(!busy)dialog.close();});
 const read=()=>inputs.map(({a,b,fields})=>({fromStepId:a.id,toStepId:b.id,...Object.fromEntries(Object.entries(fields).map(([k,el])=>[k,el.value.trim()===''?null:Number(el.value)]))}));
 const total=()=>{
  const vals=read().flatMap(s=>[s.startSlackM,s.lengthM,s.endSlackM]);
  const unknown=vals.filter(v=>v===null).length,known=vals.filter(v=>v!==null&&Number.isFinite(v)).reduce((a,b)=>a+b,0);
  summary.textContent=L('Recorded subtotal: ','جمع مقادیر ثبت‌شده: ')+Number(known.toFixed(3))+' m · '+L('Unknown fields: ','فیلد نامشخص: ')+unknown;
 };
 const previous=E('div',{});
 form.append(E('h3',{text:L('Measured cable length · ','طول واقعی کابل · ')+cable.code}),
  E('p',{text:L('Length excludes slack. Record slack at each end separately; enter 0 when there is none, leave unknown values blank. Values are not inferred from map geometry.','طول قطعه بدون ذخیره کابل است. ذخیره دو سر را جداگانه وارد کنید؛ اگر ندارد ۰ و اگر نامشخص است خالی بگذارید. طول از شکل نقشه محاسبه نمی‌شود.')}),
  status,previous,E('div',{style:'overflow-x:auto'},E('table',{},E('thead',{},E('tr',{},...[
   L('From → To','از ← به'),L('Length (m)','طول قطعه (متر)'),L('Start slack (m)','ذخیره ابتدای قطعه (متر)'),L('End slack (m)','ذخیره انتهای قطعه (متر)')
  ].map(text=>E('th',{text})))),rows)),summary,E('div',{class:'fp-toolbar'},...(canEdit?[save]:[]),close));
 dialog.append(form);mount.append(dialog);dialog.addEventListener('close',()=>dialog.remove());dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
 dialog.showModal();
 try{
  const data=await request(path);if(!active())return;
  doc=data.item;if(doc.routeRevision!==route.revision)throw new Error(L('Route changed. Close and select it again.','مسیر تغییر کرده است؛ دوباره آن را انتخاب کنید.'));
  const writable=canEdit&&data.canEdit;
  const old=new Map(doc.spans.map(s=>[spanKey(s.fromStepId,s.toStepId),s]));
  if(doc.stale){
   status.textContent=L('Route changed. Earlier measurements are retained below for review but are NOT used in trace. Review every field and save explicitly.','مسیر تغییر کرده؛ اندازه‌های قبلی برای بازبینی در پایین محفوظ‌اند اما در ردیابی استفاده نمی‌شوند. همه فیلدها را بررسی و صریحاً ذخیره کنید.');
   const oldLabel=id=>{const step=route.steps.find(s=>s.id===id);return step?step.code:(L('Removed occurrence ','نقطه حذف‌شده ')+id);};
   previous.append(E('details',{},E('summary',{text:L('Previous measurements (stale)','اندازه‌های قبلی (نیازمند بازبینی)')}),...doc.spans.map(s=>E('p',{text:oldLabel(s.fromStepId)+' → '+oldLabel(s.toStepId)+' : '+[s.lengthM,s.startSlackM,s.endSlackM].map(v=>v??'—').join(' / ')+' m'}))));
  }else status.textContent=L('Recording these lengths does not alter splices, drawings or the route revision.','ثبت این طول‌ها اتصال‌ها، ترسیم نقشه یا نسخه مسیر را تغییر نمی‌دهد.');
  inputs=route.steps.slice(1).map((b,i)=>{
   const a=route.steps[i],s=doc.stale?null:old.get(spanKey(a.id,b.id)),fields={};
   for(const [k,fa,en] of [['lengthM','طول قطعه','Span length'],['startSlackM','ذخیره ابتدا','Start slack'],['endSlackM','ذخیره انتها','End slack']]){
    fields[k]=E('input',{type:'number',min:k==='lengthM'?0.001:0,max:1000000,step:0.001,value:s?.[k]??'',disabled:!writable,'aria-label':L(en,fa)+' · '+a.code+' → '+b.code,'data-distance-field':k,onInput:total});
   }
   rows.append(E('tr',{'data-distance-row':i},E('td',{text:label(a,i)+' → '+label(b,i+1)}),...Object.values(fields).map(el=>E('td',{},el))));
   return {a,b,fields};
  });total();save.disabled=!writable;
 }catch(e){if(active())status.textContent=e.message;}finally{busy=false;}
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(!active()||busy||save.disabled||!doc)return;
  try{
   const body=distanceInput({revision:doc.revision,routeRevision:doc.routeRevision,spans:read()},route.steps);
   busy=true;save.disabled=true;const data=await request(path,{method:'PUT',body:JSON.stringify(body)});
   if(active()){doc=data.item;status.textContent=L('Saved; trace uses these documented lengths.','ذخیره شد؛ ردیابی از همین طول‌های ثبت‌شده استفاده می‌کند.');previous.replaceChildren();}
  }catch(e){if(active())status.textContent=e.message;}finally{busy=false;if(active())save.disabled=false;}
 });
}

// A separate optional tool inside each trace direction; use the live trace API
// again on calculation so changed measurements or revoked scope are not reused.
export function distanceLocator({E,btn,L,request,path,params,index,owns}){
 const result=E('p',{'data-distance-location':'',role:'status'}),reference=E('select',{'aria-label':L('Distance reference','مبدأ فاصله'),'data-distance-reference':''},E('option',{value:'link',text:L('From selected link endpoint','از سر انتخاب‌شده لینک')}),E('option',{value:'instrument',text:L('From OTDR instrument','از دستگاه OTDR')}));
 const distance=E('input',{type:'number',min:0,max:1000000,step:0.001,'aria-label':L('Event distance (m)','فاصله رویداد (متر)'),'data-distance-event':''});
 const launch=E('input',{type:'number',min:0,max:1000000,step:0.001,'aria-label':L('Launch lead length (m)','طول کابل لانچ (متر)'),'data-distance-launch':''});
 const launchLabel=E('label',{hidden:true},L('Launch lead (m)','کابل لانچ (متر)'),launch);
 let ticket=0;const reset=()=>{ticket++;delete result.dataset.locationStatus;result.textContent='';};
 reference.onchange=()=>{launchLabel.hidden=reference.value!=='instrument';reset();};distance.oninput=launch.oninput=reset;
 const fmt=v=>Number(v.toFixed(3))+' m';
 const locate=btn(L('Locate approximate event','یافتن تقریبی رویداد'),async()=>{
  if(!owns())return;const id=++ticket;delete result.dataset.locationStatus;
  try{
   if(distance.value===''||!distance.checkValidity()||(reference.value==='instrument'&&!launch.checkValidity()))throw new Error(L('Enter a valid distance in metres.','فاصله معتبر بر حسب متر وارد کنید.'));
   const input={origin:reference.value,distanceM:Number(distance.value),launchM:launch.value===''?null:Number(launch.value)};
   result.textContent=L('Refreshing recorded trace…','بازخوانی مسیر ثبت‌شده…');
   const trace=await request(path+'?'+new URLSearchParams(params));if(!owns()||id!==ticket)return;
   if(trace.containsSplitter)throw new Error(L('Branched splitter route: no unique OTDR location.','مسیر شاخه‌دار اسپلیتر؛ محل یکتای OTDR مشخص نیست.'));
   if(!trace.directions[index])throw new Error(L('Trace changed; reopen it.','مسیر تغییر کرده؛ دوباره ردیابی کنید.'));
   const r=locateDistance(trace.directions[index],input);
   result.dataset.locationStatus=r.status;
   const prefix=L('Approximate documented location · ','محل تقریبی طبق مستندات · ')+(r.linkDistanceM===undefined?'':L('Link distance ','فاصله لینک ')+fmt(r.linkDistanceM)+' · ');
   if(r.status==='located'){
    const location=r.kind==='slack'?L('Slack at ','ذخیره کابل در ')+r.point.code:r.kind==='span'?(r.atStart?r.from.code:r.atEnd?r.to.code:r.from.code+' → '+r.to.code+' · '+fmt(r.offsetM)+' / '+fmt(r.partLengthM)):L('Patch cord ','پچ‌کورد ')+r.code+' · '+fmt(r.offsetM);
    result.textContent=prefix+location+(r.kind==='patch-cord'?'':' · '+r.code+' / '+L('Core ','کور ')+r.core);
   }else if(r.status==='unknown-length')result.textContent=prefix+L('Insufficient recorded length/slack at ','طول یا ذخیره کافی ثبت نشده در ')+r.code+' · '+L('Known prefix ','بخش معلوم ')+fmt(r.knownM);
   else if(r.status==='unknown-launch')result.textContent=L('Launch length is unknown; link distance cannot be calculated.','طول کابل لانچ نامشخص است؛ فاصله لینک قابل محاسبه نیست.');
   else if(r.status==='before-link')result.textContent=L('Event lies before the documented link start.','رویداد پیش از شروع لینک ثبت‌شده است.');
   else result.textContent=prefix+L('Beyond recorded trace; no location inferred. Known prefix ','خارج از مسیر ثبت‌شده؛ محل استنتاج نمی‌شود. بخش معلوم ')+fmt(r.knownM);
  }catch(e){if(owns()&&id===ticket){delete result.dataset.locationStatus;result.textContent=e.message;}}
 },{'data-distance-locate':''});
 return E('details',{'data-distance-locator':''},E('summary',{text:L('Distance from origin / OTDR','فاصله از مبدأ / OTDR')}),
  E('p',{class:'fp-muted',text:L('Optional event distance only. Estimates use recorded lengths and slack; no live measurement, calibration, or fault verification.','فقط فاصله رویداد (اختیاری). تخمین از طول و ذخیره ثبت‌شده است؛ اندازه‌گیری زنده، کالیبراسیون یا تأیید خرابی نیست.')}),
  E('div',{class:'fp-toolbar'},reference,E('label',{},L('Event (m)','رویداد (متر)'),distance),launchLabel,locate),result);
}
