import {sectionInput,sectionKey,routeSegments} from './sections.mjs';
export function createSectionUi({E,btn,L,request}){
 const endpoint=id=>'/api/fiber-planner/routes/'+encodeURIComponent(id)+'/cable-sections';
 const label=(route,s)=>{
  const a=route.steps.findIndex(v=>v.id===s.fromStepId),b=route.steps.findIndex(v=>v.id===s.toStepId);
  return (a<0?L('Removed visit','نقطهٔ حذف‌شده'):(a+1)+'. '+route.steps[a].code)+' → '+(b<0?L('Removed visit','نقطهٔ حذف‌شده'):(b+1)+'. '+route.steps[b].code);
 };
 const staleText=()=>L('Route changed. Previous assignments are retained for review and are not drawn on maps. Review the current sections and save explicitly.','مسیر تغییر کرده است. تخصیص‌های قبلی برای بازبینی نگهداری شده‌اند و روی نقشه رسم نمی‌شوند. قطعات فعلی را بازبینی و صریحاً ذخیره کنید.');
 async function mount(host,route,canEdit,owns){
  let document;const status=E('p',{role:'status'}),body=E('div');host.append(E('h4',{text:L('Cables on selected sections','کابل‌ها روی قطعات انتخابی')}),status,body);
  async function load(){
   body.replaceChildren();status.textContent=L('Loading sections…','دریافت قطعات…');
   try{const data=await request(endpoint(route.id));if(!owns()||!host.isConnected)return;
    if(data.item.routeRevision!==route.revision)throw new Error(L('Route changed. Select the route again.','مسیر تغییر کرده؛ دوباره مسیر را انتخاب کنید.'));
    document=data.item;status.textContent=document.stale?staleText():L('Planning assignments only; no splice or optical continuity is created.','فقط تخصیص مسیر کابل؛ اتصال مفصل یا پیوستگی نوری ایجاد نمی‌کند.');
    for(const a of document.assignments)body.append(E('div',{'data-section-cable':a.cableId,class:'fp-section-summary'},E('strong',{text:a.code+' · '+a.name}),E('p',{dir:'ltr',text:a.segments.map(s=>label(route,s)).join(' / ')})));
    if(!document.assignments.length)body.append(E('p',{text:L('No partial-route cable assignments.','تخصیص کابل به بخشی از مسیر ثبت نشده است.')}));
    if(canEdit)body.append(btn(L('Edit cable sections','ویرایش قطعات کابل'),()=>edit(host,route,document,owns,load),{id:'fpSectionsEdit'}));
   }catch(e){if(owns()&&host.isConnected){status.textContent=e.message;body.append(btn(L('Retry','تلاش دوباره'),load));}}
  }await load();
 }
 function edit(host,route,document,owns,reload){
  if(!owns())return;
  const dialog=E('dialog',{class:'fp-dialog fp-sections-dialog'}),form=E('form'),error=E('p',{class:'fp-error',role:'alert'}),adjacent=routeSegments(route.steps),valid=new Set(adjacent.map(sectionKey));
  // Keep old pairs visible and invalid until explicitly removed, never silently remap.
  const chosen=new Map(document.assignments.map(a=>[a.cableId,structuredClone(a)]));let selected=chosen.keys().next().value||'',ticket=0;
  const picker=E('select',{id:'fpSectionCable','aria-label':L('Assigned cable','کابل انتخاب‌شده')}),rows=E('div',{id:'fpSectionChoices'}),summary=E('p',{id:'fpSectionCount'});
  const save=E('button',{class:'btn primary',type:'submit',text:L('Save sections','ذخیرهٔ قطعات')});
  function draw(){
   picker.replaceChildren(E('option',{value:'',text:L('Choose a cable','انتخاب کابل')}),...[...chosen.values()].map(a=>E('option',{value:a.cableId,text:a.code+' · '+a.name})));picker.value=selected;
   rows.replaceChildren();const a=chosen.get(selected);summary.textContent=L('Assigned cables: ','کابل‌های انتخاب‌شده: ')+chosen.size;
   if(!a)return;
   const chosenPairs=new Set(a.segments.map(sectionKey));
   rows.append(E('p',{text:L('Choose adjacent visits; visit numbers distinguish repeated points.','قطعات متوالی را انتخاب کنید؛ شمارهٔ ردیف، نقاط تکراری را مشخص می‌کند.')}));
   for(const s of adjacent){const input=E('input',{type:'checkbox',checked:chosenPairs.has(sectionKey(s)),'data-section-pair':sectionKey(s),onChange:e=>{
    if(e.target.checked)a.segments.push({...s});else a.segments=a.segments.filter(v=>sectionKey(v)!==sectionKey(s));
   }});rows.append(E('label',{class:'fp-confirm'},input,E('span',{dir:'ltr',text:label(route,s)})));}
   for(const s of a.segments.filter(v=>!valid.has(sectionKey(v))))rows.append(E('div',{class:'fp-section-invalid','data-invalid-section':sectionKey(s)},E('span',{text:L('No longer adjacent: ','دیگر متوالی نیست: ')+label(route,s)}),btn(L('Remove old section','حذف قطعهٔ قبلی'),()=>{a.segments=a.segments.filter(v=>sectionKey(v)!==sectionKey(s));draw();})));
   rows.append(btn(L('Remove this cable assignment','حذف تخصیص این کابل'),()=>{chosen.delete(selected);selected=chosen.keys().next().value||'';draw();},{id:'fpSectionRemoveCable'}));
  }
  picker.addEventListener('change',()=>{selected=picker.value;draw();});
  const query=E('input',{type:'search',maxLength:120,id:'fpSectionSearch',placeholder:L('Cable code or name','کد یا نام کابل')}),matches=E('div',{class:'fp-pick-list'}),searchStatus=E('p',{role:'status'});
  async function find(){
   const n=++ticket;matches.replaceChildren();searchStatus.textContent=L('Loading…','در حال دریافت…');
   try{const data=await request('/api/fiber-planner/cables?'+new URLSearchParams({companyId:route.companyId,q:query.value}));if(n!==ticket||!dialog.isConnected||!owns())return;
    const whole=new Set(route.cables.map(c=>c.id));matches.replaceChildren(...data.items.map(c=>btn(c.code+' · '+c.name+(whole.has(c.id)?L(' · whole route',' · کل مسیر'):''),()=>{
     if(!chosen.has(c.id))chosen.set(c.id,{cableId:c.id,code:c.code,name:c.name,segments:[]});selected=c.id;draw();
    },{'data-section-add-cable':c.id,disabled:whole.has(c.id)})));
    searchStatus.textContent=data.hasMore?L('First 200 matches; narrow search.','۲۰۰ نتیجهٔ اول؛ جست‌وجو را محدود کنید.'):L('Whole-route cables already occupy every section. Several cables may share a section.','کابلِ کل مسیر همهٔ قطعات را پوشش می‌دهد. چند کابل می‌توانند یک قطعهٔ مشترک داشته باشند.');
   }catch(e){if(n===ticket&&dialog.isConnected&&owns())searchStatus.textContent=e.message;}
  }
  form.append(E('h3',{text:L('Cable sections · ','قطعات کابل · ')+route.code}),...(document.stale?[E('p',{class:'fp-error',text:staleText()})]:[]),
   E('p',{text:L('Save replaces only these section assignments; whole-route cables, route order, maps and core identities stay unchanged.','ذخیره فقط همین تخصیص قطعات را جایگزین می‌کند؛ کابل‌های کل مسیر، ترتیب مسیر، نقشه‌ها و هویت کورها حفظ می‌شوند.')}),
   summary,picker,rows,E('div',{class:'fp-toolbar'},query,btn(L('Find cables','جست‌وجوی کابل‌ها'),find,{id:'fpSectionFind'})),searchStatus,matches,error,
   E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  form.addEventListener('submit',async e=>{
   e.preventDefault();if(save.disabled||!owns())return;error.textContent='';
   try{
    const body=sectionInput({revision:document.revision,routeRevision:route.revision,assignments:[...chosen.values()].map(a=>({cableId:a.cableId,segments:a.segments}))});
    if(body.assignments.some(a=>a.segments.some(s=>!valid.has(sectionKey(s)))))throw new Error(L('Remove or reselect sections that are no longer adjacent.','قطعاتی را که دیگر متوالی نیستند حذف یا دوباره انتخاب کنید.'));
    save.disabled=true;await request(endpoint(route.id),{method:'PUT',body:JSON.stringify(body)});dialog.close();if(owns())await reload();
   }catch(e){if(dialog.isConnected&&owns())error.textContent=e.message;}finally{save.disabled=false;}
  });
  dialog.append(form);host.append(dialog);dialog.addEventListener('close',()=>dialog.remove());draw();dialog.showModal();find();
 }
 return {mount};
}
