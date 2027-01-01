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
 const status=E('p',{role:'status','data-trace-map-status':''}),stage=E('div',{'data-trace-map-stage':''}),legend=E('div',{'data-trace-map-legend':''});
 const active=()=>dialog.isConnected&&dialog.open&&owns();let ticket=0;
 function clear(){stage.replaceChildren();legend.replaceChildren();select.replaceChildren();select.disabled=true;}
 function render(trace,map,geometry){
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
   const x=p.x*width,y=p.y*height,m=traceSvg('circle',{cx:x,cy:y,r:Math.max(width,height)/100,fill:'#fff',stroke:'#111827','stroke-width':2,'vector-effect':'non-scaling-stroke','data-trace-map-point':p.pointId});
   const label=traceSvg('text',{x,y:y-Math.max(width,height)/55,'text-anchor':'middle','font-size':Math.max(width,height)/45,fill:'#fff',stroke:'#111827','stroke-width':3,'paint-order':'stroke', 'vector-effect':'non-scaling-stroke'});label.textContent=p.code;svg.append(m,label);
  }
  stage.append(board);
  const routes=new Map();
  for(const s of projected.segments)routes.set(s.direction+':'+s.cableId+':'+s.core,s);
  for(const s of routes.values()){
   const swatch=E('span',{class:'fp-swatch','aria-hidden':'true'});swatch.style.backgroundColor=traceColors[s.color]||'#888888';
   legend.append(E('p',{},swatch,E('span',{text:' '+s.code+' · '+L('Core ','کور ')+s.core+' · '+L('Direction ','جهت ')+(s.direction+1)})));
  }
  for(const [i,d] of trace.directions.entries())legend.append(E('p',{'data-trace-map-stop':d.reason,text:L('Direction ','جهت ')+(i+1)+' · '+L('Trace stops: ','توقف ردیابی: ')+L(d.reason,{'panel':'پیوستگی بعدی پنل ثبت نشده','unconnected':'اتصال ثبت نشده','adapter-disconnected':'آداپتور قطع است','face-unknown':'سمت نامشخص','route-changed':'مسیر تغییر کرده','route-unavailable':'مسیر نامشخص','loop':'حلقه','limit':'محدودیت'}[d.reason]||d.reason)}));
  const messages=[];
  if(!projected.segments.length)messages.push(L('No adjacent traced visits can be drawn on this map.','هیچ دو نقطه متوالیِ مسیر روی این نقشه قابل ترسیم نیست.'));
  if(projected.missing)messages.push(L('Some adjacent visits are not placed on this map; no shortcut is drawn.','بعضی نقاط متوالی روی این نقشه جانمایی نشده‌اند؛ میانبر ترسیم نمی‌شود.'));
  if(projected.stale)messages.push(L('Unverified or outdated geometry omitted. Refresh or review the saved geometry.','هندسه نامعتبر یا قدیمی نمایش داده نشد؛ نقشه را تازه یا هندسه را بررسی کنید.'));
  if(projected.schematic)messages.push(L('Dashed lines: adjacent recorded visits, no saved bend geometry. Not a measured length.','خط‌چین: نقاط متوالی ثبت‌شده بدون هندسه خم ذخیره‌شده؛ طول اندازه‌گیری‌شده نیست.'));
  if(trace.mapsTruncated)messages.push(L('Map results limited to 250.','نتایج به ۲۵۰ نقشه محدود شده است.'));
  status.textContent=messages.join(' ');
 }
 async function load(wanted){
  const n=++ticket;clear();status.textContent=L('Loading authorized saved maps…','در حال دریافت نقشه‌های ذخیره‌شده مجاز…');
  try{
   const trace=await request(base+'/optical/'+encodeURIComponent(pointId)+'/trace?'+new URLSearchParams(query));
   if(!active()||n!==ticket)return;
   if(!trace.mapChoices.length){status.textContent=L('No saved map placements for this trace.','برای این مسیر هیچ جانمایی نقشه ذخیره نشده است.');return;}
   if(wanted&&!trace.mapChoices.some(m=>m.id===wanted))throw new Error('Map unavailable');
   const id=wanted||trace.mapChoices[0].id;
   const {item:map}=await request(base+'/maps/'+encodeURIComponent(id));
   if(!active()||n!==ticket)return;
   if(map.companyId!==trace.companyId||map.id!==id)throw new Error('Map unavailable');
   const placements=new Set(map.placements.map(p=>p.pointId)),routes=new Set();
   for(const d of trace.directions)for(const h of d.hops)if(h.kind==='cable'&&h.steps.some((s,i)=>i>0&&placements.has(s.pointId)&&placements.has(h.steps[i-1].pointId)))routes.add(h.routeId);
   const geometry=new Map();
   for(const routeId of routes){
    const {item}=await request(base+'/maps/'+encodeURIComponent(id)+'/routes/'+encodeURIComponent(routeId)+'/geometry');
    if(!active()||n!==ticket)return;geometry.set(routeId,item);
   }
   render(trace,map,geometry);
   select.append(...trace.mapChoices.map(m=>E('option',{value:m.id,text:m.code+' · '+m.name})));select.value=id;select.disabled=false;
  }catch{if(active()&&n===ticket){clear();status.textContent=L('Map or trace unavailable. Refresh to check current access and revision.','نقشه یا مسیر در دسترس نیست؛ برای بررسی مجوز و نسخه فعلی دوباره دریافت کنید.');}}
 }
 select.onchange=()=>load(select.value);
 const refresh=btn(L('Refresh','دریافت مجدد'),()=>load(select.value||undefined),{'data-trace-map-refresh':''});
 const close=btn(L('Close map trace','بستن مسیر نقشه'),()=>dialog.close(),{'data-trace-map-close':''});
 dialog.append(E('h3',{text:L('Optical trace on saved maps','ردیابی نوری روی نقشه‌های ذخیره‌شده')}),E('p',{text:L('Change maps to follow the same recorded trace. A shared point alone does not connect fibers.','برای دنبال کردن همین مسیر ثبت‌شده نقشه را تغییر دهید. نقطه مشترک به تنهایی اتصال فیبر نیست.')}),E('div',{class:'fp-toolbar'},select,refresh,close),status,stage,legend);
 const observer=new MutationObserver(()=>{if(!active()){observer.disconnect();++ticket;if(dialog.open)dialog.close();dialog.remove();}});
 dialog.addEventListener('close',()=>{++ticket;observer.disconnect();dialog.remove();},{once:true});
 mount.append(dialog);dialog.showModal();observer.observe(document.body,{childList:true,subtree:true});load();
 return dialog;
}
