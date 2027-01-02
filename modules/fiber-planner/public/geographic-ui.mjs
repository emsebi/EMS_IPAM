import {mountOpticalWorkspace} from './optical-ui.mjs';
import {isNetworkCable} from './cable.mjs';
import {pointKinds,pointStatuses} from './plant.mjs';
export function createGeographicUi({state,page,request,E,btn,L,pageRefresh,openCables,openMaps,openPlant}){
 let root,frame,companyId='',canEdit=false,seq=0,mode='view',selected='',data={points:[],lines:[]},draft=[],busy=false,ready=false,company,status,side,pointInfo,opticalWorkspace,routeInfo,routeCode,routeName,cablePicker,pointPicker,search,showFiber,showNetwork,cableItems=[],onlyCable='';
 const api='/api/fiber-planner/geographic',active=()=>root?.isConnected&&state.currentModuleId==='fiber-planner';
 const path=()=>api+'?'+new URLSearchParams({companyId});
 const placed=()=>data.points.filter(p=>p.geoRevision>0);
 const notify=s=>{if(active())status.textContent=s;};
 const kindNames=['منهول','مفصل','ODC','ODF','رک','ساختمان','نقطه مسیر','تیر','داکت','ذخیره کابل','انتهای مسیر','اسپلیتر','سایر'];
 function send(fit=false,focus=null){
  if(!active()||!ready)return;const query=search.value.trim().toLowerCase();
  const lines=data.lines.flatMap(s=>{const matches=!query||[s.code,s.name,...s.cables.flatMap(c=>[c.code,c.name])].some(t=>t.toLowerCase().includes(query));if(!matches)return [];
   const cables=s.cables.filter(c=>(!onlyCable||c.id===onlyCable)&&(isNetworkCable(c.fiberType)?showNetwork.checked:showFiber.checked));
   if(!s.cables.length)return !onlyCable&&(!query||matches)?[{...s,color:'#64748b',dash:true}]:[];
   return cables.length?[{...s,color:cables.length===1?cables[0].routeColor:'#64748b',dash:false,highlight:!!query||!!onlyCable}]:[];
  });
  frame.contentWindow?.postMessage({type:'ems:fiber:geo:data',points:placed(),lines,draft,draftColor:cablePicker?.selectedOptions.length===1?cableItems.find(c=>c.id===cablePicker.value)?.routeColor:null,selected,mode,fa:state.language==='fa',fit,focus},location.origin);
 }
 function leave(fn){if(draft.length&&!window.confirm(L('Discard unsaved route?','مسیر ذخیره‌نشده کنار گذاشته شود؟')))return;fn();}
 function renderDraft(){
  const editDraft=(fn)=>{if(!canEdit||busy)return;fn();renderDraft();};
  routeInfo.replaceChildren(E('ol',{id:'fpGeoDraftRows'},...draft.map((id,i)=>{
   const select=E('select',{'aria-label':L('Point ','نقطه ')+(i+1),disabled:!canEdit||busy},...placed().map(p=>E('option',{value:p.id,text:p.code+' · '+p.name})));
   select.value=id;select.onchange=()=>editDraft(()=>{draft[i]=select.value;});
   const move=d=>editDraft(()=>{[draft[i],draft[i+d]]=[draft[i+d],draft[i]];});
   return E('li',{'data-geo-draft-point':id},select,E('div',{class:'fp-toolbar'},btn('↑',()=>move(-1),{disabled:!canEdit||busy||i===0,'aria-label':L('Move up','انتقال بالا')+' '+(i+1)}),btn('↓',()=>move(1),{disabled:!canEdit||busy||i===draft.length-1,'aria-label':L('Move down','انتقال پایین')+' '+(i+1)}),btn(L('Remove','حذف'),()=>editDraft(()=>draft.splice(i,1)),{disabled:!canEdit||busy,'aria-label':L('Remove point ','حذف نقطه ')+(i+1)})));
  })));
  const save=side.querySelector('#fpGeoSaveRoute');if(save)save.disabled=!canEdit||busy||draft.length<2||!cablePicker.selectedOptions.length||draft.some((id,i)=>i>0&&id===draft[i-1]);
  send();
 }
 function setMode(next){mode=next;side.querySelectorAll('[data-geo-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.geoMode===mode)));notify(next==='draw'?L('Select saved pins in travel order; click empty map to add a waypoint.','نقاط را به‌ترتیب مسیر انتخاب کنید؛ روی فضای خالی برای افزودن نقطه میانی کلیک کنید.'):next==='add'?L('Click the map to add a point.','برای افزودن نقطه روی نقشه کلیک کنید.'):next==='place'?L('Choose an existing point, then click its position.','نقطه موجود را انتخاب کنید و روی محل آن کلیک کنید.'):L('Select a point for details.','برای جزئیات، نقطه را انتخاب کنید.'));send();}
 function appendPoint(id){if(draft.length<500&&draft.at(-1)!==id){draft.push(id);renderDraft();}}
 async function showPoint(id){
  opticalWorkspace.replaceChildren();selected=id;send();const p=data.points.find(x=>x.id===id);if(!p)return;
  pointInfo.replaceChildren(E('strong',{text:p.code+' · '+p.name}),E('p',{text:p.location||L('Location not recorded','محل ثبت نشده')}));
  const owner=root,token=seq;try{const {item}=await request('/api/fiber-planner/points/'+id);if(!active()||owner!==root||token!==seq||selected!==id)return;
   pointInfo.append(E('p',{dir:'ltr',text:p.geoRevision?p.latitude.toFixed(6)+', '+p.longitude.toFixed(6):''}));
   if(canEdit)pointInfo.append(E('div',{class:'fp-toolbar'},btn(L('Edit point','ویرایش نقطه'),()=>editPoint(item),{id:'fpGeoEditPoint'}),btn(L('Delete point','حذف نقطه'),()=>deletePoint(item),{id:'fpGeoDeletePoint'})));
   mountOpticalWorkspace({workspace:opticalWorkspace,summary:pointInfo,E,btn,L,request,pointId:id,pointLabel:p.code+' · '+p.name,canEdit,owns:()=>active()&&owner===root&&token===seq&&selected===id});
   for(const m of item.maps)pointInfo.append(btn(L('Open indoor map: ','باز کردن پلان: ')+m.name,()=>leave(()=>openMaps(companyId,m.id,id))));
   for(const r of item.routes)pointInfo.append(btn(r.code+' · '+r.name,()=>leave(()=>openPlant('routes',companyId,r.id))));
  }catch(e){if(active()&&owner===root&&token===seq)notify(e.message);}
 }
 function editPoint(item){
  const owner=root,scope=companyId,dialog=E('dialog',{class:'fp-dialog'}),form=E('form'),error=E('p',{role:'alert'});
  const code=E('input',{required:'',maxLength:64,value:item.code}),name=E('input',{required:'',maxLength:120,value:item.name}),loc=E('input',{maxLength:500,value:item.location||''}),notes=E('textarea',{maxLength:4000,value:item.notes||''});
  const kind=E('select',{},...pointKinds.map((k,i)=>E('option',{value:k,text:L(k,kindNames[i])}))),statusField=E('select',{},...pointStatuses.map(k=>E('option',{value:k,text:L(k,{'planned':'برنامه‌ریزی‌شده','as-built':'اجراشده','unknown':'نامعلوم'}[k])})));
  kind.value=item.kind;statusField.value=item.status;
  const field=(label,control)=>E('label',{class:'field'},E('span',{text:label}),control);
  const save=E('button',{type:'submit',class:'btn primary',text:L('Save','ذخیره')});
  form.append(E('h3',{text:L('Edit point','ویرایش نقطه')}),field(L('Code','کد'),code),field(L('Name','نام'),name),field(L('Type','نوع'),kind),field(L('Location','موقعیت'),loc),field(L('Status','وضعیت'),statusField),field(L('Notes','توضیحات'),notes),error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  dialog.append(form);root.append(dialog);dialog.addEventListener('close',()=>dialog.remove());
  form.onsubmit=async e=>{e.preventDefault();if(save.disabled||busy||!active()||owner!==root||scope!==companyId)return;save.disabled=true;busy=true;
   try{await request('/api/fiber-planner/points/'+item.id,{method:'PUT',body:JSON.stringify({code:code.value,name:name.value,kind:kind.value,location:loc.value,status:statusField.value,notes:notes.value,revision:item.revision})});
    if(!active()||owner!==root||scope!==companyId)return;dialog.close();await refresh();if(active()&&owner===root&&scope===companyId)await showPoint(item.id);
   }catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{if(owner===root){busy=false;renderDraft();}save.disabled=false;}
  };dialog.showModal();
 }
 async function deletePoint(item){
  if(busy||!canEdit||!active())return;
  if(draft.includes(item.id)){notify(L('Remove this point from the draft first.','ابتدا این نقطه را از پیش‌نویس مسیر حذف کنید.'));return;}
  if(!window.confirm(L('Delete this point from all maps? Referenced points are protected.','این نقطه از همه نقشه‌ها حذف شود؟ نقاط استفاده‌شده محافظت می‌شوند.')))return;
  const owner=root,scope=companyId;busy=true;renderDraft();
  try{await request('/api/fiber-planner/points/'+item.id,{method:'DELETE',body:JSON.stringify({revision:item.revision})});
   if(!active()||owner!==root||scope!==companyId)return;selected='';pointInfo.replaceChildren();opticalWorkspace.replaceChildren();await refresh();
  }catch(e){if(active()&&owner===root&&scope===companyId)notify(e.message);}finally{if(owner===root){busy=false;renderDraft();}}
 }
 async function refresh(fit=false){
  const token=++seq,owner=root,scope=companyId;pointInfo.replaceChildren();opticalWorkspace.replaceChildren();try{if(!scope){data={points:[],lines:[]};canEdit=false;side.querySelectorAll('[data-geo-write]').forEach(b=>b.disabled=true);send();renderDraft();return;}
   const response=await request(path());if(!active()||token!==seq||owner!==root||scope!==companyId)return;
   data=response;canEdit=response.canEdit;
   pointPicker.replaceChildren(E('option',{value:'',text:L('Choose point','انتخاب نقطه')}),...data.points.map(p=>E('option',{value:p.id,text:p.code+' · '+p.name})));
   side.querySelectorAll('[data-geo-write]').forEach(b=>b.disabled=!canEdit);
   const c=await request('/api/fiber-planner/cables?'+new URLSearchParams({companyId:scope}));if(!active()||token!==seq||owner!==root)return;
   cableItems=c.items;const previous=new Set([...cablePicker.selectedOptions].map(o=>o.value));cablePicker.replaceChildren(...c.items.map(x=>{const o=E('option',{value:x.id,text:x.code+' · '+x.name+' · '+x.fiberType});o.selected=previous.has(x.id);return o;}));
   notify(response.truncated||c.hasMore?L('Result limit reached; not every record is shown.','سقف نمایش رکوردها رسیده؛ همه موارد نمایش داده نشده‌اند.'):L('Saved geographic points and cable routes.','نقاط جغرافیایی و مسیر کابل‌های ذخیره‌شده.'));
   renderDraft();send(fit);if(selected&&data.points.some(p=>p.id===selected))await showPoint(selected);
  }catch(e){if(active()&&token===seq)notify(e.message);}
 }
 async function store(body,append=false){
  if(busy||!canEdit)return false;busy=true;const owner=root,scope=companyId,token=seq;
  try{const item=await request(path(),{method:'POST',body:JSON.stringify(body)});if(!active()||owner!==root||scope!==companyId||token!==seq)return false;
   await refresh();if(active()&&owner===root&&scope===companyId){selected=item.id;if(append)appendPoint(item.id);await showPoint(item.id);}return true;
  }catch(e){if(active()&&owner===root)notify(e.message);return false;}finally{busy=false;renderDraft();}
 }
 function newPoint(coords){
  const draw=mode==='draw',dialog=E('dialog',{class:'fp-dialog'}),form=E('form'),code=E('input',{required:'',maxLength:64}),name=E('input',{required:'',maxLength:120}),location=E('input',{maxLength:500}),kind=E('select',{},...pointKinds.map((k,i)=>E('option',{value:k,text:L(k,kindNames[i])}))),error=E('p',{role:'alert'}),save=E('button',{type:'submit',class:'btn primary',text:L('Save point','ذخیره نقطه')});kind.value=draw?'waypoint':'building';
  const field=(label,control)=>E('label',{class:'field'},E('span',{text:label}),control);
  form.append(E('h3',{text:L('New geographic point','نقطه جغرافیایی جدید')}),field(L('Code','کد'),code),field(L('Name','نام'),name),field(L('Type','نوع'),kind),field(L('Location note','توضیح محل'),location),E('p',{dir:'ltr',text:coords.latitude.toFixed(6)+', '+coords.longitude.toFixed(6)}),error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  dialog.append(form);root.append(dialog);dialog.addEventListener('close',()=>dialog.remove());form.onsubmit=async e=>{e.preventDefault();save.disabled=true;const ok=await store({...coords,point:{code:code.value,name:name.value,kind:kind.value,status:'unknown',location:location.value,notes:''}},draw);if(ok&&dialog.isConnected)dialog.close();else if(dialog.isConnected){error.textContent=status.textContent;save.disabled=false;}};dialog.showModal();
 }
 async function saveRoute(){
  if(!canEdit||busy||draft.length<2||!cablePicker.selectedOptions.length||draft.some((id,i)=>i>0&&id===draft[i-1]))return;const owner=root,scope=companyId,token=seq;
  if(!routeCode.value.trim()||!routeName.value.trim()){notify(L('Enter route code and name.','کد و نام مسیر را وارد کنید.'));return;}
  if(new Set(draft).size!==draft.length&&!window.confirm(L('Keep repeated points in this route?','تکرار نقاط در مسیر تأیید شود؟')))return;
  busy=true;renderDraft();try{await request('/api/fiber-planner/routes?'+new URLSearchParams({companyId:scope}),{method:'POST',body:JSON.stringify({code:routeCode.value,name:routeName.value,notes:'',allowRepeatedPoints:new Set(draft).size!==draft.length,steps:draft.map(pointId=>({pointId})),cableIds:[...cablePicker.selectedOptions].map(o=>o.value)})});
   if(!active()||owner!==root||scope!==companyId||token!==seq)return;
   draft=[];routeCode.value=routeName.value='';setMode('view');await refresh();notify(L('Route saved.','مسیر ذخیره شد.'));
  }catch(e){if(active()&&owner===root)notify(e.message);}finally{busy=false;renderDraft();}
 }
 async function open(scope=''){
  seq++;state.view='module';state.currentModuleId='fiber-planner';root=E('section',{class:'fp-shell'});page.replaceChildren(root);pageRefresh.begin(root);companyId=scope;mode='view';selected='';draft=[];data={points:[],lines:[]};ready=false;canEdit=false;busy=false;cableItems=[];onlyCable='';
  const owner=root;
  company=E('select',{'aria-label':L('Company','شرکت'),id:'fpGeoCompany'});status=E('p',{role:'status',class:'fp-muted'});side=E('aside',{class:'fp-geo-tools',dir:state.language==='fa'?'rtl':'ltr'});pointInfo=E('section',{class:'fp-core-info'});opticalWorkspace=E('div',{class:'fp-map-optical-workspace'});routeInfo=E('section',{class:'fp-core-info'});
  frame=E('iframe',{src:api+'/frame',title:L('Geographic infrastructure map','نقشه جغرافیایی زیرساخت'),class:'fp-geo-frame'});
  pointPicker=E('select',{'aria-label':L('Existing point','نقطه موجود')});routeCode=E('input',{maxLength:64,placeholder:L('Route code','کد مسیر')});routeName=E('input',{maxLength:120,placeholder:L('Route name','نام مسیر')});cablePicker=E('select',{multiple:'',size:4,id:'fpGeoCablePicker','aria-label':L('Cables on route','کابل‌های مسیر')});search=E('input',{type:'search',placeholder:L('Find cable or route','جست‌وجوی کابل یا مسیر')});showFiber=E('input',{type:'checkbox',checked:true});showNetwork=E('input',{type:'checkbox',checked:true});
  const modeButton=(label,value)=>btn(label,()=>setMode(value),{'data-geo-mode':value,'data-geo-write':'',disabled:true,'aria-pressed':'false'});
  side.append(E('h3',{text:L('Map tools','ابزارهای نقشه')}),company,status,search,E('label',{},showFiber,' ',L('Fiber','فیبر')),E('label',{},showNetwork,' ',L('Network cable','کابل شبکه')),E('hr'),btn(L('Browse / select','مشاهده / انتخاب'),()=>setMode('view'),{'data-geo-mode':'view','aria-pressed':'true'}),modeButton(L('+ New point','+ نقطه جدید'),'add'),pointPicker,modeButton(L('Place existing point','جای‌گذاری نقطه موجود'),'place'),pointInfo,E('h4',{text:L('Cable route','مسیر کابل')}),E('label',{for:'fpGeoCablePicker',text:L('Choose cable(s) first','ابتدا کابل را انتخاب کنید')}),cablePicker,E('div',{class:'fp-toolbar'},btn(L('Show selected cable','نمایش کابل انتخاب‌شده'),()=>{onlyCable=cablePicker.value;search.value='';send();}),btn(L('Show all','نمایش همه'),()=>{onlyCable='';search.value='';send();})),btn(L('Draw route','ترسیم مسیر'),()=>{if(!cablePicker.selectedOptions.length){notify(L('Choose a cable first.','ابتدا کابل را انتخاب کنید.'));return;}setMode('draw');},{'data-geo-mode':'draw','data-geo-write':'',disabled:true,'aria-pressed':'false'}),routeCode,routeName,routeInfo,E('div',{class:'fp-toolbar'},btn(L('Undo last','حذف آخرین نقطه'),()=>{if(!busy&&canEdit){draft.pop();renderDraft();}}),btn(L('Clear draft','پاک کردن پیش‌نویس'),()=>{if(!busy&&canEdit){draft=[];renderDraft();}})),btn(L('Save route','ذخیره مسیر'),saveRoute,{id:'fpGeoSaveRoute',class:'btn primary',disabled:true}));
  root.append(E('h2',{text:L('Geographic infrastructure map','نقشه جغرافیایی زیرساخت')}),E('nav',{class:'fp-toolbar'},btn(L('Geographic map','نقشه جغرافیایی'),()=>{}, {'aria-current':'page',disabled:true}),btn(L('Image maps','نقشه تصویری'),()=>leave(()=>openMaps(companyId)),{'data-fp-tab':'maps'}),btn(L('Cables','فیبرها و کابل‌ها'),()=>leave(()=>openCables(companyId)),{'data-fp-tab':'fibers'}),btn(L('Points','نقاط'),()=>leave(()=>openPlant('points',companyId)),{'data-fp-tab':'points'}),btn(L('Routes','مسیرها'),()=>leave(()=>openPlant('routes',companyId)),{'data-fp-tab':'routes'})),E('div',{class:'fp-geo-layout',dir:'rtl'},side,frame),opticalWorkspace);
  const mapState=E('p',{id:'fpGeoFrameStatus',role:'status',text:L('Loading map…','در حال بارگذاری نقشه…')});side.prepend(mapState);
  const listener=e=>{if(!owner.isConnected){window.removeEventListener('message',listener);return;}if(e.origin!==location.origin||e.source!==frame.contentWindow||!e.data?.type?.startsWith('ems:fiber:geo:'))return;
   const m=e.data;if(m.type==='ems:fiber:geo:ready'){ready=true;mapState.textContent='';mapState.hidden=true;send(true);return;}if(m.type==='ems:fiber:geo:select'&&data.points.some(p=>p.id===m.id)){if(mode==='draw'&&canEdit&&!busy)appendPoint(m.id);showPoint(m.id);return;}
   if(m.type==='ems:fiber:geo:pick'&&canEdit&&!busy&&Number.isFinite(m.latitude)&&Number.isFinite(m.longitude)){const coords={latitude:m.latitude,longitude:m.longitude};if(mode==='add'||mode==='draw')newPoint(coords);else if(mode==='place'){const p=data.points.find(p=>p.id===pointPicker.value);if(!p)return notify(L('Choose a point first.','ابتدا نقطه را انتخاب کنید.'));if(p.geoRevision&&!window.confirm(L('Move the saved geographic position?','موقعیت جغرافیایی ذخیره‌شده جابه‌جا شود؟')))return;store({...coords,pointId:p.id,revision:p.geoRevision});}}
  };window.addEventListener('message',listener);frame.addEventListener('load',()=>{if(!ready)frame.contentWindow?.postMessage({type:'ems:fiber:geo:ping'},location.origin);});const mapTimer=setTimeout(()=>{if(owner.isConnected&&!ready)mapState.textContent=L('Map did not initialize. Reload or switch to an image map.','نقشه بارگذاری نشد؛ بازخوانی کنید یا نقشه تصویری را باز کنید.');},10000);new MutationObserver((_,observer)=>{if(!owner.isConnected){window.removeEventListener('message',listener);clearTimeout(mapTimer);observer.disconnect();}}).observe(page,{childList:true});
  for(const control of [search,showFiber,showNetwork])control.addEventListener('input',()=>send());
  cablePicker.addEventListener('change',()=>{onlyCable='';if(!cablePicker.selectedOptions.length&&mode==='draw')setMode('view');renderDraft();});
  company.onchange=()=>{if(busy){company.value=companyId;return;}if(draft.length&&!window.confirm(L('Discard unsaved route?','مسیر ذخیره‌نشده کنار گذاشته شود؟'))){company.value=companyId;return;}companyId=company.value;draft=[];selected='';onlyCable='';canEdit=false;side.querySelectorAll('[data-geo-write]').forEach(b=>b.disabled=true);cableItems=[];cablePicker.replaceChildren();pointInfo.replaceChildren();opticalWorkspace.replaceChildren();data={points:[],lines:[]};setMode('view');refresh(true);};
  try{const result=await request('/api/fiber-planner/companies');if(!active()||owner!==root)return;company.replaceChildren(E('option',{value:'',text:L('Choose company','انتخاب شرکت')}),...result.items.map(c=>E('option',{value:c.id,text:c.name})));companyId=result.items.some(c=>c.id===scope)?scope:result.items.length===1?result.items[0].id:'';company.value=companyId;pageRefresh.mount({root,company,scope:()=>companyId,canEdit:result.canEdit});await refresh(true);}catch(e){notify(e.message);}
 }
 return {open};
}
