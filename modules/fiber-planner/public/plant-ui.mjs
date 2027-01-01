import {editDistances} from './distance-ui.mjs';
import {opticalUi} from './optical-ui.mjs';
import {pointKinds,pointStatuses,pointInput,routeInput} from './plant.mjs';
import {createSectionUi} from './sections-ui.mjs';
const faKinds=['منهول','مفصل','ODC','ODF','رک','ساختمان','نقطهٔ مسیر','تیر','داکت','ذخیرهٔ کابل','انتهای مسیر','اسپلیتر','سایر'];
export function createPlantUi({state,page,request,E,btn,L,pageRefresh,openCables,openMaps,openGeo}){
 const sections=createSectionUi({E,btn,L,request});
 let root,kind='points',companyId='',canEdit=false,sequence=0,list,detail,status,search,type,add;
 const name=k=>k==='points'?L('Points','نقاط'):L('Routes','مسیرها');
 const pointName=k=>L(k,faKinds[pointKinds.indexOf(k)]||k);
 const url=(k,id)=>'/api/fiber-planner/'+k+(id?'/'+encodeURIComponent(id):'');
 const active=()=>root?.isConnected&&state.currentModuleId==='fiber-planner';
 const message=s=>{if(active())status.textContent=s;};
 function tabs(){return E('nav',{class:'fp-toolbar','aria-label':L('Fiber sections','بخش‌های فیبر')},
  btn(L('Geographic map','نقشه جغرافیایی'),()=>openGeo(companyId)),btn(L('Maps','نقشه‌ها'),()=>openMaps(companyId),{'data-fp-tab':'maps'}),btn(L('Fibers','فیبرها'),()=>openCables(companyId)),...['points','routes'].map(k=>btn(name(k),()=>open(k,companyId),{'aria-current':kind===k?'page':'false','data-fp-tab':k})));}
 async function refresh(){
  const ticket=++sequence,owner=root,scope=companyId;
  list.replaceChildren();detail.replaceChildren();add.disabled=!canEdit||!scope;
  if(!scope){message(L('Choose an authorized company.','یک شرکت مجاز انتخاب کنید.'));return;}
  message(L('Loading…','در حال دریافت…'));
  try{
   const data=await request(url(kind)+'?'+new URLSearchParams({companyId:scope,q:search.value,...(kind==='points'?{kind:type.value}:{})}));
   if(ticket!==sequence||owner!==root||!active()||scope!==companyId)return;
   for(const item of data.items)list.append(btn(item.code+' · '+item.name,()=>select(item.id),{class:'fp-cable fp-plant-item','data-plant-id':item.id}));
   if(!data.items.length)list.append(E('p',{text:L('No matching records.','رکوردی با این مشخصات نیست.')}));
   message(data.hasMore?L('First 200 matches; narrow the search.','۲۰۰ نتیجهٔ اول؛ جست‌وجو را محدودتر کنید.'):L('Saved documentation; a shared location is not an optical connection.','اطلاعات ثبت‌شده؛ هم‌مکانی به معنی اتصال نوری نیست.'));
   return true;
  }catch(e){if(ticket===sequence&&owner===root&&active())message(e.message);}
 }
 async function select(id){
  const ticket=++sequence,owner=root,scope=companyId,k=kind;detail.replaceChildren();
  try{
   const {item}=await request(url(k,id));if(ticket!==sequence||owner!==root||!active()||scope!==companyId)return;
   detail.append(E('div',{class:'fp-toolbar'},E('h3',{text:item.code+' · '+item.name}),canEdit?btn(L('Edit','ویرایش'),()=>editor(item),{id:'fpPlantEdit'}):null,
    canEdit?btn(L('Delete','حذف'),()=>remove(item),{id:'fpPlantDelete'}):null));
   if(k==='points'){
    detail.append(E('p',{text:pointName(item.kind)+' · '+L(item.status,{'planned':'برنامه‌ریزی‌شده','as-built':'ثبت‌شده طبق اجرا',unknown:'نامعلوم'}[item.status])}),
     E('p',{text:item.location||L('Location not recorded','موقعیت ثبت نشده')}),E('h4',{text:L('Routes using this point','مسیرهای این نقطه')}));
    for(const route of item.routes)detail.append(btn(route.code+' · '+route.name,async()=>{if(await open('routes',scope))await select(route.id);},{'data-point-route':route.id}));
    detail.append(opticalUi({E,btn,L,request,pointId:item.id,pointLabel:item.code+' · '+item.name,canEdit,owns:()=>ticket===sequence&&owner===root&&active()&&scope===companyId}));
    if(!item.routes.length)detail.append(E('p',{text:L('No saved route references.','در مسیر ثبت‌شده‌ای استفاده نشده است.')}));
    detail.append(E('h4',{text:L('Maps containing this point','نقشه‌های این نقطه')}));
    for(const map of item.maps)detail.append(btn(map.code+' · '+map.name,()=>openMaps(scope,map.id),{'data-point-map':map.id}));
   }else{
    const rows=E('ol',{id:'fpSavedSteps',class:'fp-route-steps'});
    for(const s of item.steps)rows.append(E('li',{'data-step-id':s.id,'data-point-id':s.pointId},btn(s.code+' · '+s.name,async()=>{if(await open('points',scope))await select(s.pointId);}),E('span',{text:pointName(s.kind)})));
    detail.append(E('h4',{text:L('Ordered shared points','نقاط مشترک به‌ترتیب')}),rows,E('h4',{text:L('Cables documented on the whole route','کابل‌های ثبت‌شده روی کل مسیر')}));
    for(const cable of item.cables)detail.append(E('div',{'data-route-cable':cable.id,class:'fp-toolbar'},E('span',{class:'fp-route-color',style:'background:'+cable.routeColor}),cable.code+' · '+cable.name, ['SM','MM'].includes(cable.fiberType)?btn(L('Measured lengths','طول‌های ثبت‌شده'),()=>editDistances({E,btn,L,request,route:item,cable,canEdit,mount:detail,owns:()=>ticket===sequence&&owner===root&&active()&&scope===companyId}),{'data-route-distance':cable.id}):null));
    if(!item.cables.length)detail.append(E('p',{text:L('No cables assigned.','کابلی به مسیر نسبت داده نشده است.')}));
    detail.append(E('p',{class:'fp-muted',text:L('Route order and cable references do not create splices, span continuity or a live path.','ترتیب مسیر و ارجاع کابل، اتصال مفصل، پیوستگی کور یا مسیر زنده ایجاد نمی‌کند.')}));
   }
   detail.append(E('p',{class:'fp-notes',text:item.notes||L('No notes','بدون یادداشت')}));
   if(k==='routes'){const sectionHost=E('section',{id:'fpCableSections'});detail.append(sectionHost);await sections.mount(sectionHost,item,canEdit,()=>ticket===sequence&&owner===root&&active()&&scope===companyId);}
  }catch(e){if(ticket===sequence&&owner===root&&active())message(e.message);}
 }
 function dialogForm(title){
  const dialog=E('dialog',{class:'fp-dialog fp-plant-dialog'}),form=E('form'),error=E('p',{class:'fp-error',role:'alert'});
  form.append(E('h3',{text:title}));dialog.append(form);root.append(dialog);dialog.addEventListener('close',()=>dialog.remove());
  return {dialog,form,error};
 }
 function remove(item){
  const owner=root,scope=companyId,k=kind,{dialog,form,error}=dialogForm(L('Delete ','حذف ')+item.code);
  form.append(E('p',{text:L('Only this record will be deleted. Used points and routes with cables cannot be deleted.','فقط این رکورد حذف می‌شود. نقطهٔ استفاده‌شده و مسیر دارای کابل قابل حذف نیست.')}));
  const save=E('button',{type:'submit',class:'btn',text:L('Confirm delete','تأیید حذف')});
  form.append(error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  form.addEventListener('submit',async e=>{e.preventDefault();if(save.disabled)return;save.disabled=true;
   try{await request(url(k,item.id),{method:'DELETE',body:JSON.stringify({revision:item.revision})});dialog.close();if(owner===root&&active()&&scope===companyId)await refresh();}
   catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{save.disabled=false;}
  });dialog.showModal();
 }
 function editor(item=null){
  if(!canEdit||!companyId)return;
  const owner=root,scope=companyId,k=kind,{dialog,form,error}=dialogForm((item?L('Edit ','ویرایش '):L('New ','جدید: '))+name(k));
  const field=(id,label,value='',tag='input')=>{
   const el=E(tag,{id:'fpPlant'+id,value,...(tag==='input'?{type:'text'}:{})});
   form.append(E('label',{class:'field'},E('span',{text:label}),el));return el;
  };
  const code=field('Code',L('Code','کد'),item?.code||''),title=field('Name',L('Name','نام'),item?.name||'');
  code.required=title.required=true;code.maxLength=64;title.maxLength=120;
  let pointType,pointStatus,location,steps=[],chosen=new Map(),repeat,stepRows,insert;
  if(k==='points'){
   pointType=field('Kind',L('Type','نوع'),'','select');pointType.append(...pointKinds.map(v=>E('option',{value:v,text:pointName(v)})));pointType.value=item?.kind||'waypoint';
   pointStatus=field('State',L('Documentation status','وضعیت مستندات'),'','select');
   pointStatus.append(...pointStatuses.map(v=>E('option',{value:v,text:L(v,{'planned':'برنامه‌ریزی‌شده','as-built':'ثبت‌شده طبق اجرا',unknown:'نامعلوم'}[v])})));pointStatus.value=item?.status||'planned';
   location=field('Location',L('Location / address','موقعیت / نشانی'),item?.location||'');location.maxLength=500;
  }else{
   let next=0,pointTicket=0,cableTicket=0;
   steps=(item?.steps||[]).map(s=>({...s,key:s.id}));chosen=new Map((item?.cables||[]).map(c=>[c.id,c]));
   const initial=steps.map(s=>({...s})),initialCables=new Map(chosen);
   stepRows=E('ol',{id:'fpRouteSteps',class:'fp-route-steps'});insert=E('select',{id:'fpInsertAfter'});
   const move=(from,to)=>{if(from===to||from<0||to<0||from>=steps.length||to>=steps.length)return;steps.splice(to,0,steps.splice(from,1)[0]);renderSteps();};
   const renderSteps=()=>{
    const position=insert.value;insert.replaceChildren(E('option',{value:'end',text:L('At end','انتهای مسیر')}),E('option',{value:'start',text:L('At start','ابتدای مسیر')}),
     ...steps.map((s,i)=>E('option',{value:s.key,text:L('After ','پس از ')+(i+1)+' · '+s.code})));insert.value=[...insert.options].some(o=>o.value===position)?position:'end';
    stepRows.replaceChildren();
    steps.forEach((s,i)=>{
     const row=E('li',{'data-route-step':s.key,'data-point-id':s.pointId,draggable:'true',onDragStart:e=>e.dataTransfer.setData('text/plain',s.key),onDragOver:e=>e.preventDefault(),onDrop:e=>{e.preventDefault();move(steps.findIndex(x=>x.key===e.dataTransfer.getData('text/plain')),i);}},
      E('span',{'aria-hidden':'true',text:'⋮⋮'}),E('span',{text:(i+1)+'. '+s.code+' · '+s.name}),
      btn('↑',()=>move(i,i-1),{'aria-label':L('Move up ','بالا بردن ')+s.code,disabled:i===0}),btn('↓',()=>move(i,i+1),{'aria-label':L('Move down ','پایین بردن ')+s.code,disabled:i===steps.length-1}),
      btn(L('Remove','حذف از مسیر'),()=>{steps.splice(i,1);renderSteps();},{'aria-label':L('Remove ','حذف از مسیر ')+s.code}));stepRows.append(row);
    });
   };
   repeat=E('input',{id:'fpAllowRepeat',type:'checkbox',checked:item?.allowRepeatedPoints||false});
   const picked=E('div',{id:'fpChosenCables'}),renderCables=()=>{picked.replaceChildren(...[...chosen.values()].map(c=>E('div',{class:'fp-toolbar','data-chosen-cable':c.id},E('span',{text:c.code+' · '+c.name}),btn(L('Remove','حذف از مسیر'),()=>{chosen.delete(c.id);renderCables();}))));};
   form.append(E('h4',{text:L('Ordered points · drag or use the arrows','نقاط مرتب · کشیدن یا کلیدهای بالا/پایین')}),stepRows,
    E('label',{class:'fp-confirm'},repeat,E('span',{text:L('Repeated visits to the same point are intentional.','تکرار یک نقطه در این مسیر عمدی است.')})),
    btn(L('Restore saved selection and order','بازگردانی انتخاب و ترتیب ذخیره‌شده'),()=>{steps=initial.map(s=>({...s}));chosen=new Map(initialCables);repeat.checked=item?.allowRepeatedPoints||false;renderSteps();renderCables();}),
    E('label',{class:'field'},E('span',{text:L('Insert point','افزودن نقطه')}),insert));renderSteps();
   const pointSearch=E('input',{id:'fpPointSearch',type:'search',maxLength:120,placeholder:L('Point code or name','کد یا نام نقطه')}),pointFilter=E('select',{id:'fpPointFilter'},E('option',{value:'',text:L('All types','همهٔ نوع‌ها')}),...pointKinds.map(v=>E('option',{value:v,text:pointName(v)})));
   const pointResults=E('div',{id:'fpPointOptions',class:'fp-pick-list'}),pointMessage=E('p',{role:'status'});
   async function loadPoints(){
    const ticket=++pointTicket;pointResults.replaceChildren();pointMessage.textContent=L('Loading…','در حال دریافت…');
    try{const data=await request(url('points')+'?'+new URLSearchParams({companyId:scope,q:pointSearch.value,kind:pointFilter.value}));if(ticket!==pointTicket||!dialog.isConnected)return;
     pointResults.replaceChildren(...data.items.map(p=>btn(p.code+' · '+p.name,()=>{
      const step={pointId:p.id,code:p.code,name:p.name,key:'new-'+(++next)};const at=insert.value==='start'?0:insert.value==='end'?steps.length:steps.findIndex(s=>s.key===insert.value)+1;
      steps.splice(at,0,step);renderSteps();
     },{'data-add-point':p.id})));
     pointMessage.textContent=data.hasMore?L('First 200 matches; refine search.','۲۰۰ نتیجهٔ اول؛ جست‌وجو را دقیق‌تر کنید.'):data.items.length?L('Select an existing point to reuse its identity.','نقطهٔ موجود را با همان شناسه استفاده کنید.'):L('No matching points. Create points in the Points tab.','نقطه‌ای نیست؛ در بخش نقاط آن را بسازید.');
    }catch(e){if(ticket===pointTicket&&dialog.isConnected)pointMessage.textContent=e.message;}
   }
   form.append(E('div',{class:'fp-toolbar'},pointSearch,pointFilter,btn(L('Find points','جست‌وجوی نقاط'),loadPoints,{id:'fpFindPoints'})),pointMessage,pointResults);
   const cableSearch=E('input',{id:'fpRouteCableSearch',type:'search',maxLength:120,placeholder:L('Cable code or name','کد یا نام کابل')}),cableResults=E('div',{id:'fpRouteCableOptions',class:'fp-pick-list'}),cableMessage=E('p',{role:'status'});
   async function loadCables(){
    const ticket=++cableTicket;cableResults.replaceChildren();cableMessage.textContent=L('Loading…','در حال دریافت…');
    try{const data=await request(url('cables')+'?'+new URLSearchParams({companyId:scope,q:cableSearch.value}));if(ticket!==cableTicket||!dialog.isConnected)return;
     cableResults.replaceChildren(...data.items.map(c=>btn(c.code+' · '+c.name,()=>{chosen.set(c.id,c);renderCables();},{'data-add-cable':c.id})));
     cableMessage.textContent=data.hasMore?L('First 200 matches; refine search.','۲۰۰ نتیجهٔ اول؛ جست‌وجو را دقیق‌تر کنید.'):data.items.length?L('Assign existing cables to the whole route; no optical connection is created.','کابل موجود را به کل مسیر نسبت دهید؛ اتصال نوری ساخته نمی‌شود.'):L('No matching cables. Create cables in Fibers.','کابلی نیست؛ در بخش فیبرها آن را بسازید.');
    }catch(e){if(ticket===cableTicket&&dialog.isConnected)cableMessage.textContent=e.message;}
   }
   form.append(E('h4',{text:L('Cables on this route','کابل‌های این مسیر')}),E('p',{class:'fp-muted',text:L('Changing route assignments requires reviewing earlier measured lengths; old values are not automatically used.','تغییر تخصیص کابل نیازمند بازبینی طول‌های قبلی است؛ مقادیر قبلی خودکار استفاده نمی‌شوند.')}),picked,E('div',{class:'fp-toolbar'},cableSearch,btn(L('Find cables','جست‌وجوی کابل‌ها'),loadCables,{id:'fpFindCables'})),cableMessage,cableResults);renderCables();
   // Start only local API reads; requests are owned by this dialog and company.
   loadPoints();loadCables();
  }
  const notes=field('Notes',L('Notes','یادداشت'),item?.notes||'','textarea');notes.maxLength=4000;
  const save=E('button',{type:'submit',class:'btn primary',text:L('Save','ذخیره')});
  form.append(error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  form.addEventListener('submit',async e=>{
   e.preventDefault();if(save.disabled)return;error.textContent='';
   try{
    const body={code:code.value,name:title.value,notes:notes.value,...(item?{revision:item.revision}:{})};
    if(k==='points'){Object.assign(body,{kind:pointType.value,status:pointStatus.value,location:location.value});pointInput(body);}
    else{Object.assign(body,{steps:steps.map(s=>({pointId:s.pointId,...(s.id?{id:s.id}:{})})),cableIds:[...chosen.keys()],allowRepeatedPoints:repeat.checked});routeInput(body);}
    save.disabled=true;const result=await request(url(k,item?.id)+(item?'':'?'+new URLSearchParams({companyId:scope})),{method:item?'PUT':'POST',body:JSON.stringify(body)});
    dialog.close();if(owner===root&&active()&&scope===companyId){search.value='';type.value='';if(await refresh())await select(result.item.id);}
   }catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{save.disabled=false;}
  });dialog.showModal();code.focus();
 }
 async function open(nextKind='points',scope=companyId){
  const ticket=++sequence;kind=nextKind;companyId=scope;state.view='module';state.currentModuleId='fiber-planner';
  root=E('section',{class:'fp-shell','data-plant-view':kind});page.replaceChildren(root);pageRefresh.begin(root);const owner=root;
  list=E('nav',{class:'fp-list','aria-label':name(kind)});detail=E('section',{id:'fpPlantDetails',class:'fp-detail'});status=E('p',{id:'fpPlantStatus',role:'status',class:'fp-muted'});
  const company=E('select',{id:'fpPlantCompany','aria-label':L('Company','شرکت')});search=E('input',{id:'fpPlantSearch',type:'search',maxLength:120,placeholder:L('Code or name','کد یا نام')});
  type=E('select',{id:'fpPlantFilter','aria-label':L('Point type','نوع نقطه')},E('option',{value:'',text:L('All types','همهٔ نوع‌ها')}),...pointKinds.map(v=>E('option',{value:v,text:pointName(v)})));
  add=btn(L('New ','افزودن ')+name(kind),()=>editor(),{id:'fpPlantNew',disabled:true});
  root.append(E('h2',{text:L('Fiber Planner · ','طراحی فیبر · ')+name(kind)}),tabs(),
   E('form',{class:'fp-toolbar',onSubmit:e=>{e.preventDefault();refresh();}},company,search,...(kind==='points'?[type]:[]),E('button',{type:'submit',class:'btn',text:L('Search / refresh','جست‌وجو / بازخوانی')}),add),status,E('div',{class:'fp-workspace'},list,detail));
  company.addEventListener('change',()=>{companyId=company.value;search.value='';type.value='';refresh();});
  try{const data=await request('/api/fiber-planner/companies');if(ticket!==sequence||owner!==root||!active())return false;
   canEdit=data.canEdit;company.replaceChildren(E('option',{value:'',text:L('Choose company','انتخاب شرکت')}),...data.items.map(c=>E('option',{value:c.id,text:c.name})));
   companyId=data.items.some(c=>c.id===scope)?scope:data.items.length===1?data.items[0].id:'';company.value=companyId;pageRefresh.mount({root,company,scope:()=>companyId,canEdit});return await refresh();
  }catch(e){if(ticket===sequence&&owner===root&&active())message(e.message);return false;}
 }
 return {open,select};
}
