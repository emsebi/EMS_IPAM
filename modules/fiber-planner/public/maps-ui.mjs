import {mountOpticalWorkspace} from './optical-ui.mjs';
import {mapLinksUi} from './map-links-ui.mjs';
import {cablesOnSegment} from './sections.mjs';
import {pointKinds} from './plant.mjs';
import {defaultView,cameraForView,viewForCamera,viewPreference} from './map-view.mjs';
export function createMapsUi({state,page,request,E,btn,L,pageRefresh,openCables,openPlant,openGeo}){
 let trail=[],root,companyId='',canEdit=false,sequence=0,list,detail,status,search,company,newMap,current,draft=[],dirty=false,saving=false,selected='',pending='',geometryPending=false,cleanup=()=>{};
 const active=()=>root?.isConnected&&state.currentModuleId==='fiber-planner';
 const pointName=k=>L(k,['منهول','مفصل','ODC','ODF','رک','ساختمان','نقطهٔ مسیر','تیر','داکت','ذخیرهٔ کابل','انتهای مسیر','اسپلیتر','سایر'][pointKinds.indexOf(k)]||k);
 const api='/api/fiber-planner/maps',message=s=>{if(active())status.textContent=s;};
 const leave=fn=>{if((dirty||geometryPending)&&!window.confirm(L('Discard unsaved map changes?','تغییرات ذخیره‌نشدهٔ نقشه کنار گذاشته شوند؟')))return false;cleanup();dirty=false;geometryPending=false;fn();return true;};
 function modal(title){const dialog=E('dialog',{class:'fp-dialog'}),form=E('form'),error=E('p',{class:'fp-error',role:'alert'});form.append(E('h3',{text:title}));dialog.append(form);root.append(dialog);dialog.addEventListener('close',()=>dialog.remove());return {dialog,form,error};}
 function field(form,id,label,value='',tag='input'){
  const el=E(tag,{id,value,...(tag==='input'?{type:'text'}:{})});form.append(E('label',{class:'field'},E('span',{text:label}),el));return el;
 }
 function mapEditor(item=null){
  if(!canEdit||!companyId||dirty)return;
  const owner=root,scope=companyId,ticket=sequence,{dialog,form,error}=modal(item?L('Map settings','تنظیمات نقشه'):L('New image map','نقشهٔ تصویری جدید'));
  const code=field(form,'fpMapCode',L('Code','کد'),item?.code||''),name=field(form,'fpMapName',L('Name','نام'),item?.name||''),notes=field(form,'fpMapNotes',L('Notes','یادداشت'),item?.notes||'','textarea');
  code.required=name.required=true;code.maxLength=64;name.maxLength=120;notes.maxLength=4000;
  const file=E('input',{id:'fpMapImage',type:'file',accept:'image/png'}),preview=E('img',{class:'fp-map-preview',alt:L('Selected background preview','پیش‌نمایش پس‌زمینهٔ انتخاب‌شده')}),confirm=E('input',{id:'fpMapConfirmImage',type:'checkbox'});
  form.append(E('label',{class:'field'},E('span',{text:L('PNG background · up to 2 MiB / 16 megapixels','پس‌زمینه PNG · حداکثر ۲ MiB / ۱۶ مگاپیکسل')}),file),preview,
   E('p',{text:L('Image coordinates are independent of geographic coordinates. No distance or scale is inferred.','مختصات تصویر مستقل از مختصات جغرافیایی است؛ فاصله یا مقیاس حدس زده نمی‌شود.')}));
  if(item?.placements.length)form.append(E('label',{class:'fp-confirm'},confirm,E('span',{text:L('Keep normalized point positions and route bends after replacing the background; I will review their locations.','پس از تعویض تصویر، موقعیت نسبی نقاط و شکست‌های مسیر حفظ شود؛ موقعیت‌ها را بازبینی می‌کنم.')})));
  const save=E('button',{type:'submit',class:'btn primary',text:L('Save map','ذخیرهٔ نقشه'),disabled:!item});
  let background,loading=false,fileTicket=0;
  const saveState=()=>{save.disabled=loading||(file.files.length>0&&!background)||(!item&&!background);};
  file.addEventListener('change',async()=>{
   const n=++fileTicket;loading=true;background=undefined;confirm.checked=false;preview.removeAttribute('src');error.textContent='';saveState();
   try{
    const f=file.files[0];if(!f){loading=false;saveState();return;}
    if(f.size>2*1024*1024)throw new Error(L('PNG is larger than 2 MiB','حجم PNG بیشتر از ۲ MiB است'));
    const bytes=await f.arrayBuffer(),v=new DataView(bytes);
    if(bytes.byteLength<33||[137,80,78,71,13,10,26,10].some((b,i)=>v.getUint8(i)!==b))throw new Error(L('Choose a PNG raster image','یک تصویر PNG انتخاب کنید'));
    const w=v.getUint32(16),h=v.getUint32(20);if(!w||!h||w>8192||h>8192||w*h>16000000)throw new Error(L('Image dimensions exceed the limit','ابعاد تصویر بیشتر از حد مجاز است'));
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Cannot read image'));reader.readAsDataURL(new Blob([bytes],{type:'image/png'}));});
    const image=new Image();image.src=data;await image.decode();if(n!==fileTicket||!dialog.isConnected)return;
    background=data;preview.src=data;
   }catch(e){if(n===fileTicket&&dialog.isConnected)error.textContent=e.message;}
   finally{if(n===fileTicket){loading=false;saveState();}}
  });
  form.append(error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  form.addEventListener('submit',async e=>{e.preventDefault();if(save.disabled)return;save.disabled=true;error.textContent='';
   try{const body={code:code.value,name:name.value,notes:notes.value,...(item?{revision:item.revision}:{}),...(background?{background,confirmBackgroundReplace:confirm.checked}:{})};
    const result=await request(api+(item?'/'+item.id:'?'+new URLSearchParams({companyId:scope})),{method:item?'PUT':'POST',body:JSON.stringify(body)});dialog.close();
    if(active()&&owner===root&&scope===companyId&&ticket===sequence){await refresh();await select(result.item.id);}
   }catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{saveState();}
  });dialog.showModal();
 }
 async function refresh(){
  const ticket=++sequence,owner=root,scope=companyId;cleanup();current=null;draft=[];dirty=false;selected='';pending='';detail.replaceChildren();list.replaceChildren();newMap.disabled=!canEdit||!scope;
  if(!scope){message(L('Choose an authorized company.','یک شرکت مجاز انتخاب کنید.'));return false;}
  message(L('Loading maps…','دریافت نقشه‌ها…'));
  try{const data=await request(api+'?'+new URLSearchParams({companyId:scope,q:search.value}));if(ticket!==sequence||owner!==root||!active()||scope!==companyId)return false;
   for(const item of data.items)list.append(btn(item.code+' · '+item.name,()=>leave(()=>{trail=[];selected='';select(item.id);}),{class:'fp-cable fp-plant-item','data-map-id':item.id}));
   if(!data.items.length)list.append(E('p',{text:L('No matching maps.','نقشه‌ای با این مشخصات نیست.')}));
   message(data.hasMore?L('First 200 matches; narrow the search.','۲۰۰ نتیجهٔ اول؛ جست‌وجو را محدودتر کنید.'):L('Saved image maps · physical point identity is shared.','نقشه‌های تصویری ذخیره‌شده · هویت نقطهٔ فیزیکی مشترک است.'));return true;
  }catch(e){if(ticket===sequence&&owner===root&&active())message(e.message);return false;}
 }
 async function select(id){
  const ticket=++sequence,owner=root,scope=companyId;cleanup();detail.replaceChildren();current=null;dirty=false;
  try{const {item}=await request(api+'/'+id);if(ticket!==sequence||owner!==root||!active()||scope!==companyId)return;
   render(item);
  }catch(e){if(ticket===sequence&&owner===root&&active())message(e.message);}
 }
 function removeMap(){
  if(!canEdit||!current||dirty)return;const item=current,owner=root,scope=companyId,ticket=sequence,{dialog,form,error}=modal(L('Delete map ','حذف نقشهٔ ')+item.code);
  form.append(E('p',{text:L('Delete this image map, its placements and navigation links. Shared points, other maps, routes and cables are retained.','این نقشه، جای‌گذاری‌ها و پیوندهای ناوبری آن حذف می‌شوند. نقاط مشترک، نقشه‌های دیگر، مسیرها و کابل‌ها حفظ می‌شوند.')}));
  const save=E('button',{type:'submit',class:'btn',text:L('Confirm map deletion','تأیید حذف نقشه')});form.append(error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  form.addEventListener('submit',async e=>{e.preventDefault();if(save.disabled)return;save.disabled=true;
   try{await request(api+'/'+item.id,{method:'DELETE',body:JSON.stringify({revision:item.revision})});dialog.close();if(owner===root&&active()&&scope===companyId&&ticket===sequence)await refresh();}
   catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{save.disabled=false;}
  });dialog.showModal();
 }
 function render(item){
  cleanup();detail.replaceChildren();current=item;
  const history=trail.filter(entry=>entry.mapId!==item.id),crumbs=E('nav',{class:'fp-map-breadcrumb','aria-label':L('Map navigation','مسیر نقشه‌ها')});
  for(const [index,entry] of history.entries())crumbs.append(btn(entry.code,()=>leave(()=>open(companyId,entry.mapId,entry.pointId,history.slice(0,index))),{'data-map-back':entry.mapId}));
  crumbs.append(E('strong',{'aria-current':'page',text:item.code+' · '+item.name}));detail.append(crumbs);
  draft=item.placements.map(p=>({...p}));dirty=false;geometryPending=false;saving=false;pending='';if(!draft.some(p=>p.pointId===selected))selected='';
  const owner=root,scope=companyId,ticket=sequence,userId=state.bootstrap?.user?.id,viewport=E('div',{id:'fpMapViewport',class:'fp-map-viewport',tabindex:'0','aria-label':L('Image map: drag empty space to pan; select a marker for details','نقشهٔ تصویری: کشیدن فضای خالی برای جابه‌جایی؛ انتخاب نشانگر برای جزئیات')}),
   plane=E('div',{class:'fp-map-plane'}),img=E('img',{src:item.background.dataUrl,alt:item.name,draggable:'false'}),markers=E('div',{class:'fp-map-markers'}),info=E('section',{id:'fpMapPointInfo',class:'fp-core-info'}),localStatus=E('p',{id:'fpMapDraftStatus',role:'status'});
  const owns=()=>owner===root&&active()&&scope===companyId&&ticket===sequence&&current?.id===item.id&&state.bootstrap?.user?.id===userId;
  const settings=btn(L('Map settings','تنظیمات نقشه'),()=>mapEditor(current),{id:'fpMapSettings',disabled:!canEdit}),remove=btn(L('Delete map','حذف نقشه'),removeMap,{id:'fpMapDelete',disabled:!canEdit});
  const save=btn(L('Save positions','ذخیرهٔ موقعیت‌ها'),async()=>{
   if(!dirty||saving||!canEdit)return;saving=true;controls();
   try{const {item:result}=await request(api+'/'+item.id+'/placements',{method:'PUT',body:JSON.stringify({revision:current.revision,placements:draft.map(p=>({...(p.id?{id:p.id}:{}),pointId:p.pointId,x:p.x,y:p.y}))})});if(owns())render(result);}
   catch(e){if(owns()){localStatus.textContent=e.message;saving=false;controls();}}
  },{id:'fpMapSave',disabled:true});
  const restore=btn(L('Reload saved positions','بازخوانی موقعیت‌های ذخیره‌شده'),()=>leave(()=>select(item.id)),{id:'fpMapRestore'});
  const controls=()=>{save.disabled=!canEdit||!dirty||saving||geometryEditing||geometryBusy;settings.disabled=remove.disabled=!canEdit||dirty||saving||geometryEditing||geometryBusy;restore.disabled=saving||geometryBusy;for(const id of ['fpPlacePoint','fpMapNewPoint','fpApplyPlacement','fpRemovePlacement']){const el=detail.querySelector('#'+id);if(el)el.disabled=!canEdit||geometryEditing||geometryBusy;}};
  const changed=()=>{dirty=true;localStatus.textContent=L('Unsaved positions','موقعیت‌ها ذخیره نشده‌اند');controls();};
  detail.append(E('div',{class:'fp-toolbar'},E('h3',{text:item.code+' · '+item.name}),settings,remove),E('p',{class:'fp-notes',text:item.notes}));
  // Route projection is a read-only presentation of ordered adjacent visits.
  // Never connect across a missing placement or infer optical continuity.
  const svgNS='http://www.w3.org/2000/svg',overlay=document.createElementNS(svgNS,'svg');
  overlay.setAttribute('viewBox','0 0 '+item.background.width+' '+item.background.height);
  overlay.setAttribute('aria-hidden','true');
  Object.assign(overlay.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'});
  overlay.id='fpMapRouteOverlay';
  const routeSearch=E('input',{id:'fpMapRouteSearch',type:'search',maxLength:120,placeholder:L('Route code or name','کد یا نام مسیر')}),
   routePicker=E('select',{id:'fpMapRoutePicker','aria-label':L('Saved route','مسیر ذخیره‌شده')}),
   routeStatus=E('p',{id:'fpMapRouteStatus',role:'status'});
  let routes=[],route=null,sections=null,routeTicket=0,geometry=null,geometryDraft=[],geometryEditing=false,geometryBusy=false,addingBend=false,chosenSegment='';
  const cableLegend=E('div',{id:'fpMapCableLegend',class:'fp-muted'});
  const geometryTools=E('section',{id:'fpGeometryTools',class:'fp-core-info'});
  const segmentKey=(a,b)=>a.id+':'+b.id;
  const segmentsHere=()=>{const placed=new Set(draft.map(p=>p.pointId)),result=[];for(let i=1;i<(route?.steps.length||0);i++){const a=route.steps[i-1],b=route.steps[i];if(placed.has(a.pointId)&&placed.has(b.pointId))result.push({a,b,key:segmentKey(a,b),index:i});}return result;};
  function drawRoute(){
   overlay.replaceChildren();cableLegend.replaceChildren();
   if(!route){routeStatus.textContent='';return;}
   const placed=new Map(draft.map(p=>[p.pointId,p]));
   let count=0;
   for(let i=1;i<route.steps.length;i++){
    const a=placed.get(route.steps[i-1].pointId),b=placed.get(route.steps[i].pointId);
    if(!a||!b)continue;
    const pair=segmentKey(route.steps[i-1],route.steps[i]),saved=(geometryEditing?geometryDraft:geometry?.stale?[]:geometry?.segments||[]).find(s=>s.fromStepId+':'+s.toStepId===pair),bends=saved?.bends||[];
    const line=document.createElementNS(svgNS,bends.length?'polyline':'line');
    const cables=cablesOnSegment(route,sections,{fromStepId:route.steps[i-1].id,toStepId:route.steps[i].id});
    const color=cables.length===1&&/^#[0-9a-f]{6}$/i.test(cables[0].routeColor)?cables[0].routeColor:'#177bd1';
    line.setAttribute('data-segment-cables',cables.map(c=>c.id).join(' '));
    for(const [k,v] of Object.entries({...(bends.length?{points:[a,...bends,b].map(p=>p.x*item.background.width+','+p.y*item.background.height).join(' '),fill:'none'}:{x1:a.x*item.background.width,y1:a.y*item.background.height,x2:b.x*item.background.width,y2:b.y*item.background.height}),stroke:color,'stroke-width':geometryEditing&&pair===chosenSegment?5:3,'stroke-linecap':'round','vector-effect':'non-scaling-stroke','data-route-segment':i}))line.setAttribute(k,String(v));
    if(geometryEditing){line.style.pointerEvents='stroke';line.addEventListener('pointerdown',e=>e.stopPropagation());line.addEventListener('click',()=>{chosenSegment=pair;addingBend=false;drawRoute();drawGeometryTools();});}
    // A return visit without an assigned cable must not paint over its cable-bearing counterpart.
    if(!geometryEditing&&!cables.length)overlay.prepend(line);else overlay.append(line);count++;
    if(geometryEditing&&pair===chosenSegment)for(const [n,p] of bends.entries()){const dot=document.createElementNS(svgNS,'circle');for(const [k,v] of Object.entries({cx:p.x*item.background.width,cy:p.y*item.background.height,r:6/(camera?.scale||1),fill:color,stroke:'#fff','stroke-width':2,'vector-effect':'non-scaling-stroke','data-route-bend':n}))dot.setAttribute(k,String(v));overlay.append(dot);}
   }
   cableLegend.replaceChildren(...segmentsHere().map(({a,b,index})=>{const cables=cablesOnSegment(route,sections,{fromStepId:a.id,toStepId:b.id});return E('p',{'data-section-legend':index,dir:'ltr',text:index+'. '+a.code+' → '+b.code+' · '+(cables.length?cables.map(c=>c.code).join(' / '):sections?.stale?L('Partial assignments need review','تخصیص‌های جزئی نیازمند بازبینی‌اند'):L('No cable assigned','کابلی تخصیص نیافته'))});}));
   if(sections?.stale)cableLegend.prepend(E('p',{class:'fp-error',text:L('Route changed: partial cable assignments are hidden until reviewed in Routes.','مسیر تغییر کرده: تخصیص‌های جزئی کابل تا بازبینی در بخش مسیرها نمایش داده نمی‌شوند.')}));
   routeStatus.textContent=route.code+' · '+count+'/'+Math.max(0,route.steps.length-1)+' '+L('adjacent segments visible · documented route, not optical continuity','قطعهٔ متوالی قابل مشاهده · مسیر ثبت‌شده، نه اتصال نوری');
  }
  function discardGeometry(){
   if(geometryPending&&!window.confirm(L('Discard unsaved route geometry?','هندسهٔ ذخیره‌نشدهٔ مسیر کنار گذاشته شود؟')))return false;
   geometryPending=false;addingBend=false;return true;
  }
  function geometryChanged(){geometryPending=true;drawRoute();drawGeometryTools();}
  function activeBends(){const pair=segmentsHere().find(s=>s.key===chosenSegment);if(!pair)return null;let segment=geometryDraft.find(s=>s.fromStepId+':'+s.toStepId===pair.key);if(!segment){segment={fromStepId:pair.a.id,toStepId:pair.b.id,bends:[]};geometryDraft.push(segment);}return segment.bends;}
  function addGeometryBend(x,y){const bends=activeBends();if(!bends)return;if(bends.length>=64){localStatus.textContent=L('At most 64 bends per section.','حداکثر ۶۴ شکست در هر قطعه.');return;}bends.push({x,y});geometryChanged();}
  async function saveGeometry(){
   if(!geometryPending||geometryBusy||!canEdit||!geometry)return;const selectedRoute=route,body={revision:geometry.revision,mapRevision:current.revision,routeRevision:route.revision,segments:geometryDraft};geometryBusy=true;drawGeometryTools();controls();
   try{const result=await request(api+'/'+item.id+'/routes/'+route.id+'/geometry',{method:'PUT',body:JSON.stringify(body)});if(!owns()||route!==selectedRoute)return;
    geometry=result.item;geometryDraft=structuredClone(geometry.segments);geometryPending=false;geometryEditing=false;addingBend=false;localStatus.textContent=L('Route geometry saved.','هندسهٔ مسیر ذخیره شد.');
   }catch(e){if(owns()&&route===selectedRoute)localStatus.textContent=e.message;}
   finally{if(owns()&&route===selectedRoute){geometryBusy=false;drawRoute();drawGeometryTools();controls();}}
  }
  function drawGeometryTools(){
   geometryTools.replaceChildren();routePicker.disabled=geometryBusy;controls();if(!route||!geometry)return;
   if(geometry.stale)geometryTools.append(E('p',{text:L('The route changed. Saved bends are retained but hidden until reviewed; direct point projection is shown.','مسیر تغییر کرده است. شکست‌های قبلی نگهداری شده اما تا بازبینی نمایش داده نمی‌شوند؛ خط مستقیم نقاط نمایش داده می‌شود.')}));
   if(!geometryEditing){geometryTools.append(E('span',{text:L('Image-local route geometry · ','هندسهٔ محلی مسیر · ')}),btn(L('Edit geometry','ویرایش هندسه'),()=>{
    if(dirty||geometryBusy||!canEdit)return;if(geometry.stale&&!window.confirm(L('Review the changed route from direct segments? Old bends are replaced only when you save.','مسیر تغییرکرده از قطعات مستقیم بازبینی شود؟ شکست‌های قبلی فقط با ذخیره جایگزین می‌شوند.')))return;
    geometryDraft=structuredClone(geometry.stale?[]:geometry.segments);geometryPending=geometry.stale;geometryEditing=true;addingBend=false;pending='';localStatus.textContent='';chosenSegment=segmentsHere()[0]?.key||'';drawRoute();drawGeometryTools();
   },{id:'fpGeometryEdit',disabled:!canEdit||dirty||geometry.mapRevision!==current.revision}));
    if(geometry.mapRevision!==current.revision)geometryTools.append(E('p',{text:L('Map changed. Reload the map before editing geometry.','نقشه تغییر کرده؛ پیش از ویرایش هندسه نقشه را بازخوانی کنید.')}));return;}
   const pairs=segmentsHere(),pick=E('select',{id:'fpGeometrySegment','aria-label':L('Route section','قطعهٔ مسیر'),disabled:geometryBusy});pick.append(...pairs.map(s=>E('option',{value:s.key,text:s.a.code+' → '+s.b.code+' ('+s.index+')'})));pick.value=chosenSegment;
   pick.addEventListener('change',()=>{chosenSegment=pick.value;addingBend=false;drawRoute();drawGeometryTools();});
   geometryTools.append(E('div',{class:'fp-toolbar'},pick,btn(addingBend?L('Stop adding bends','پایان افزودن شکست'):L('Add bends on image','افزودن شکست روی تصویر'),()=>{addingBend=!addingBend;drawGeometryTools();},{id:'fpGeometryAdd',disabled:!pairs.length||geometryBusy,'aria-pressed':String(addingBend)}),btn(L('Save geometry','ذخیرهٔ هندسه'),saveGeometry,{id:'fpGeometrySave',disabled:!geometryPending||geometryBusy}),btn(L('Cancel geometry edits','انصراف از ویرایش هندسه'),()=>{if(!discardGeometry())return;geometryEditing=false;geometryDraft=structuredClone(geometry.segments);drawRoute();drawGeometryTools();},{id:'fpGeometryCancel',disabled:geometryBusy})));
   geometryTools.append(E('p',{text:addingBend?L('Click the image to append bends in order; stop adding to pan.','برای افزودن شکست به‌ترتیب روی تصویر کلیک کنید؛ برای جابه‌جایی نما افزودن را پایان دهید.'):L('Select an adjacent route section. Endpoints follow shared point placements; bends are local to this map.','قطعهٔ متوالی مسیر را انتخاب کنید. دو سر از جای‌گذاری نقاط مشترک پیروی می‌کنند؛ شکست‌ها فقط برای همین نقشه‌اند.')}));
   const rows=E('ol',{class:'fp-geometry-bends'}),bends=geometryDraft.find(s=>s.fromStepId+':'+s.toStepId===chosenSegment)?.bends||[];
   bends.forEach((b,i)=>{const x=E('input',{type:'number',min:0,max:100,step:.01,value:Number((b.x*100).toFixed(4)),'aria-label':'X %',disabled:geometryBusy}),y=E('input',{type:'number',min:0,max:100,step:.01,value:Number((b.y*100).toFixed(4)),'aria-label':'Y %',disabled:geometryBusy});
    rows.append(E('li',{class:'fp-toolbar'},E('span',{text:String(i+1)}),E('label',{},'X % ',x),E('label',{},'Y % ',y),btn(L('Apply','اعمال'),()=>{const xx=x.valueAsNumber,yy=y.valueAsNumber;if(![xx,yy].every(v=>Number.isFinite(v)&&v>=0&&v<=100)){localStatus.textContent=L('Use coordinates 0–100 percent.','مختصات صفر تا صد درصد وارد کنید.');return;}b.x=xx/100;b.y=yy/100;geometryChanged();},{disabled:geometryBusy}),btn('↑',()=>{[bends[i-1],bends[i]]=[bends[i],bends[i-1]];geometryChanged();},{disabled:geometryBusy||i===0,'aria-label':L('Move bend up','شکست به بالا')}),btn('↓',()=>{[bends[i+1],bends[i]]=[bends[i],bends[i+1]];geometryChanged();},{disabled:geometryBusy||i===bends.length-1,'aria-label':L('Move bend down','شکست به پایین')}),btn(L('Remove bend','حذف شکست'),()=>{bends.splice(i,1);geometryChanged();},{disabled:geometryBusy})));
   });geometryTools.append(rows);
  }
  async function loadRoutes(){
   if(geometryBusy||!discardGeometry())return;const n=++routeTicket;route=null;sections=null;geometry=null;geometryEditing=false;drawRoute();drawGeometryTools();routePicker.replaceChildren();routes=[];
   try{
    const data=await request('/api/fiber-planner/routes?'+new URLSearchParams({companyId:scope,q:routeSearch.value}));
    if(n!==routeTicket||!owns())return;
    routes=data.items;
    routePicker.replaceChildren(E('option',{value:'',text:L('Choose a route','انتخاب مسیر')}),...routes.map(r=>E('option',{value:r.id,text:r.code+' · '+r.name})));
    if(data.hasMore)routeStatus.textContent=L('First 200 routes; narrow search.','۲۰۰ مسیر اول؛ جست‌وجو را محدود کنید.');
   }catch(e){if(n===routeTicket&&owns())routeStatus.textContent=e.message;}
  }
  routePicker.addEventListener('change',async()=>{
   if(geometryBusy||!discardGeometry()){routePicker.value=route?.id||'';return;}const n=++routeTicket,id=routePicker.value;route=null;sections=null;geometry=null;geometryEditing=false;drawRoute();drawGeometryTools();
   if(!routes.some(r=>r.id===id))return;
   try{const data=await request('/api/fiber-planner/routes/'+id);
    if(n!==routeTicket||!owns()||routePicker.value!==id||data.item.companyId!==scope)return;
    const result=await request(api+'/'+item.id+'/routes/'+id+'/geometry');if(n!==routeTicket||!owns()||routePicker.value!==id)return;
    if(result.item.routeRevision!==data.item.revision)throw new Error(L('Route changed. Find and select it again.','مسیر تغییر کرده؛ دوباره آن را جست‌وجو و انتخاب کنید.'));
    const assigned=await request('/api/fiber-planner/routes/'+id+'/cable-sections');if(n!==routeTicket||!owns()||routePicker.value!==id)return;
    if(assigned.item.routeRevision!==data.item.revision)throw new Error(L('Route changed. Find and select it again.','مسیر تغییر کرده؛ دوباره آن را جست‌وجو و انتخاب کنید.'));
    route=data.item;sections=assigned.item;geometry=result.item;geometryDraft=structuredClone(geometry.segments);chosenSegment=segmentsHere()[0]?.key||'';drawRoute();drawGeometryTools();
   }catch(e){if(n===routeTicket&&owns())routeStatus.textContent=e.message;}
  });
  plane.append(img,overlay,markers);viewport.append(plane);
  let ready=false,pointer=null,camera=null;
  const viewStatus=E('p',{id:'fpMapViewStatus',class:'fp-muted',role:'status',text:L('View is remembered for this account on this browser.','نمای نقشه برای این حساب در همین مرورگر حفظ می‌شود.')}),stage=E('section',{id:'fpMapStage',class:'fp-map-stage','aria-label':L('Map workspace','محیط نقشه')});
  const preference=viewPreference({storage:{getItem:k=>localStorage.getItem(k),setItem:(k,v)=>localStorage.setItem(k,v)},userId,companyId:scope,mapId:item.id,image:item.background,
   onError:()=>{viewStatus.textContent=L('The saved view could not be read or remembered in this browser. Map editing is still available.','نمای ذخیره‌شده در این مرورگر قابل خواندن یا نگهداری نیست. ویرایش نقشه همچنان در دسترس است.');}});
  let view=preference.read();
  const project=()=>{if(!owns()||!viewport.clientWidth||!viewport.clientHeight)return;camera=cameraForView(view,item.background,viewport.clientWidth,viewport.clientHeight);drawCamera();};
  const remember=()=>{if(owns())preference.write(view);};
  const fit=()=>{if(!ready||!owns())return;view=defaultView();project();remember();};
  function drawCamera(){if(!camera)return;plane.style.width=item.background.width+'px';plane.style.height=item.background.height+'px';plane.style.transform=`translate(${camera.x}px,${camera.y}px) scale(${camera.scale})`;for(const marker of markers.children)marker.style.transform=`translate(-50%,-50%) scale(${1/camera.scale})`;drawRoute();}
  function zoom(factor){if(!ready||!owns())return;view={...view,zoom:Math.max(.5,Math.min(8,view.zoom*factor))};project();remember();}
  function pan(x,y){camera.x=x;camera.y=y;view=viewForCamera(camera,item.background,viewport.clientWidth,viewport.clientHeight);project();}
  const fullscreen=btn(L('Full screen','تمام‌صفحه'),async()=>{
   if(!owns())return;
   try{if(document.fullscreenElement===stage)await document.exitFullscreen();else await stage.requestFullscreen();}
   catch{if(owns())viewStatus.textContent=L('Full screen is unavailable in this browser. The map remains usable here.','تمام‌صفحه در این مرورگر در دسترس نیست؛ نقشه همین‌جا قابل استفاده است.');}
  },{id:'fpMapFullscreen','aria-pressed':'false'});
  const fullscreenChanged=()=>{if(!owns()){document.removeEventListener('fullscreenchange',fullscreenChanged);return;}const full=document.fullscreenElement===stage;fullscreen.textContent=full?L('Exit full screen','خروج از تمام‌صفحه'):L('Full screen','تمام‌صفحه');fullscreen.setAttribute('aria-pressed',String(full));project();};
  document.addEventListener('fullscreenchange',fullscreenChanged);
  const cancelPlace=btn(L('Cancel placing','لغو جای‌گذاری'),()=>{pending='';localStatus.textContent=dirty?L('Unsaved positions','موقعیت‌ها ذخیره نشده‌اند'):'';},{id:'fpCancelPlace'});
  const opticalWorkspace=E('div',{class:'fp-map-optical-workspace'}),mapSide=E('aside',{class:'fp-geo-tools fp-indoor-tools'}),mapCanvas=E('div',{class:'fp-indoor-canvas'});
  mapCanvas.append(E('div',{class:'fp-toolbar'},btn('+',()=>zoom(1.25),{'aria-label':L('Zoom in','بزرگ‌نمایی'),id:'fpMapZoomIn'}),btn('−',()=>zoom(.8),{'aria-label':L('Zoom out','کوچک‌نمایی')}),btn(L('Fit image','نمایش کامل تصویر'),fit,{id:'fpMapFit'}),fullscreen,save,restore),viewport,localStatus,viewStatus);
  mapSide.append(E('h3',{text:L('Map tools','ابزارهای نقشه')}),E('div',{class:'fp-toolbar'},routeSearch,btn(L('Find routes','جست‌وجوی مسیر'),loadRoutes,{id:'fpMapFindRoutes'}),routePicker),routeStatus,cableLegend,geometryTools);stage.append(E('div',{class:'fp-geo-layout fp-indoor-layout'},mapSide,mapCanvas),opticalWorkspace);
  detail.append(stage,E('p',{class:'fp-muted',text:L('Image-local positions. Drag empty space to pan; drag a selected point or use arrow keys to move it. Save explicitly.','موقعیت محلی تصویر؛ فضای خالی را برای جابه‌جایی نما بکشید. نقطه را بکشید یا با کلیدهای جهت جابه‌جا کنید؛ سپس ذخیره کنید.')}));
  function showInfo(){
   info.replaceChildren();opticalWorkspace.replaceChildren();const p=draft.find(p=>p.pointId===selected);if(!p){info.append(E('p',{text:L('Select a placed point.','یک نقطهٔ روی نقشه را انتخاب کنید.')}));return;}
   info.append(E('strong',{text:p.code+' · '+p.name}),E('p',{text:pointName(p.kind)+' · '+p.location}),btn(L('Open shared point','بازکردن نقطهٔ مشترک'),()=>leave(()=>openPlant('points',scope,p.pointId))));
   if(!dirty&&!geometryPending&&item.placements.some(anchor=>anchor.pointId===p.pointId))mountOpticalWorkspace({workspace:opticalWorkspace,summary:info,E,btn,L,request,pointId:p.pointId,pointLabel:p.code+' · '+p.name,canEdit,owns:()=>owns()&&selected===p.pointId&&!dirty&&!geometryPending});
   if(!dirty&&!geometryPending&&item.placements.some(anchor=>anchor.pointId===p.pointId))info.append(mapLinksUi({root,E,btn,L,request,canEdit,map:item,point:p,owns:()=>owns()&&selected===p.pointId&&!dirty&&!geometryPending,navigate:(mapId,pointId)=>leave(()=>{const visited=[...history,{mapId:item.id,pointId:p.pointId,code:item.code}];const back=visited.findIndex(entry=>entry.mapId===mapId);open(scope,mapId,pointId,back<0?visited:visited.slice(0,back));})}));
   else info.append(E('p',{class:'fp-muted',text:L('Save or restore positions before linking maps.','پیش از پیوند نقشه‌ها، موقعیت‌ها را ذخیره یا بازگردانی کنید.')}));
   const x=E('input',{id:'fpPlacementX',type:'number',min:0,max:100,step:.01,value:Number((p.x*100).toFixed(4)),disabled:!canEdit}),y=E('input',{id:'fpPlacementY',type:'number',min:0,max:100,step:.01,value:Number((p.y*100).toFixed(4)),disabled:!canEdit});
   info.append(E('div',{class:'fp-toolbar'},E('label',{},'X % ',x),E('label',{},'Y % ',y),btn(L('Apply position','اعمال موقعیت'),()=>{
    if(saving||!canEdit||geometryEditing||geometryBusy)return;const xx=x.valueAsNumber,yy=y.valueAsNumber;if(![xx,yy].every(v=>Number.isFinite(v)&&v>=0&&v<=100)){localStatus.textContent=L('Coordinates must be 0–100 percent.','مختصات باید بین صفر تا صد درصد باشد.');return;}p.x=xx/100;p.y=yy/100;changed();drawMarkers();
   },{id:'fpApplyPlacement',disabled:!canEdit}),btn(L('Remove from this map','حذف از همین نقشه'),()=>{if(saving||!canEdit||geometryEditing||geometryBusy)return;draft=draft.filter(s=>s.pointId!==p.pointId);selected='';changed();drawMarkers();},{id:'fpRemovePlacement',disabled:!canEdit})));
  }
  function drawMarkers(){
   markers.replaceChildren(...draft.map(p=>btn(p.code,()=>{selected=p.pointId;drawMarkers();},{class:'fp-map-marker','data-map-point':p.pointId,'aria-pressed':String(selected===p.pointId),'aria-label':p.code+' · '+p.name,style:`left:${p.x*100}%;top:${p.y*100}%`,onKeyDown:e=>{
    if(!canEdit||saving||geometryEditing||geometryBusy||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();selected=p.pointId;p.x=Math.max(0,Math.min(1,p.x+(e.key==='ArrowRight'?.01:e.key==='ArrowLeft'?-.01:0)));p.y=Math.max(0,Math.min(1,p.y+(e.key==='ArrowDown'?.01:e.key==='ArrowUp'?-.01:0)));changed();drawMarkers();markers.querySelector(`[data-map-point="${p.pointId}"]`)?.focus();
   }})));drawCamera();showInfo();
  }
  let points=[],pointTicket=0;
  const pointSearch=E('input',{id:'fpMapPointSearch',type:'search',maxLength:120,placeholder:L('Existing point code or name','کد یا نام نقطهٔ موجود')}),picker=E('select',{id:'fpMapPointPicker','aria-label':L('Existing point','نقطهٔ موجود')}),pickStatus=E('p',{role:'status'});
  async function loadPoints(){const n=++pointTicket;picker.replaceChildren();try{const data=await request('/api/fiber-planner/points?'+new URLSearchParams({companyId:scope,q:pointSearch.value}));if(n!==pointTicket||!owns())return;points=data.items;picker.replaceChildren(...points.map(p=>E('option',{value:p.id,text:p.code+' · '+p.name})));pickStatus.textContent=data.hasMore?L('First 200 points; narrow the search.','۲۰۰ نقطهٔ اول؛ جست‌وجو را محدودتر کنید.'):!points.length?L('No matching points.','نقطه‌ای با این مشخصات نیست.'):'';}catch(e){if(n===pointTicket&&owns())pickStatus.textContent=e.message;}}
  const beginPlace=()=>{if(!canEdit||saving||geometryEditing||geometryBusy||!ready)return;const p=points.find(p=>p.id===picker.value);if(!p)return;if(draft.some(s=>s.pointId===p.id)){selected=p.id;drawMarkers();localStatus.textContent=L('This point is already on this map; move its marker.','این نقطه روی نقشه است؛ نشانگر آن را جابه‌جا کنید.');return;}pending=p.id;localStatus.textContent=L('Click the image to place ','برای جای‌گذاری روی تصویر کلیک کنید: ')+p.code;};
  function newPoint(){
   if(!canEdit||saving||geometryEditing||geometryBusy)return;const {dialog,form,error}=modal(L('Create shared point','ساخت نقطهٔ مشترک')),code=field(form,'fpMapNewPointCode',L('Code','کد')),name=field(form,'fpMapNewPointName',L('Name','نام')),kind=field(form,'fpMapNewPointKind',L('Type','نوع'),'','select');
   code.required=name.required=true;code.maxLength=64;name.maxLength=120;kind.append(...pointKinds.map(k=>E('option',{value:k,text:pointName(k)})));kind.value='waypoint';
   form.append(E('p',{text:L('Creates a shared point; next click its location on this map and save positions.','نقطهٔ مشترک ساخته می‌شود؛ سپس موقعیت آن را روی تصویر انتخاب و ذخیره کنید.')}));
   const savePoint=E('button',{type:'submit',class:'btn primary',text:L('Create point, then place','ساخت نقطه، سپس جای‌گذاری')});form.append(error,E('div',{class:'fp-toolbar'},savePoint,btn(L('Cancel','انصراف'),()=>dialog.close())));
   form.addEventListener('submit',async e=>{e.preventDefault();if(savePoint.disabled)return;savePoint.disabled=true;try{
    const {item:p}=await request('/api/fiber-planner/points?'+new URLSearchParams({companyId:scope}),{method:'POST',body:JSON.stringify({code:code.value,name:name.value,kind:kind.value,status:'planned',location:'',notes:''})});dialog.close();
    if(owns()){pointSearch.value=p.code;await loadPoints();if(owns()){picker.value=p.id;beginPlace();}}
   }catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{savePoint.disabled=false;}});dialog.showModal();
  }
  loadRoutes();
  if(canEdit){mapSide.prepend(E('div',{class:'fp-toolbar'},pointSearch,btn(L('Find points','جست‌وجوی نقاط'),loadPoints,{id:'fpMapFindPoints'}),picker,btn(L('Place existing point','جای‌گذاری نقطهٔ موجود'),beginPlace,{id:'fpPlacePoint'}),btn(L('New shared point','نقطهٔ مشترک جدید'),newPoint,{id:'fpMapNewPoint'}),cancelPlace),pickStatus);loadPoints();}
  mapSide.append(info);detail.append(E('p',{class:'fp-muted',text:L('Moving/removing a placement does not change shared points, routes or optical connections.','جابه‌جایی یا حذف جای‌گذاری، نقطهٔ مشترک، مسیرها یا اتصال نوری را تغییر نمی‌دهد.')}));
  viewport.addEventListener('pointerdown',e=>{
   if(!ready||saving||geometryBusy||e.button!==0)return;if(geometryEditing&&addingBend){e.preventDefault();const bounds=plane.getBoundingClientRect(),x=(e.clientX-bounds.left)/bounds.width,y=(e.clientY-bounds.top)/bounds.height;if(x>=0&&x<=1&&y>=0&&y<=1)addGeometryBend(x,y);return;}const node=e.target.closest('[data-map-point]'),p=node&&draft.find(p=>p.pointId===node.dataset.mapPoint);
   if(p){selected=p.pointId;showInfo();for(const m of markers.children)m.setAttribute('aria-pressed',String(m.dataset.mapPoint===selected));}
   if(pending&&!p&&canEdit){const bounds=plane.getBoundingClientRect(),x=(e.clientX-bounds.left)/bounds.width,y=(e.clientY-bounds.top)/bounds.height;if(x<0||x>1||y<0||y>1)return;const point=points.find(p=>p.id===pending);if(!point)return;
    draft.push({pointId:point.id,code:point.code,name:point.name,kind:point.kind,location:point.location,x,y});selected=point.id;pending='';changed();drawMarkers();return;}
   if(p&&(!canEdit||geometryEditing))return;pointer={id:e.pointerId,x:e.clientX,y:e.clientY,panX:camera.x,panY:camera.y,p};viewport.setPointerCapture(e.pointerId);e.preventDefault();
  });
  viewport.addEventListener('pointermove',e=>{if(!pointer||pointer.id!==e.pointerId||saving)return;if(pointer.p){const b=plane.getBoundingClientRect();pointer.p.x=Math.max(0,Math.min(1,(e.clientX-b.left)/b.width));pointer.p.y=Math.max(0,Math.min(1,(e.clientY-b.top)/b.height));changed();drawMarkers();}
   else{pan(pointer.panX+e.clientX-pointer.x,pointer.panY+e.clientY-pointer.y);}});
  const end=e=>{if(pointer?.id===e.pointerId){if(!pointer.p)remember();pointer=null;if(viewport.hasPointerCapture(e.pointerId))viewport.releasePointerCapture(e.pointerId);}};
  viewport.addEventListener('pointerup',end);viewport.addEventListener('pointercancel',end);
  viewport.addEventListener('keydown',e=>{if(e.target!==viewport||!camera||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();pan(camera.x+(e.key==='ArrowRight'?25:e.key==='ArrowLeft'?-25:0),camera.y+(e.key==='ArrowDown'?25:e.key==='ArrowUp'?-25:0));remember();});
  const observer=new ResizeObserver(()=>{if(!owns()){dispose();return;}if(ready)project();});const dispose=()=>{observer.disconnect();document.removeEventListener('fullscreenchange',fullscreenChanged);pointer=null;};observer.observe(viewport);cleanup=dispose;
  img.decode().then(()=>{if(!owns())return;ready=true;project();drawMarkers();}).catch(()=>{if(owns())localStatus.textContent=L('Background cannot be decoded. Replace the PNG in map settings.','تصویر قابل نمایش نیست؛ PNG را در تنظیمات نقشه تعویض کنید.');});
  controls();
 }
 async function open(scope='',selectedMapId='',anchorId='',history=[]){
  trail=history;selected=anchorId;
  cleanup();const ticket=++sequence;companyId=scope;dirty=false;geometryPending=false;current=null;state.view='module';state.currentModuleId='fiber-planner';
  root=E('section',{class:'fp-shell','data-map-view':'image'});page.replaceChildren(root);pageRefresh.begin(root);const owner=root;
  company=E('select',{id:'fpMapsCompany','aria-label':L('Company','شرکت')});search=E('input',{id:'fpMapsSearch',type:'search',maxLength:120,placeholder:L('Map code or name','کد یا نام نقشه')});newMap=btn(L('New image map','نقشهٔ تصویری جدید'),()=>mapEditor(),{id:'fpNewMap',disabled:true});
  list=E('nav',{class:'fp-list','aria-label':L('Maps','نقشه‌ها')});detail=E('section',{id:'fpMapDetails',class:'fp-detail'});status=E('p',{id:'fpMapsStatus',class:'fp-muted',role:'status'});
  root.append(E('h2',{text:L('Fiber Planner · Maps','طراحی فیبر · نقشه‌ها')}),E('nav',{class:'fp-toolbar'},btn(L('Geographic map','نقشه جغرافیایی'),()=>leave(()=>openGeo(companyId))),btn(L('Maps','نقشه‌ها'),()=>{}, {'aria-current':'page',disabled:true}),btn(L('Fibers','فیبرها'),()=>leave(()=>openCables(companyId))),...['points','routes'].map(k=>btn(L(k==='points'?'Points':'Routes',k==='points'?'نقاط':'مسیرها'),()=>leave(()=>openPlant(k,companyId)),{'data-fp-tab':k}))),
   E('form',{class:'fp-toolbar',onSubmit:e=>{e.preventDefault();leave(refresh);}},company,search,E('button',{type:'submit',class:'btn',text:L('Search / refresh','جست‌وجو / بازخوانی')}),newMap),status,E('div',{class:'fp-map-workspace'},list,detail));
  company.addEventListener('change',()=>{const next=company.value;if(!leave(()=>{companyId=next;trail=[];selected='';search.value='';refresh();}))company.value=companyId;});
  try{const data=await request('/api/fiber-planner/companies');if(ticket!==sequence||owner!==root||!active())return;canEdit=data.canEdit;company.replaceChildren(E('option',{value:'',text:L('Choose company','انتخاب شرکت')}),...data.items.map(c=>E('option',{value:c.id,text:c.name})));
   companyId=data.items.some(c=>c.id===scope)?scope:data.items.length===1?data.items[0].id:'';company.value=companyId;pageRefresh.mount({root,company,scope:()=>companyId,canEdit});if(await refresh())if(selectedMapId){selected=anchorId;await select(selectedMapId);}
  }catch(e){if(ticket===sequence&&owner===root&&active())message(e.message);}
 }
 return {open};
}
