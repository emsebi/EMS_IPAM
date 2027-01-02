import {handoffUi} from './handoff-ui.mjs';
import {distanceLocator} from './distance-ui.mjs';
import {openVisualConnections} from './visual-connections-ui.mjs';
import {openTraceMaps} from './map-view.mjs';
import {buildLayout,colors} from './engine.mjs';
import {previewOpticalConnection} from './optical-review.mjs';
import {socketFaces,panelSocketView} from './panel-sockets.mjs';
import {patchCordForm} from './patch-cord-ui.mjs';
import {adapterContinuityForm} from './adapter-ui.mjs';
const palette=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#ee8faf','#4fd6d6'];
// Keep the full optical workspace outside narrow map tool panels. The
// summary action loads the same component, so trace/edit state is not copied.
export function mountOpticalWorkspace({workspace,summary,...options}){
 const {E,btn,L,pointLabel}=options,root=opticalUi(options);
 const open=root.querySelector(':scope > button');
 root.prepend(E('strong',{class:'fp-optical-point-label',text:pointLabel}));
 workspace.replaceChildren(root);
 summary.append(btn(L('Open point connections','باز کردن اتصالات نقطه'),()=>{
  if(!root.isConnected)return;
  open.click();root.scrollIntoView({block:'start'});open.focus({preventScroll:true});
 },{'data-open-point-workspace':'',class:'btn primary'}));
}
export function opticalUi({E,btn,L,request,pointId,pointLabel,owns,canEdit}){
 const root=E('section',{class:'fp-core-info','data-optical-point':pointId}),body=E('div'),status=E('p',{role:'status'}),base='/api/fiber-planner/optical/'+encodeURIComponent(pointId);
 root.append(E('h4',{text:L('Optical connections','اتصال کورها و پچ پنل')}),btn(L('Open connections','باز کردن اتصالات'),()=>{if(!busy)load();}),status,body);
 root.append(E('div',{class:'fp-toolbar'},btn(L('Visual core and port connections','اتصال تصویری کور و پورت'),()=>openVisualConnections({E,btn,L,request,pointId,pointLabel,canEdit,owns:active,mount:root}),{'data-open-visual-connections':''})));
 let ticket=0,busy=false;const panelViews=new Map(),panelFilters=new Map(),panelDirections=new Map();
 const active=()=>root.isConnected&&owns();
 const msg=v=>{if(active())status.textContent=v;};
 const field=(title,el)=>E('label',{class:'field'},E('span',{text:title}),el);
 const colorName=c=>L(c,['آبی','نارنجی','سبز','قهوه‌ای','خاکستری','سفید','قرمز','مشکی','زرد','بنفش','صورتی','فیروزه‌ای'][colors.indexOf(c)]);
 const swatch=c=>E('span',{class:'fp-swatch',style:'background:'+palette[colors.indexOf(c)],'aria-hidden':'true'});
 async function mutate(path,method,payload){if(busy||!active())return false;busy=true;try{await request(base+path,{method,...(payload?{body:JSON.stringify(payload)}:{})});if(active())await load();return true;}catch(e){msg(e.message);return false;}finally{busy=false;}}
 async function load(){
  const n=++ticket;msg(L('Loading connections…','در حال دریافت اتصالات…'));
  try{const [data,continuity,midspanSplices,splitterData]=await Promise.all([request(base),request(base+'/adapters'),request(base+'/midspan-splices'),request(base+'/splitters')]);if(!active()||n!==ticket)return;data.adapters=continuity.adapters;body.replaceChildren();msg('');
   const label=e=>e.code+' · '+e.name+' · '+L(e.endSide,e.endSide==='start'?'ابتدا':'انتها');
   const endLabel=e=>{if(e.panelId){const p=data.panels.find(p=>p.id===e.panelId);return (p?.code||'Panel')+' / '+e.port+(e.panelFace?' · '+faceName(e.panelFace):'');}const x=data.ends.find(x=>x.cableId===e.cableId&&x.endSide===e.endSide);return (x?label(x):e.cableId)+' / '+e.core;};
   body.append(handoffUi({E,btn,L,request,pointId,data,owns:active,onChange:load,canEdit:canEdit&&data.canEdit}));
   body.append(E('p',{class:'fp-muted',text:L('Only cable ends on one complete route are connectable here. Mid-span cuts and partial routes are not supported yet.','در این نسخه فقط ابتدا یا انتهای کابل دارای یک مسیر کامل قابل اتصال است؛ برش میانی و قطعات مسیر هنوز پشتیبانی نمی‌شوند.')}));
   const faceName=v=>L({front:'Front',rear:'Rear',unknown:'Face unknown'}[v]||'Face unknown',{front:'جلو',rear:'پشت',unknown:'سمت نامشخص'}[v]||'سمت نامشخص');
   if(data.links.length){
    const editable=canEdit&&data.canEdit;
    const rows=data.links.map(l=>{
     const description=(l.patchCord?l.patchCord.code+' · '+l.patchCord.name+' · ':'')+endLabel(l.a)+' ↔ '+endLabel(l.b);
     const disconnect=editable?btn(L('Disconnect','قطع اتصال'),()=>{
      if(busy||!active())return;
      if(confirm(L('Disconnect only this recorded connection? Other connections in the group will remain.\n','فقط همین اتصال ثبت‌شده قطع شود؟ سایر اتصال‌های گروه حفظ می‌شوند.\n')+description))mutate('/connections/'+l.id,'DELETE');
     },{'data-optical-disconnect':l.id,'aria-label':L('Disconnect ','قطع اتصال ')+description}):null;
     const faceCell=E('td',{},E('span',{'data-termination-face':l.id,text:l.kind==='termination'?faceName(l.panelFace):'—'}));
     if(l.patchCord){const c=l.patchCord;faceCell.replaceChildren(E('span',{'data-recorded-cord':l.id,text:c.code+' · '+c.name+' · '+c.fiberType+' · '+c.connectorA+' → '+c.connectorB+' · '+(c.lengthM===null?L('Length not recorded','طول ثبت نشده'):c.lengthM+' m')}));}
     if(editable&&l.kind==='termination'){
      const choice=E('select',{'aria-label':L('Termination face ','سمت اتصال ')+description,'data-face-choice':l.id},...['unknown','front','rear'].map(value=>E('option',{value,text:faceName(value)})));choice.value=l.panelFace;
      const saveFace=btn(L('Save face','ثبت سمت'),async()=>{
       if(busy||!active())return;
       const selected=choice.value;
       if(!confirm(L('Record this termination face? This does not add a connection.\n','این سمت برای اتصال ثبت شود؟ اتصال تازه‌ای ساخته نمی‌شود.\n')+description+' · '+faceName(selected)))return;
       choice.disabled=saveFace.disabled=true;
       const success=await mutate('/connections/'+l.id,'PUT',{panelFace:selected,faceRevision:l.faceRevision});
       if(!success&&active()&&body.contains(choice)){choice.disabled=false;saveFace.disabled=choice.value===l.panelFace;}
      },{'data-face-save':l.id,disabled:true});
      choice.onchange=()=>{saveFace.disabled=choice.value===l.panelFace;};
      faceCell.append(E('div',{class:'fp-face-edit'},choice,saveFace));
     }
     return E('tr',{'data-optical-link':l.id},E('td',{text:endLabel(l.a)}),E('td',{text:endLabel(l.b)}),E('td',{text:l.stale?L('Route changed','مسیر تغییر کرده'):L('Recorded','ثبت‌شده')}),faceCell,editable?E('td',{},disconnect):null);
    });
    const headers=[L('From','مبدأ'),L('To','مقصد'),L('Status','وضعیت'),L('Termination face','سمت اتصال'),...(editable?[L('Action','عملیات')]:[])];
    body.append(E('div',{style:'overflow:auto'},E('table',{'data-optical-links':''},E('thead',{},E('tr',{},...headers.map(text=>E('th',{text})))),E('tbody',{},...rows))));
   }
   if(canEdit&&data.canEdit){
    const groups=new Map();for(const l of data.links)groups.set(l.groupId,(groups.get(l.groupId)||0)+1);
    for(const [id,count] of groups)body.append(btn(L('Disconnect group ','قطع گروه ')+count,()=>{if(confirm(L('Disconnect this recorded group?','این گروه اتصال قطع شود؟')))mutate('/links/'+id,'DELETE');}));
    const code=E('input',{placeholder:L('Panel code','شماره پچ پنل'),maxLength:64}),name=E('input',{placeholder:L('Panel name','نام پچ پنل'),maxLength:120}),adapters=E('input',{type:'number',min:1,max:288,value:12}),duplex=E('input',{type:'checkbox',checked:true});
    body.append(E('details',{},E('summary',{text:L('New patch panel','پچ پنل جدید')}),field(L('Code','کد'),code),field(L('Name','نام'),name),field(L('Adapters','تعداد آداپتور'),adapters),E('label',{},duplex,' ',L('Duplex (two ports per adapter)','دوبل (دو کور در هر آداپتور)')),btn(L('Save panel','ثبت پچ پنل'),()=>mutate('/panels','POST',{code:code.value,name:name.value,adapters:Number(adapters.value),duplex:duplex.checked}))));
   }
   const traceOut=E('div',{'data-optical-trace':'','aria-live':'polite'});
   const clearTrace=()=>{++ticket;delete root.dataset.handoffSensitive;msg('');traceOut.replaceChildren();for(const el of body.querySelectorAll('[data-panel-port]'))el.setAttribute('aria-pressed','false');};
   const positionName=v=>L(v,{'upper':'بالا','lower':'پایین','single':'تکی'}[v]||v);
   const panelLabel=h=>h.code+' · '+L('Adapter ','آداپتور ')+h.adapter+' · '+L('Port ','پورت ')+h.port+' · '+positionName(h.position)+' · '+faceName(h.face);
   async function runTrace(params,title,selected){
    if(busy||!active())return;
    clearTrace();root.dataset.handoffSensitive='true';selected?.setAttribute('aria-pressed','true');const t=ticket;msg(L('Tracing recorded connections…','در حال ردیابی اتصال‌های ثبت‌شده…'));
    try{const r=await request(base+'/trace?'+new URLSearchParams(params));if(!active()||ticket!==t)return;msg('');if(!r.containsHandoff)delete root.dataset.handoffSensitive;
     const sensitiveRequest=(...args)=>{root.dataset.handoffSensitive='true';return request(...args);};
     traceOut.replaceChildren(E('h5',{text:title}),...r.directions.map((d,i)=>E('div',{},
      E('h5',{text:r.origin?(r.direction==='internal'?L('Through internal adapter','از طریق آداپتور داخلی'):L('Along external attachment','از طریق اتصال خارجی')):L('Direction ','جهت ')+(i+1)}),
      ...d.hops.map(h=>E('p',{'data-trace-kind':h.kind,text:h.kind==='cable'?h.code+' · '+(h.tube==null?'':L('Tube ','تیوب ')+h.tube+' '+colorName(h.tubeColor)+' · ') +L('Core ','کور ')+h.core+' '+colorName(h.coreColor)+' · '+h.steps.map(s=>s.code).join(' → '):h.kind==='panel'?panelLabel(h):h.kind==='adapter'?L('Internal adapter ','آداپتور داخلی ')+h.code+' · '+L('Port ','پورت ')+h.port+' · '+faceName(h.fromFace)+' → '+faceName(h.toFace):h.kind==='handoff'?L('Boundary ','مرز اتصال ')+h.code+' · '+(h.continued?L('Authorized continuation','ادامه مجاز'):L('Continuation in another company','ادامه در شرکت دیگر')):h.kind==='splitter'?L('Splitter ','اسپلیتر ')+h.code+' · '+(h.fromPort===0?'IN':'OUT '+h.fromPort)+' → '+(h.toPort===0?'IN':'OUT '+h.toPort):h.kind==='patch-cord'?L('Patch cord ','پچ‌کورد ')+h.code+' · '+h.name+' · '+h.fiberType+' · '+h.fromConnector+' → '+h.toConnector+' · '+(h.lengthM===null?L('Length not recorded','طول ثبت نشده'):h.lengthM+' m'):L('Splice ','فیوژن ')+h.fromCore+' → '+h.toCore})),
      E('p',{'data-trace-reason':d.reason,text:L('End: ','پایان: ')+L({'panel':'Panel; next continuity not recorded','adapter-disconnected':'Internal continuity recorded disconnected','face-unknown':'Attachment face unknown','splitter-open':'Open splitter port','splitter-stale':'Splitter attachment needs route review','splitter-limit':'Branch trace limit','midspan-cut':'Recorded open intermediate core','midspan-stale':'Intermediate cut requires route review','handoff-boundary':'Continuation in another company — access not granted'}[d.reason]||d.reason,{'panel':'پچ پنل؛ پیوستگی بعدی ثبت نشده','adapter-disconnected':'پیوستگی داخلی قطع ثبت شده','face-unknown':'سمت اتصال نامشخص','handoff-boundary':'ادامه در شرکت دیگر؛ مجوز ردیابی وجود ندارد','unconnected':'بدون اتصال','route-changed':'مسیر تغییر کرده','splitter-open':'پورت باز اسپلیتر','splitter-stale':'اتصال اسپلیتر نیازمند بازبینی مسیر','splitter-limit':'محدودیت ردیابی شاخه‌ها','midspan-cut':'کور باز در محل برش میانی ثبت شده','midspan-stale':'برش میانی نیازمند بازبینی مسیر است','route-unavailable':'مسیر نامشخص','panel-unavailable':'پچ پنل نامشخص','loop':'حلقه','limit':'محدودیت'}[d.reason]||d.reason)}))));
     for(const [i,d] of r.directions.entries())if(!r.containsSplitter&&d.hops.some(h=>['cable','patch-cord'].includes(h.kind)))traceOut.children[i+1].append(distanceLocator({E,btn,L,request:sensitiveRequest,path:base+'/trace',params,index:i,owns:()=>active()&&ticket===t}));
     if(r.containsHandoff)traceOut.append(E('p',{text:L('Map projection is limited to the origin company.','نمایش نقشه محدود به شرکت مبدأ است.')}));
     if(r.containsSplitter)traceOut.append(E('p',{text:L('Branched splitter route; a single OTDR location cannot be inferred.','مسیر شاخه‌دار اسپلیتر؛ محل یکتای OTDR قابل استنتاج نیست.')}));
   if(r.directions.some(d=>d.hops.some(h=>h.kind==='cable')))traceOut.append(btn(L('Show trace on maps','نمایش مسیر روی نقشه‌ها'),()=>openTraceMaps({E,btn,L,request:sensitiveRequest,pointId,query:params,owns:()=>active()&&ticket===t,mount:root}),{'data-open-trace-maps':''}));
    }catch(e){if(active()&&ticket===t){delete root.dataset.handoffSensitive;msg(e.message);}}
   }
   if(data.panels.length){
    body.append(E('h5',{text:L('Patch panels','پچ پنل‌ها')}),E('p',{class:'fp-muted',text:L('Choose front or rear, then a port to trace its recorded attachment. An unknown face reserves both sockets until reviewed. Internal pass-through requires an explicitly recorded connection for that numbered position; trace uses documentation, not live verification.','جلو یا پشت و سپس پورت را برای ردیابی اتصال همان سمت انتخاب کنید. سمت نامشخص تا زمان بررسی هر دو سوکت را رزرو می‌کند. عبور داخلی نیازمند ثبت صریح پیوستگی همان شماره پورت است؛ ردیابی بر اساس مستندات است، نه تأیید زنده.')}));
    for(const p of data.panels){
     const d=E('details',{'data-optical-panel':p.id},E('summary',{text:p.code+' · '+p.name+' · '+p.adapters+' '+L('adapters','آداپتور')}));
     const handoffLinks=(data.handoffs||[]).filter(h=>h.panelId===p.id).map(h=>({id:h.id,kind:'handoff',a:{panelId:h.panelId,port:h.port,panelFace:h.face},b:{},panelFace:h.face}));
     const panelMidLinks=midspanSplices.splices.filter(l=>l.b.panelId===p.id);
     const connections=new Map();for(const l of [...data.links,...handoffLinks,...panelMidLinks])for(const e of [l.a,l.b])if(e.panelId===p.id)for(const face of socketFaces(e.panelFace??l.panelFace))connections.set(e.port+':'+face,l);
     if(canEdit&&data.canEdit){
      const editor=E('div'),occupied=connections.size>0||data.adapters.some(a=>a.panelId===p.id&&a.connected);
      const removePanel=btn(L('Delete empty panel','حذف پنل خالی'),async()=>{
       if(busy||!active()||occupied)return;
       if(!confirm(L('Delete this empty patch panel?\n','این پچ پنل خالی حذف شود؟\n')+p.code+' · '+p.name))return;
       removePanel.disabled=editPanel.disabled=true;
       if(!await mutate('/panels/'+p.id+'?revision='+p.revision,'DELETE')&&active()&&body.contains(d))removePanel.disabled=editPanel.disabled=false;
      },{'data-panel-delete':p.id,disabled:occupied});
      const editPanel=btn(L('Edit panel','ویرایش پنل'),()=>{
       if(busy||!active())return;clearTrace();editPanel.disabled=removePanel.disabled=true;
       const code=E('input',{value:p.code,maxLength:64,required:'','data-panel-code':p.id}),name=E('input',{value:p.name,maxLength:120,required:'','data-panel-name':p.id});
       const form=E('form',{class:'fp-panel-editor','data-panel-editor':p.id});
       const savePanel=E('button',{type:'submit',class:'btn',text:L('Save changes','ذخیره تغییرات'),'data-panel-save':p.id,disabled:true});
       const cancel=btn(L('Cancel','انصراف'),()=>{if(busy)return;editor.replaceChildren();editPanel.disabled=false;removePanel.disabled=occupied;editPanel.focus();},{'data-panel-cancel':p.id});
       const valid=()=>code.value.trim()&&name.value.trim()&&(code.value.trim()!==p.code||name.value.trim()!==p.name);
       for(const input of [code,name])input.oninput=()=>{savePanel.disabled=!valid();};
       form.onsubmit=async ev=>{
        ev.preventDefault();if(busy||!active()||!valid())return;
        const payload={code:code.value.trim(),name:name.value.trim(),revision:p.revision};
        for(const el of [code,name,savePanel,cancel])el.disabled=true;
        const success=await mutate('/panels/'+p.id,'PUT',payload);
        if(!success&&active()&&body.contains(form)){for(const el of [code,name,cancel])el.disabled=false;savePanel.disabled=!valid();}
       };
       form.append(field(L('Panel code','شماره پچ پنل'),code),field(L('Panel name','نام پچ پنل'),name),E('p',{class:'fp-muted',text:L('Port numbering and saved connections stay the same.','شماره‌گذاری پورت‌ها و اتصال‌های ذخیره‌شده حفظ می‌شوند.')}),E('div',{class:'fp-toolbar'},savePanel,cancel));
       editor.replaceChildren(form);code.focus();
      },{'data-panel-edit':p.id});
      d.append(E('div',{class:'fp-toolbar'},editPanel,removePanel));
      if(occupied)d.append(E('p',{class:'fp-muted',text:L('Review and disconnect recorded external and internal connections before deleting this panel.','پیش از حذف این پنل، اتصال‌های خارجی و داخلی ثبت‌شده را بررسی و قطع کنید.')}));
      d.append(editor);
     }
     const viewFace=E('select',{'aria-label':L('Panel face ','سمت پنل ')+p.code,'data-panel-view-face':p.id},...['front','rear'].map(value=>E('option',{value,text:faceName(value)})));
     viewFace.value=panelViews.get(p.id)||'front';
     const direction=E('select',{'data-panel-direction':p.id,'aria-label':L('Trace direction ','جهت ردیابی ')+p.code},E('option',{value:'external',text:L('Along external attachment','از طریق اتصال خارجی')}),E('option',{value:'internal',text:L('Through internal adapter','از طریق آداپتور داخلی')}));direction.value=panelDirections.get(p.id)||'external';
     direction.onchange=()=>{clearTrace();panelDirections.set(p.id,direction.value);};
     const filter=E('select',{'aria-label':L('Socket filter ','فیلتر سوکت ')+p.code,'data-panel-socket-filter':p.id},...[
      ['all',L('All sockets','همهٔ سوکت‌ها')],['free',L('Free sockets','سوکت‌های آزاد')],['occupied',L('Occupied sockets','سوکت‌های اشغال‌شده')],['review',L('Needs review','نیازمند بررسی')]
     ].map(([value,text])=>E('option',{value,text})));filter.value=panelFilters.get(p.id)||'all';
     const stateNames={free:L('Free','آزاد'),connected:L('Connected','متصل'),unknown:faceName('unknown'),stale:L('Route changed','مسیر تغییر کرده')};
     const legend=E('div',{class:'fp-socket-legend','data-panel-socket-legend':p.id,'aria-label':L('Socket status counts','تعداد سوکت‌ها به تفکیک وضعیت')}),summary=E('p',{'data-panel-socket-summary':p.id,'aria-live':'polite'}),adapters=E('div',{class:'fp-cores'});
     const renderSockets=()=>{
      const face=viewFace.value,view=panelSocketView(p,[...data.links,...handoffLinks,...panelMidLinks],face,filter.value);adapters.replaceChildren();
      legend.replaceChildren(...Object.entries(view.counts).map(([state,count])=>E('span',{'data-socket-state':state,'data-socket-count':state},E('i',{class:'fp-socket-dot','aria-hidden':'true'}),E('span',{text:stateNames[state]+': '+count}))));
      summary.textContent=faceName(face)+' · '+L('Showing ','نمایش ')+view.sockets.length+L(' of ',' از ')+view.total+L(' sockets',' سوکت');
      const groups=new Map();
      for(const socket of view.sockets){
       const {port,adapter,position,state,connection}=socket;
       if(!groups.has(adapter))groups.set(adapter,E('div',{class:'fp-panel-adapter',role:'group','aria-label':L('Adapter ','آداپتور ')+adapter},E('strong',{text:L('Adapter ','آداپتور ')+adapter})));
       const continuity=data.adapters.find(a=>a.panelId===p.id&&a.port===port);
       const internal=continuity?(continuity.connected?L('Adapter connected','آداپتور متصل'):L('Adapter disconnected','آداپتور قطع')):L('Adapter unrecorded','آداپتور ثبت نشده');
       const status=stateNames[state]+' · '+internal+(state==='stale'&&socket.panelFace==='unknown'?' · '+faceName('unknown'):'');
       const title=panelLabel({code:p.code,adapter,port,position,face});
       const button=btn(L('Port ','پورت ')+port+' · '+positionName(position)+' · '+faceName(face)+' · '+status,()=>runTrace({panelId:p.id,port,face,direction:direction.value},title,button),{class:'fp-core fp-panel-socket','data-panel-port':port,'data-panel-face':face,'data-socket-state':state,'data-adapter-connected':continuity?String(continuity.connected):'unknown','data-socket-occupied':String(!!connection),'aria-pressed':'false','aria-label':L('Trace ','ردیابی ')+title+' · '+status});
       groups.get(adapter).append(button);
      }
      adapters.append(...groups.values());
      if(!view.sockets.length)adapters.append(E('p',{'data-panel-filter-empty':'',text:L('No sockets match this filter. Choose another filter or face.','هیچ سوکتی با این فیلتر مطابقت ندارد؛ فیلتر یا سمت دیگری را انتخاب کنید.')}));
     };
     viewFace.onchange=()=>{clearTrace();panelViews.set(p.id,viewFace.value);renderSockets();};
     filter.onchange=()=>{clearTrace();panelFilters.set(p.id,filter.value);renderSockets();};renderSockets();
     d.append(E('div',{class:'fp-socket-controls'},field(L('Panel face','سمت پنل'),viewFace),field(L('Socket filter','فیلتر سوکت'),filter),field(L('Trace direction','جهت ردیابی'),direction)),legend,summary,adapters);
     if(canEdit&&data.canEdit)d.append(adapterContinuityForm({E,btn,L,panel:p,records:data.adapters.filter(a=>a.panelId===p.id),active,isBusy:()=>busy,mutate,onChange:clearTrace}));body.append(d);
    }
   }
   body.append(traceOut);
   if(canEdit&&data.canEdit&&data.panels.length)body.append(patchCordForm({E,btn,L,data:{...data,links:[...data.links,...midspanSplices.splices.filter(l=>l.b.panelId)]},active,mutate,isBusy:()=>busy,onChange:clearTrace}));
   if(!data.ends.length){body.append(E('p',{text:L('No eligible optical cable ends at this point. Assign a complete route first.','ابتدا یک مسیر کامل برای کابل ثبت کنید؛ این نقطه هنوز سر کابل قابل اتصال ندارد.')}));return;}
   const source=E('select',{'aria-label':L('Source cable','کابل مبدأ')},...data.ends.map((e,i)=>E('option',{value:String(i),text:label(e)})));
   const from=E('input',{type:'number',min:1,value:1}),to=E('input',{type:'number',min:1,value:1}),tube=E('select',{'aria-label':L('Tube or whole cable','تیوب یا کل کابل')});
   const endpoint=(e,first,last)=>({cableId:e.cableId,endSide:e.endSide,routeId:e.routeId,routeRevision:e.routeRevision,stepId:e.stepId,first,last});
   const rowRange=(selection,group,a,b)=>{const e=data.ends[Number(selection.value)];if(!e)return;const layout=buildLayout({cableId:e.cableId,...e.profile});group.replaceChildren(E('option',{value:'custom',text:L('Core range','بازه کور')}),E('option',{value:'all',text:L('Whole cable','کل کابل')}),...layout.filter(t=>t.number!==null).map(t=>E('option',{value:String(t.number),text:L('Tube ','تیوب ')+t.number+' · '+t.color+' · '+t.cores[0].number+'–'+t.cores.at(-1).number})));a.max=b.max=e.profile.total;a.value=b.value=1;};
   const applyGroup=(selection,group,a,b)=>{const e=data.ends[Number(selection.value)];if(group.value==='all'){a.value=1;b.value=e.profile.total;}else if(group.value!=='custom'){const t=buildLayout({cableId:e.cableId,...e.profile}).find(t=>String(t.number)===group.value);a.value=t.cores[0].number;b.value=t.cores.at(-1).number;}};
   source.onchange=()=>rowRange(source,tube,from,to);tube.onchange=()=>applyGroup(source,tube,from,to);rowRange(source,tube,from,to);
   body.append(field(L('Cable end','سر کابل'),source),field(L('Select core group','انتخاب گروه کور'),tube),field(L('First core','کور ابتدا'),from),field(L('Last core','کور انتها'),to));
   const trace=btn(L('Trace selected core','ردیابی کور انتخابی'),()=>{const e=data.ends[Number(source.value)];if(e)runTrace({cableId:e.cableId,endSide:e.endSide,core:from.value},label(e)+' · '+L('Core ','کور ')+from.value);});body.append(trace);
   // Viewer controls must invalidate an old result too, not only the edit form.
   for(const input of [source,tube,from,to])for(const event of ['input','change'])input.addEventListener(event,clearTrace);
   if(!canEdit||!data.canEdit)return;
   const dest=E('select',{'aria-label':L('Destination cable / panel','کابل مقصد / پچ پنل')},...data.ends.map((e,i)=>E('option',{value:'c'+i,text:label(e)})),...data.panels.map((p,i)=>E('option',{value:'p'+i,text:p.code+' · '+p.name}))),df=E('input',{type:'number',min:1,value:1}),dt=E('input',{type:'number',min:1,value:1});
   from.setAttribute('aria-label',L('First core','کور ابتدا'));to.setAttribute('aria-label',L('Last core','کور انتها'));
   df.setAttribute('aria-label',L('First destination core/port','کور/پورت ابتدا'));dt.setAttribute('aria-label',L('Last destination core/port','کور/پورت انتها'));
   const destinationFace=E('select',{'aria-label':L('Destination panel face','سمت پنل مقصد')},...['unknown','front','rear'].map(value=>E('option',{value,text:faceName(value)})));
   const faceField=field(L('Destination panel face','سمت پنل مقصد'),destinationFace);
   faceField.append(E('small',{text:L('Unknown reserves both front and rear until the termination face is reviewed.','سمت نامشخص تا تعیین سمت اتصال، جلو و پشت را رزرو می‌کند.')}));
   const showFace=()=>{faceField.hidden=!dest.value.startsWith('p');faceField.style.display=faceField.hidden?'none':'';};dest.addEventListener('change',showFace);showFace();
   const preview=E('div',{'data-optical-preview':'',style:'overflow:auto'}),reviewStatus=E('p',{role:'status','data-optical-review-status':''}),confirmReview=E('input',{type:'checkbox',disabled:true,'data-optical-confirm':''});
   let reviewed=null,saving=false;
   const inputs=[source,tube,from,to,dest,df,dt,destinationFace],payload=()=>{
    const a=data.ends[Number(source.value)],i=Number(dest.value.slice(1));
    return {a:endpoint(a,Number(from.value),Number(to.value)),b:dest.value.startsWith('c')?endpoint(data.ends[i],Number(df.value),Number(dt.value)):{panelId:data.panels[i].id,panelFace:destinationFace.value,first:Number(df.value),last:Number(dt.value)}};
   };
   const messages={
    endpoint:L('The selected endpoint changed. Reload connections.','سر انتخاب‌شده تغییر کرده؛ اتصالات را دوباره بارگذاری کنید.'),
    face:L('Choose a valid panel face.','سمت معتبر پنل را انتخاب کنید.'),
    range:L('Choose valid core/port numbers, at most 288 per operation.','شماره کور/پورت معتبر و حداکثر ۲۸۸ اتصال در هر نوبت انتخاب کنید.'),
    cardinality:L('Source and destination ranges must have equal counts.','تعداد کورهای بازه مبدأ و مقصد باید برابر باشد.'),
    'same-cable':L('Choose a different destination cable or a panel.','کابل مقصد متفاوت یا پچ پنل انتخاب کنید.'),
    occupied:L('A selected end is already connected. Reload and review its connection first.','یک سر انتخاب‌شده اتصال دارد؛ ابتدا اتصالات را دوباره بارگذاری و بررسی کنید.')
   };
   const invalidate=()=>{reviewed=null;confirmReview.checked=false;confirmReview.disabled=true;save.disabled=true;preview.replaceChildren();reviewStatus.textContent=L('Preview and confirm the current rows before saving.','پیش از ذخیره، ردیف‌های فعلی را پیش‌نمایش و تأیید کنید.');};
   const describe=e=>e.panelId
    ? e.code+' · '+L('Adapter ','آداپتور ')+e.adapter+' · '+L('Port ','پورت ')+e.port+' · '+L(e.position,{'upper':'بالا','lower':'پایین','single':'تکی'}[e.position])+' · '+faceName(e.panelFace)
    : e.code+' · '+L(e.endSide,e.endSide==='start'?'ابتدا':'انتها')+' · '+(e.tube==null?'':L('Tube ','تیوب ')+e.tube+' '+colorName(e.tubeColor)+(e.tubeMarker?' ['+e.tubeMarker+']':'')+' · ') +L('Core ','کور ')+e.core+' '+colorName(e.coreColor)+(e.coreMarker?' ['+e.coreMarker+']':'');
   const show=()=>{if(saving||!active())return;invalidate();try{
    reviewed=previewOpticalConnection({...data,links:[...data.links,...midspanSplices.splices.filter(l=>!l.b.cutId).map(l=>({...l,a:l.b,b:l.b})),...splitterData.attachments.map(a=>({id:a.id,kind:'splitter',a,b:a,stale:a.stale}))]},payload());
    preview.append(E('p',{text:L('Connections to save: ','تعداد اتصال برای ثبت: ')+reviewed.rows.length}),E('table',{},E('thead',{},E('tr',{},E('th',{text:L('From','مبدأ')}),E('th',{text:L('To','مقصد')}))),E('tbody',{},...reviewed.rows.map(row=>E('tr',{},...[row.a,row.b].map(e=>E('td',{},e.coreColor?swatch(e.coreColor):null,E('span',{text:describe(e)}))))))));
    confirmReview.disabled=false;reviewStatus.textContent=L('Review every mapping and confirm. Availability is checked again when saving.','نگاشت همه ردیف‌ها را بررسی و تأیید کنید. آزاد بودن سرها هنگام ذخیره دوباره کنترل می‌شود.');
   }catch(e){reviewed=null;reviewStatus.textContent=messages[e.message]||e.message;}};
   const previewButton=btn(L('Preview rows','پیش‌نمایش ردیف‌ها'),show);
   const save=btn(L('Save connections','ثبت اتصالات'),async()=>{
    if(saving||busy||!active()||!reviewed||!confirmReview.checked)return;
    if(JSON.stringify(payload())!==JSON.stringify(reviewed.payload)){invalidate();return;}
    const submitted=reviewed.payload;saving=true;for(const el of [...inputs,confirmReview,previewButton,save])el.disabled=true;
    const success=await mutate('/links','POST',submitted);
    if(!success&&active()&&body.contains(save)){for(const el of inputs)el.disabled=false;previewButton.disabled=false;invalidate();}
    saving=false;
   },{disabled:true,'data-optical-save':''});
   confirmReview.onchange=()=>{save.disabled=saving||!reviewed||!confirmReview.checked;};
   for(const input of inputs)for(const event of ['input','change'])input.addEventListener(event,()=>{invalidate();clearTrace();});
   body.append(field(L('Destination cable / panel','کابل مقصد / پچ پنل'),dest),faceField,field(L('First destination core/port','کور/پورت ابتدا'),df),field(L('Last destination core/port','کور/پورت انتها'),dt),previewButton,reviewStatus,preview,E('label',{},confirmReview,' ',L('I reviewed these exact connections','همین اتصال‌ها را بررسی کردم')),save);
   invalidate();
  }catch(e){msg(e.message);}
 }
 return root;
}
