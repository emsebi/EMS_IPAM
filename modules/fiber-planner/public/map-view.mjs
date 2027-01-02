import {GEO_TRACE_CHOICE,projectGeographicTrace,traceMapDestinations} from './geo-trace.mjs';
// Presentation only: normalized image center and zoom relative to the fitted image.
// This preference never stores assets, geometry, scope grants or connection state.
export const defaultView=()=>({x:.5,y:.5,zoom:1});
export function validView(v){return v&&[v.x,v.y,v.zoom].every(Number.isFinite)&&v.x>=-8&&v.x<=9&&v.y>=-8&&v.y<=9&&v.zoom>=.5&&v.zoom<=8;}
export function cameraForView(v,image,width,height){
 const scale=Math.min(width/image.width,height/image.height)*v.zoom;
 return {scale,x:width/2-v.x*image.width*scale,y:height/2-v.y*image.height*scale};
}
export function viewForCamera(c,image,width,height){
 return {x:Math.max(-8,Math.min(9,(width/2-c.x)/(image.width*c.scale))),y:Math.max(-8,Math.min(9,(height/2-c.y)/(image.height*c.scale))),zoom:Math.max(.5,Math.min(8,c.scale/Math.min(width/image.width,height/image.height)))};
}
export function viewPreference({storage,userId,companyId,mapId,image,onError=()=>{}}){
 const key='ems.fiber.map-view.v1:'+JSON.stringify([userId,companyId,mapId]);
 const enabled=[userId,companyId,mapId].every(v=>typeof v==='string'&&v.length>0);
 return {
  read(){
   if(!enabled)return defaultView();
   try{
    const raw=storage.getItem(key);if(!raw)return defaultView();const v=JSON.parse(raw);
    if(v?.version!==1||!validView(v))throw new Error('Invalid map view');
    // New image dimensions need a fresh fit, not a stale scale/offset.
    if(v.width!==image.width||v.height!==image.height)return defaultView();
    return {x:v.x,y:v.y,zoom:v.zoom};
   }catch{onError();return defaultView();}
  },
  write(v){
   if(!enabled||!validView(v))return false;
   try{storage.setItem(key,JSON.stringify({version:1,width:image.width,height:image.height,x:v.x,y:v.y,zoom:v.zoom}));return true;}catch{onError();return false;}
  }
 };
}

/** Project recorded cable hops onto a single saved image map. Never join
 * nonadjacent visits, invent a splice or use one map's coordinates on another.
 * Reversed traces reverse the bend sequence; stale geometry is not drawn. */
export function projectOpticalTrace(trace,map,geometry){
 const hops=trace.directions.flatMap((d,direction)=>d.hops.filter(h=>h.kind==='cable').map(h=>({...h,direction})));
 const placed=new Map(map.placements.map(p=>[p.pointId,p]));
 const valid=p=>p&&[p.x,p.y].every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1);
 const segments=[],markers=new Map();let missing=0,stale=0,schematic=0;
 if(trace.companyId!==map.companyId||!trace.mapChoices.some(m=>m.id===map.id))return {segments,markers:[],missing,stale,schematic};
 for(const h of hops){
  const g=geometry.get(h.routeId);
  for(const s of h.steps){const p=placed.get(s.pointId);if(valid(p))markers.set(s.pointId,p);}
  for(let i=1;i<h.steps.length;i++){
   const a=h.steps[i-1],b=h.steps[i],from=placed.get(a.pointId),to=placed.get(b.pointId);
   if(!valid(from)||!valid(to)){if(valid(from)||valid(to))missing++;continue;}
   if(!g||g.stale||g.mapId!==map.id||g.companyId!==map.companyId||g.routeId!==h.routeId||g.mapRevision!==map.revision||g.routeRevision!==h.routeRevision){stale++;continue;}
   const direct=g.segments.find(s=>s.fromStepId===a.stepId&&s.toStepId===b.stepId),reverse=g.segments.find(s=>s.fromStepId===b.stepId&&s.toStepId===a.stepId);
   const saved=direct||reverse,bends=direct?direct.bends:reverse?[...reverse.bends].reverse():[];
   if(!bends.every(valid)){stale++;continue;}
   if(!saved)schematic++;
   segments.push({cableId:h.cableId,core:h.core,color:h.coreColor,direction:h.direction,code:h.code,from:a.stepId,to:b.stepId,points:[from,...bends,to],schematic:!saved});
  }
 }
 return {segments,markers:[...markers.values()],missing,stale,schematic};
}

const traceColors={blue:'#1677e8',orange:'#ef8518',green:'#239f53',brown:'#874c2a',slate:'#77838f',white:'#ffffff',red:'#e43838',black:'#161616',yellow:'#f2d53c',violet:'#9256cc',rose:'#ee8faf',aqua:'#4fd6d6'};
const traceSvg=(tag,attrs)=>{const el=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));return el;};

export function openTraceMaps({E,btn,L,request,pointId,query,owns,mount}){
 const base='/api/fiber-planner',dialog=E('dialog',{class:'fp-dialog','data-optical-trace-maps':''});
 dialog.style.width='min(1080px, 94vw)';
 const select=E('select',{'aria-label':L('Trace map','نقشه مسیر'),'data-trace-map-choice':''});
 const status=E('p',{role:'status','data-trace-map-status':''}),stage=E('div',{'data-trace-map-stage':''}),legend=E('div',{'data-trace-map-legend':''}),navigation=E('div',{class:'fp-toolbar','data-trace-map-navigation':''});
 const active=()=>dialog.isConnected&&dialog.open&&owns();let ticket=0,disposeStage=()=>{};
 function clear(){disposeStage();disposeStage=()=>{};stage.replaceChildren();legend.replaceChildren();navigation.replaceChildren();select.replaceChildren();select.disabled=true;}
 function selectPoint(trace,pointId,current,label){
  navigation.replaceChildren(E('strong',{text:label}));
  const targets=traceMapDestinations(trace,pointId,current);
  if(!targets.length){navigation.append(E('span',{text:L('No other traced map has this point.','این نقطه در نقشه دیگری از این مسیر جانمایی نشده است.')}));return;}
  for(const m of targets)navigation.append(btn(m.id===GEO_TRACE_CHOICE?L('Open geographic map','باز کردن نقشه جغرافیایی'):L('Open plan: ','باز کردن پلان: ')+m.code+' · '+m.name,()=>load(m.id,pointId),{'data-trace-map-transition':m.id}));
 }
 function renderLegend(trace,segments){
  const routes=new Map();
  for(const s of segments)routes.set(s.direction+':'+s.cableId+':'+s.core,s);
  for(const s of routes.values()){
   const swatch=E('span',{class:'fp-swatch','aria-hidden':'true'});swatch.style.backgroundColor=traceColors[s.color]||'#888888';
   legend.append(E('p',{},swatch,E('span',{text:' '+s.code+' · '+L('Core ','کور ')+s.core+' · '+L('Direction ','جهت ')+(s.direction+1)})));
  }
  for(const [i,d] of trace.directions.entries())legend.append(E('p',{'data-trace-map-stop':d.reason,text:L('Direction ','جهت ')+(i+1)+' · '+L('Trace stops: ','توقف ردیابی: ')+L({'splitter-open':'Open splitter port','splitter-stale':'Splitter attachment needs route review','splitter-limit':'Branch trace limit','midspan-cut':'Recorded open intermediate core','midspan-stale':'Intermediate cut requires route review'}[d.reason]||d.reason,{'panel':'پیوستگی بعدی پنل ثبت نشده','unconnected':'اتصال ثبت نشده','adapter-disconnected':'آداپتور قطع است','face-unknown':'سمت نامشخص','route-changed':'مسیر تغییر کرده','splitter-open':'پورت باز اسپلیتر','splitter-stale':'اتصال اسپلیتر نیازمند بازبینی مسیر','splitter-limit':'محدودیت ردیابی شاخه‌ها','midspan-cut':'کور باز در محل برش میانی ثبت شده','midspan-stale':'برش میانی نیازمند بازبینی مسیر است','route-unavailable':'مسیر نامشخص','loop':'حلقه','limit':'محدودیت'}[d.reason]||d.reason)}));
 }
 function renderGeographic(trace,projection,anchor,n){
  const frame=E('iframe',{src:base+'/geographic/frame?trace=1',title:L('Geographic optical trace','ردیابی نوری جغرافیایی'),'data-trace-geographic-frame':''});
  frame.style.cssText='display:block;width:100%;height:min(56vh,520px);border:1px solid var(--border,#8194a6);border-radius:8px';
  const tiles=E('input',{type:'checkbox','aria-label':L('Show online basemap','نمایش نقشه زمینه آنلاین')});
  const readyStatus=E('span',{role:'status',text:L('Loading geographic view…','در حال بارگذاری نمای جغرافیایی…')});
  stage.append(E('div',{class:'fp-toolbar'},E('label',{},tiles,' ',L('Show online basemap (optional)','نمایش نقشه زمینه آنلاین (اختیاری)')),readyStatus),frame);
  let selected=anchor||'',ready=false;
  const lines=projection.segments.map(s=>({...s,coreColor:s.color,color:traceColors[s.color]||'#888888',dash:true,highlight:true}));
  const send=(fit=false,focus=null)=>{if(!active()||n!==ticket||!ready)return;frame.contentWindow?.postMessage({type:'ems:fiber:geo:data',points:projection.points,lines,draft:[],selected,mode:'view',fa:L('en','fa')==='fa',fit,focus,showTiles:tiles.checked},location.origin);};
  const choose=id=>{const p=projection.points.find(x=>x.id===id);if(!p)return;selected=id;selectPoint(trace,id,GEO_TRACE_CHOICE,p.code+' · '+p.name);send();};
  const listener=e=>{if(!active()||n!==ticket||e.origin!==location.origin||e.source!==frame.contentWindow)return;
   if(e.data?.type==='ems:fiber:geo:ready'){if(ready)return;ready=true;readyStatus.textContent='';const p=projection.points.find(x=>x.id===selected);send(!p,p||null);if(p)selectPoint(trace,p.id,GEO_TRACE_CHOICE,p.code+' · '+p.name);}
   else if(e.data?.type==='ems:fiber:geo:select')choose(e.data.id);
  };
  window.addEventListener('message',listener);frame.addEventListener('load',()=>{if(!ready)frame.contentWindow?.postMessage({type:'ems:fiber:geo:ping'},location.origin);});
  tiles.addEventListener('change',()=>send());
  const timer=setTimeout(()=>{if(active()&&n===ticket&&!ready)readyStatus.textContent=L('Geographic view did not initialize. Refresh.','نمای جغرافیایی بارگذاری نشد؛ دوباره دریافت کنید.');},10000);
  disposeStage=()=>{clearTimeout(timer);window.removeEventListener('message',listener);};
  renderLegend(trace,projection.segments);
  const messages=[L('Dashed lines follow successive saved geographic points; not surveyed route geometry or measured length.','خط‌چین‌ها نقاط جغرافیایی متوالی ثبت‌شده را نشان می‌دهند؛ هندسه برداشت‌شده یا طول اندازه‌گیری‌شده نیستند.')];
  if(!projection.segments.length)messages.push(L('No adjacent traced visits can be drawn.','هیچ دو نقطه متوالیِ مسیر قابل ترسیم نیست.'));
  if(projection.missing)messages.push(L('Some adjacent visits have no geographic position; no shortcut is drawn.','بعضی نقاط متوالی مختصات جغرافیایی ندارند؛ میانبر ترسیم نمی‌شود.'));
  if(trace.mapsTruncated)messages.push(L('Map results limited to 250.','نتایج به ۲۵۰ نقشه محدود شده است.'));
  status.textContent=messages.join(' ');
 }
 function render(trace,map,geometry,anchor){
  const {width,height,dataUrl}=map.background;
  if(!Number.isFinite(width)||width<=0||!Number.isFinite(height)||height<=0||!dataUrl.startsWith('data:image/png;base64,'))throw new Error('Invalid map image');
  const projected=projectOpticalTrace(trace,map,geometry),svg=traceSvg('svg',{viewBox:'0 0 '+width+' '+height,role:'img','aria-label':L('Recorded optical route','مسیر نوری ثبت‌شده')});
  svg.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  const picture=E('img',{src:dataUrl,alt:map.name});picture.style.cssText='display:block;width:100%;height:auto';
  const board=E('div',{},picture,svg);board.style.cssText='position:relative;width:100%;max-width:100%;direction:ltr';
  for(const s of projected.segments){
   const points=s.points.map(p=>p.x*width+','+p.y*height).join(' '),color=traceColors[s.color]||'#888888';
   const attrs={points,fill:'none','stroke-linejoin':'round','stroke-linecap':'round','vector-effect':'non-scaling-stroke'};
   svg.append(traceSvg('polyline',{...attrs,stroke:'#111827','stroke-width':7,'stroke-opacity':.8}),traceSvg('polyline',{...attrs,stroke:color,'stroke-width':4,...(s.schematic?{'stroke-dasharray':'7 5'}:{}),'data-trace-map-segment':s.cableId,'data-trace-core':s.core,'data-trace-core-color':s.color,'data-trace-direction':s.direction,'data-trace-from':s.from,'data-trace-to':s.to}));
  }
  for(const p of projected.markers){
   const x=p.x*width,y=p.y*height,m=traceSvg('circle',{cx:x,cy:y,r:Math.max(width,height)/100,fill:'#fff',stroke:'#111827','stroke-width':2,'vector-effect':'non-scaling-stroke','data-trace-map-point':p.pointId,role:'button',tabindex:'0','aria-label':p.code+' · '+p.name});m.style.cssText='pointer-events:auto;cursor:pointer';if(anchor===p.pointId){m.setAttribute('stroke','#ef8518');m.setAttribute('stroke-width','4');}
   const choose=()=>{selectPoint(trace,p.pointId,map.id,p.code+' · '+p.name);};m.addEventListener('click',choose);m.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}});
   const label=traceSvg('text',{x,y:y-Math.max(width,height)/55,'text-anchor':'middle','font-size':Math.max(width,height)/45,fill:'#fff',stroke:'#111827','stroke-width':3,'paint-order':'stroke', 'vector-effect':'non-scaling-stroke'});label.textContent=p.code;svg.append(m,label);
  }
  stage.append(board);
  renderLegend(trace,projected.segments);
  const focused=projected.markers.find(p=>p.pointId===anchor);if(focused)selectPoint(trace,focused.pointId,map.id,focused.code+' · '+focused.name);
  const messages=[];
  if(!projected.segments.length)messages.push(L('No adjacent traced visits can be drawn on this map.','هیچ دو نقطه متوالیِ مسیر روی این نقشه قابل ترسیم نیست.'));
  if(projected.missing)messages.push(L('Some adjacent visits are not placed on this map; no shortcut is drawn.','بعضی نقاط متوالی روی این نقشه جانمایی نشده‌اند؛ میانبر ترسیم نمی‌شود.'));
  if(projected.stale)messages.push(L('Unverified or outdated geometry omitted. Refresh or review the saved geometry.','هندسه نامعتبر یا قدیمی نمایش داده نشد؛ نقشه را تازه یا هندسه را بررسی کنید.'));
  if(projected.schematic)messages.push(L('Dashed lines: adjacent recorded visits, no saved bend geometry. Not a measured length.','خط‌چین: نقاط متوالی ثبت‌شده بدون هندسه خم ذخیره‌شده؛ طول اندازه‌گیری‌شده نیست.'));
  if(trace.mapsTruncated)messages.push(L('Map results limited to 250.','نتایج به ۲۵۰ نقشه محدود شده است.'));
  status.textContent=messages.join(' ');
 }
 async function load(wanted,anchor=null){
  const n=++ticket;clear();status.textContent=L('Loading authorized saved maps…','در حال دریافت نقشه‌های ذخیره‌شده مجاز…');
  try{
   const trace=await request(base+'/optical/'+encodeURIComponent(pointId)+'/trace?'+new URLSearchParams(query));
   if(!active()||n!==ticket)return;
   const projectedGeo=projectGeographicTrace(trace);
   const choices=[...trace.mapChoices,...(projectedGeo.points.length?[{id:GEO_TRACE_CHOICE,code:L('Geographic map','نقشه جغرافیایی'),name:''}]:[])];
   if(!choices.length){status.textContent=L('No saved map placements for this trace.','برای این مسیر هیچ جانمایی نقشه ذخیره نشده است.');return;}
   if(wanted&&!choices.some(m=>m.id===wanted))throw new Error('Map unavailable');
   const id=wanted||choices[0].id;
   if(id===GEO_TRACE_CHOICE){
    if(anchor&&!projectedGeo.points.some(p=>p.id===anchor))throw new Error('Shared point unavailable');
    renderGeographic(trace,projectedGeo,anchor,n);
   }else{
    const {item:map}=await request(base+'/maps/'+encodeURIComponent(id));
    if(!active()||n!==ticket)return;
    if(map.companyId!==trace.companyId||map.id!==id||anchor&&!map.placements.some(p=>p.pointId===anchor))throw new Error('Map unavailable');
    const placements=new Set(map.placements.map(p=>p.pointId)),routes=new Set();
    for(const d of trace.directions)for(const h of d.hops)if(h.kind==='cable'&&h.steps.some((s,i)=>i>0&&placements.has(s.pointId)&&placements.has(h.steps[i-1].pointId)))routes.add(h.routeId);
    const geometry=new Map();
    for(const routeId of routes){
     const {item}=await request(base+'/maps/'+encodeURIComponent(id)+'/routes/'+encodeURIComponent(routeId)+'/geometry');
     if(!active()||n!==ticket)return;geometry.set(routeId,item);
    }
    render(trace,map,geometry,anchor);
   }
   select.append(...choices.map(m=>E('option',{value:m.id,text:m.name?m.code+' · '+m.name:m.code})));select.value=id;select.disabled=false;
  }catch{if(active()&&n===ticket){clear();status.textContent=L('Map or trace unavailable. Refresh to check current access and revision.','نقشه یا مسیر در دسترس نیست؛ برای بررسی مجوز و نسخه فعلی دوباره دریافت کنید.');}}
 }
 select.onchange=()=>load(select.value);
 const refresh=btn(L('Refresh','دریافت مجدد'),()=>load(select.value||undefined),{'data-trace-map-refresh':''});
 const close=btn(L('Close map trace','بستن مسیر نقشه'),()=>dialog.close(),{'data-trace-map-close':''});
 dialog.append(E('h3',{text:L('Optical trace on saved maps','ردیابی نوری روی نقشه‌های ذخیره‌شده')}),E('p',{text:L('Change maps to follow the same recorded trace. A shared point alone does not connect fibers.','برای دنبال کردن همین مسیر ثبت‌شده نقشه را تغییر دهید. نقطه مشترک به تنهایی اتصال فیبر نیست.')}),E('div',{class:'fp-toolbar'},select,refresh,close),status,navigation,stage,legend);
 const observer=new MutationObserver(()=>{if(!active()){observer.disconnect();++ticket;if(dialog.open)dialog.close();disposeStage();dialog.remove();}});
 dialog.addEventListener('close',()=>{++ticket;disposeStage();observer.disconnect();dialog.remove();},{once:true});
 mount.append(dialog);dialog.showModal();observer.observe(document.body,{childList:true,subtree:true});load();
 return dialog;
}
