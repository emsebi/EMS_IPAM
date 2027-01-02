import {openSplitters} from './splitters-ui.mjs';
import {distanceLocator} from './distance-ui.mjs';
import {cassetteView} from './cassettes-ui.mjs';
import {buildLayout,colors} from './engine.mjs';
import {endpointKeys} from './panel-sockets.mjs';
import {connectionCatalog,resolveConnectionEnd,parseConnectionRows,queueConnectionDrafts,draftLanes,draftCount,savedBulkEligible,prepareSavedConnectionRows,parseSavedConnectionRows} from './connection-entry.mjs';
import {replacementReference,replacementIds,savedEditLinks} from './connection-replacement.mjs';
import {patchConnectors} from './patch-cord.mjs';
import {openTraceMaps} from './map-view.mjs';
const palette=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#ee8faf','#4fd6d6'];
const names=['آبی','نارنجی','سبز','قهوه‌ای','خاکستری','سفید','قرمز','مشکی','زرد','بنفش','صورتی','فیروزه‌ای'];

// Wire anchors represent the actual edge of the selected socket/core, not
// its label. In a stacked duplex adapter the socket behind its neighbour
// escapes along the adapter's side, so both strands have independent tracks.
export function wireGeometry(a,b,mode){
 const center=r=>({x:(r.left+r.right)/2,y:(r.top+r.bottom)/2});
 const anchor=(r,side)=>{
  const c=center(r),vertical=side==='top'||side==='bottom';
  const obstructed=vertical&&r.stack===2&&((side==='bottom'&&r.lane===0)||(side==='top'&&r.lane===1));
  if(obstructed){
   const x=side==='bottom'?r.left:r.right,guideX=x+(side==='bottom'?-8:8);
   return {point:{x,y:c.y},bend:{x:guideX,y:c.y},guide:{x:guideX,y:side==='bottom'?r.adapter.bottom+5:r.adapter.top-5}};
  }
  const point=vertical?{x:c.x,y:r[side]}:{x:r[side],y:c.y};
  return {point,guide:point};
 };
 const horizontal=mode==='splice';
 const towards=horizontal?(center(a).x<=center(b).x?['right','left']:['left','right']):(center(a).y<=center(b).y?['bottom','top']:['top','bottom']);
 const first=anchor(a,towards[0]),last=anchor(b,towards[1]),f=first.guide,l=last.guide;
 const mid=horizontal?(f.x+l.x)/2:(f.y+l.y)/2;
 const xy=p=>p.x+' '+p.y;
 const start='M '+xy(first.point)+(first.bend?' L '+xy(first.bend)+' L '+xy(f):'');
 const curve=horizontal?' C '+mid+' '+f.y+' '+mid+' '+l.y+' '+xy(l):' C '+f.x+' '+mid+' '+l.x+' '+mid+' '+xy(l);
 const finish=last.bend?' L '+xy(last.bend)+' L '+xy(last.point):'';
 return {d:start+curve+finish,start:first.point,end:last.point,startGuide:f,endGuide:l};
}

// The drawing and table project the same immutable endpoints. Only one explicit
// Save writes the queue; changing a selection never erases earlier draft pairs.
export function openVisualConnections({E,btn,L,request,pointId,pointLabel,canEdit,owns,mount}){
 const dialog=E('dialog',{class:'fp-dialog fp-visual-dialog','data-visual-point':pointId}),status=E('p',{role:'status','data-visual-status':''});
 const selectors=E('div',{class:'fp-visual-selectors'}),board=E('div',{class:'fp-visual-board'}),cables=E('div',{class:'fp-visual-assets','data-visual-cables':''}),panels=E('div',{class:'fp-visual-assets','data-visual-panels':''});
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('fp-visual-wires');svg.setAttribute('aria-hidden','true');board.append(panels,cables,svg);
 const trace=E('section',{'data-visual-trace':'','aria-live':'polite'}),rows=E('tbody',{'data-visual-rows':''}),count=E('strong',{'data-visual-count':'','aria-live':'polite'});
 const base='/api/fiber-planner/optical/'+encodeURIComponent(pointId);
 let data=null,catalog=null,editing=null,editingSaved=null,mode='termination',face='rear',chosenCore=null,chosenPeer=null,chosenPort=null,chosenLink=null,traceOrigin=null,busy=false,ticket=0,traceTicket=0,drafts=[],uncertain=false,focusWires=true;
 const selections={a:'',b:''},tubes={a:1,b:1},bulkSelected=new Set();let bulkReferences=new Map();
 let midDrafts=[],midSelected=null,midUnknown=false,midFocus=null;const midTubes={a:1,b:1};
 const patchFaces={a:'front',b:'front'},patchPanels={a:'',b:''},patchFields={};
 const active=()=>dialog.isConnected&&dialog.open&&owns(),isEditable=()=>canEdit&&data?.canEdit;
 const key=e=>endpointKeys(e)[0],endKey=e=>e.cableId+':'+e.endSide;
 const faceName=v=>L(v==='front'?'Front':v==='rear'?'Rear':'Unknown face',v==='front'?'جلو':v==='rear'?'پشت':'سمت نامشخص');
 const colorName=c=>colors.includes(c)?L(c,names[colors.indexOf(c)]):L('Unknown color','رنگ نامشخص');
 const endFor=e=>data?.ends.find(x=>x.cableId===e.cableId&&x.endSide===e.endSide);
 const entryFor=e=>e.panelId&&!['front','rear'].includes(e.panelFace)?null:catalog?.byKey.get(key(e));
 const label=e=>entryFor(e)?.value||(e.panelId?(data.panels.find(p=>p.id===e.panelId)?.code||e.panelId)+' / '+e.port+' · '+faceName(e.panelFace):(endFor(e)?.code||e.cableId)+' / '+L('Core ','کور ')+e.core);
 const boundaryAt=e=>(data?.handoffs||[]).find(h=>e.panelId===h.panelId&&e.port===h.port&&e.panelFace===h.face);
 const splitterOccupied=e=>e?.cableId&&data?.splitterData?.attachments.find(a=>key(a)===key(e));
 const midOccupied=e=>splitterOccupied(e)||e&&data?.midspanSplices?.splices.find(l=>!l.b.cutId&&endpointKeys(l.b).some(k=>endpointKeys(e).includes(k)));
 const reviewData=()=>({...data,links:[...data.links,...(data.splitterData?.attachments||[]).map(a=>({id:a.id,kind:'splitter',a,b:a,stale:a.stale})),...(data.midspanSplices?.splices||[]).filter(l=>!l.b.cutId).map(l=>({...l,a:l.b,b:l.b})),...(data.handoffs||[]).map(h=>{const e={panelId:h.panelId,port:h.port,panelFace:h.face};return {id:h.id,kind:'handoff',a:e,b:e,panelFace:h.face};})]});
 const occupied=e=>data?.links.find(l=>[l.a,l.b].some(x=>endpointKeys(x,x.panelFace??l.panelFace).some(k=>endpointKeys(e).includes(k))));
 const pending=e=>drafts.some(d=>draftLanes(d).some(r=>[r.a,r.b].some(x=>endpointKeys(x).some(k=>endpointKeys(e).includes(k)))));
 const statusNames=e=>splitterOccupied(e)?(splitterOccupied(e).stale?L('Needs review','نیازمند بازبینی'):L('Splitter port','پورت اسپلیتر')):boundaryAt(e)?L('Handoff ','مرز اتصال ')+boundaryAt(e).code:midOccupied(e)?(midOccupied(e).stale?L('Needs review','نیازمند بازبینی'):midOccupied(e).kind==='midspan-panel'?L('Intermediate panel termination','اتصال برش میانی به پنل'):L('Intermediate splice','فیوژن میانی')):occupied(e)?(occupied(e).stale?L('Needs review','نیازمند بازبینی'):L('Connected','متصل')):pending(e)?L('Draft','آماده ذخیره'):L('Free','آزاد');
 const cassettes=cassetteView({E,btn,L,request,base,active,selectLink:l=>{if(l.kind==='splice'){mode='splice';modeSelect.value=mode;choose(l.a);}else{inspectMid(l);midBoard.scrollIntoView({block:'nearest'});}},refresh:()=>load(),setBusy:value=>setBusy(value)});
 const reset=()=>{cassettes.invalidate();delete dialog.dataset.handoffSensitive;trace.replaceChildren();traceTicket++;};
 const clearSelection=()=>{chosenCore=chosenPeer=chosenPort=chosenLink=traceOrigin=null;focusWires=true;reset();};
 const target=()=>mode==='splice'?chosenPeer:chosenPort;
 const faceSelect=E('select',{'data-visual-face':'','aria-label':L('Panel face','سمت پنل')},...['rear','front'].map(value=>E('option',{value,text:faceName(value)})));faceSelect.value=face;
 const modeSelect=E('select',{'data-visual-mode':'','aria-label':L('Connection type','نوع اتصال')},E('option',{value:'termination',text:L('Core ↔ panel socket','کور ↔ سوکت پنل')}),E('option',{value:'splice',text:L('Splice: core ↔ core','فیوژن: کور ↔ کور')}),E('option',{value:'patch-cord',text:L('Patch cord · A ↔ B','پچ‌کورد · A ↔ B')}));
 const instructions=E('p',{'data-visual-instructions':''});
 const patchDetails=E('section',{'data-visual-patch-details':'',class:'fp-connection-editor'},E('h4',{text:L('Patch cord · one recorded strand, two ends','پچ‌کورد · یک رشته ثبت‌شده، دو سر')}),
  E('p',{class:'fp-muted',text:L('Choose simplex or an explicit duplex mapping. For duplex select the first socket of each adapter (odd port = lane A; the next = B) and review both lines. These are recorded lane labels, not measured optical polarity or TX/RX. Internal panel continuity is never inferred.','simplex یا نگاشت صریح duplex را انتخاب کنید. در duplex سوکت اول هر آداپتور را انتخاب کنید (پورت فرد = رشته A، پورت بعدی = B) و هر دو خط را بررسی کنید. این‌ها برچسب ثبت رشته‌اند، نه تأیید قطبیت نوری یا TX/RX؛ اتصال داخلی پنل فرض نمی‌شود.')}));
 const patchInputs=E('div',{class:'fp-connection-inputs'});patchDetails.append(patchInputs);
 for(const [name,en,fa,options] of [['code','Patch cord code','کد پچ‌کورد'],['name','Patch cord name','نام پچ‌کورد'],['fiberType','Fiber type','نوع فیبر',['SM','MM']],['lengthM','Recorded length (m), optional','طول ثبت‌شده (متر)، اختیاری'],['connectorA','Connector at end 1','کانکتور سر ۱',patchConnectors],['connectorB','Connector at end 2','کانکتور سر ۲',patchConnectors]]){
  const attrs={'data-visual-patch-field':name,'aria-label':L(en,fa)},input=options?E('select',attrs,E('option',{value:'',text:L('Choose…','انتخاب…')}),...options.map(value=>E('option',{value,text:value}))):E('input',{...attrs,type:name==='lengthM'?'number':'text',...(name==='lengthM'?{min:.01,max:100000,step:.01}:{maxLength:name==='code'?64:120})});
  input.oninput=()=>updateActions();patchFields[name]=input;patchInputs.append(E('label',{},L(en,fa),input));
 }
 patchFields.mapping=E('select',{'data-visual-patch-field':'mapping','aria-label':L('Strand mapping','نگاشت رشته‌ها')},E('option',{value:'',text:L('Simplex · one strand','Simplex · یک رشته')}),E('option',{value:'crossed',text:'Duplex · A→B / B→A'}),E('option',{value:'straight',text:'Duplex · A→A / B→B'}));
 patchFields.mapping.onchange=()=>{updateActions();};patchInputs.prepend(E('label',{},L('Strand mapping','نگاشت رشته‌ها'),patchFields.mapping));
 const allWires=btn(L('Show all lines','نمایش همه خطوط'),()=>{focusWires=false;draw();},{'data-visual-all-wires':'',disabled:true});
 const wireLegend=E('p',{class:'fp-wire-legend'},E('span',{class:'fp-wire-sample'}),L(' Saved',' ثبت‌شده'),E('span',{class:'fp-wire-sample fp-wire-dashed'}),L(' Draft',' پیش‌نویس'),L(' · Select a connected endpoint to highlight its line. Each splice uses both recorded core colors.',' · برای برجسته کردن یک خط، سر متصل را انتخاب کنید. رنگ دو سمت فیوژن بر اساس رنگ ثبت‌شده کورهاست.'));
 const splitterButton=btn(L('Physical splitters','اسپلیترهای فیزیکی'),()=>{
  if(!active()||busy||!data||drafts.length||hasText()||midPending())return;
  openSplitters({E,btn,L,request,base,data,editable:isEditable(),mount:dialog,owns:active,refresh:()=>load(),trace:async a=>{await load();if(active()){traceOrigin=a;updateActions();traceButton.click();trace.scrollIntoView({block:'nearest'});}}});
 },{'data-open-splitters':'',disabled:true});
 const close=btn(L('Close','بستن'),()=>{if(!busy&&canClose())dialog.close();},{'data-visual-close':''});
 const reload=btn(L('Refresh and review drafts','تازه‌سازی و بررسی پیش‌نویس‌ها'),()=>{if(!busy)load('',true);},{'data-visual-refresh':''});
 const save=btn(L('Save all connections','ذخیره همه اتصال‌ها'),async()=>{
  if(busy||!active()||!drafts.length||uncertain||!isEditable()||drafts.some(d=>d.error)||hasText())return;
  // Recheck the local snapshot; the server repeats all checks in one transaction.
  validateDrafts();if(drafts.some(d=>d.error)){render();return;}
  const body={connections:drafts.map(d=>d.payload)};setBusy(true);
  try{const r=await request(base+'/batches',{method:'POST',body:JSON.stringify(body)});if(!active())return;
   if(r.atomic!==true||r.count!==draftCount(drafts))throw new Error('Unexpected save response');
   drafts=[];await load(L('All connections saved. Solid lines and table rows are stored records.','همه اتصال‌ها ذخیره شدند؛ خطوط پیوسته و ردیف‌های ثبت‌شده از سرور خوانده شده‌اند.'));
  }catch(e){if(active()){
   // An interrupted response may follow a commit. Never retry automatically.
   uncertain=true;await load(L('Save not confirmed. Refresh and review the table before another save: ','ذخیره تأیید نشد؛ قبل از ذخیره مجدد، اطلاعات را تازه‌سازی و جدول را بررسی کنید: ')+e.message);
  }}finally{setBusy(false);}
 },{disabled:true,'data-visual-save':'',class:'btn primary'});
 const undo=btn(L('Undo last pair','برگشت آخرین جفت'),()=>{if(!busy&&isEditable()&&drafts.length){const d=drafts.pop();if(editing===d)clearText();validateDrafts();render();}},{'data-visual-undo':''});
 const traceButton=btn(L('Trace both directions','ردیابی دو جهت'),async()=>{
  if(!active()||busy||!traceOrigin)return;dialog.dataset.handoffSensitive='true';const n=++traceTicket;trace.replaceChildren();
  const origin=traceOrigin,query=origin.cutId?{cutId:origin.cutId,cutSide:origin.cutSide}:origin.panelId?{panelId:origin.panelId,port:origin.port,face:origin.panelFace}:{cableId:origin.cableId,endSide:origin.endSide,core:origin.core};
  try{const r=await request(base+'/trace?'+new URLSearchParams(query));if(!active()||n!==traceTicket)return;if(!r.containsHandoff)delete dialog.dataset.handoffSensitive;
   const sensitiveRequest=(...args)=>{dialog.dataset.handoffSensitive='true';return request(...args);};
   trace.append(...r.directions.map((d,i)=>E('section',{},E('h4',{text:L('Direction ','جهت ')+(i+1)}),
    E('ol',{},...d.hops.map(h=>E('li',{'data-visual-hop':h.kind,text:h.kind==='cable'?h.code+' / '+h.core+' · '+L('Core color: ','رنگ کور: ')+colorName(h.coreColor)+(h.tube==null?'':' · '+L('Tube ','تیوب ')+h.tube+' '+colorName(h.tubeColor))+' · '+h.steps.map(s=>s.code).join(' → '):h.kind==='panel'?h.code+' / '+h.port+' · '+faceName(h.face):h.kind==='adapter'?L('Recorded internal adapter','آداپتور داخلی ثبت‌شده')+' / '+h.port:h.kind==='handoff'?L('Boundary ','مرز اتصال ')+h.code+' · '+(h.continued?L('Authorized continuation','ادامه مجاز'):L('Continuation in another company','ادامه در شرکت دیگر')):h.kind==='splitter'?L('Splitter ','اسپلیتر ')+h.code+' · '+(h.fromPort===0?'IN':'OUT '+h.fromPort)+' → '+(h.toPort===0?'IN':'OUT '+h.toPort):h.kind==='patch-cord'?L('Patch cord ','پچ‌کورد ')+h.code+(h.duplex?' · Duplex '+h.duplex.code+' · '+h.fromLane+' → '+h.toLane:'')+' · '+h.name+' · '+h.fromConnector+' → '+h.toConnector+(h.lengthM===null?'': ' · '+h.lengthM+' m'):L('Recorded splice','فیوژن ثبت‌شده')+(h.cassette?' · '+h.cassette.code+' / '+h.cassette.position:'')}))),
    E('p',{'data-visual-trace-reason':d.reason,text:L('Trace stops: ','توقف ردیابی: ')+L({'splitter-open':'Open splitter port','splitter-stale':'Splitter attachment needs route review','splitter-limit':'Branch trace limit','midspan-cut':'Recorded open intermediate core','midspan-stale':'Intermediate cut requires route review'}[d.reason]||d.reason,{'panel':'پیوستگی بعدی پنل ثبت نشده','handoff-boundary':'ادامه در شرکت دیگر؛ مجوز ردیابی وجود ندارد','unconnected':'اتصال ثبت نشده','adapter-disconnected':'آداپتور قطع است','face-unknown':'سمت نامشخص','route-changed':'مسیر تغییر کرده','splitter-open':'پورت باز اسپلیتر','splitter-stale':'اتصال اسپلیتر نیازمند بازبینی مسیر','splitter-limit':'محدودیت ردیابی شاخه‌ها','midspan-cut':'کور باز در محل برش میانی ثبت شده','midspan-stale':'برش میانی نیازمند بازبینی مسیر است','route-unavailable':'مسیر نامشخص','loop':'حلقه','limit':'محدودیت'}[d.reason]||d.reason)}))));
   for(const [i,d] of r.directions.entries()){const items=trace.children[i].querySelectorAll('[data-visual-hop]');for(const [j,h] of d.hops.entries())if(h.kind==='cable'&&colors.includes(h.coreColor)){items[j].dataset.visualCoreColor=h.coreColor;items[j].style.setProperty('--trace-color',palette[colors.indexOf(h.coreColor)]);}}
   for(const [i,d] of r.directions.entries())if(!r.containsSplitter&&d.hops.some(h=>['cable','patch-cord'].includes(h.kind)))trace.children[i].append(distanceLocator({E,btn,L,request:sensitiveRequest,path:base+'/trace',params:query,index:i,owns:()=>active()&&n===traceTicket}));
   if(r.containsSplitter)trace.append(E('p',{text:L('Branched splitter route; a single OTDR location cannot be inferred.','مسیر شاخه‌دار اسپلیتر؛ محل یکتای OTDR قابل استنتاج نیست.')}));
   if(r.directions.some(d=>d.hops.some(h=>h.kind==='cable')))trace.append(btn(L('Show trace on maps','نمایش مسیر روی نقشه‌ها'),()=>openTraceMaps({E,btn,L,request:sensitiveRequest,pointId,query,owns:()=>active()&&n===traceTicket,mount:dialog}),{'data-open-trace-maps':''}));
  }catch(e){if(active()&&n===traceTicket){delete dialog.dataset.handoffSensitive;status.textContent=e.message;}}
 },{disabled:true,'data-visual-run-trace':''});
 const remove=btn(L('Disconnect selected connection','قطع اتصال انتخاب‌شده'),async()=>{
  if(!active()||busy||!isEditable()||!chosenLink||drafts.length||hasText()||normalBlocked())return;
  const link=chosenLink;if(!confirm(L('Disconnect only this recorded connection? Cables and routes stay.\n','فقط همین اتصال ثبت‌شده قطع شود؟ کابل و مسیر حفظ می‌شوند.\n')+label({...link.a,panelFace:link.a.panelFace??link.panelFace})+' ↔ '+label({...link.b,panelFace:link.b.panelFace??link.panelFace})))return;
  setBusy(true);try{await request(base+'/connections/'+link.id,{method:'DELETE'});if(active())await load(L('Connection removed; cable and route preserved.','اتصال قطع شد؛ کابل و مسیر حفظ شدند.'));}catch(e){if(active())await load(e.message);}finally{setBusy(false);}
 },{disabled:true,'data-visual-disconnect':''});
 const rangeFirst=E('input',{type:'number',min:1,max:10000,value:1,'data-visual-range-first':'','aria-label':L('First source core','اولین کور مبدأ')}),rangeLast=E('input',{type:'number',min:1,max:10000,value:12,'data-visual-range-last':'','aria-label':L('Last source core','آخرین کور مبدأ')}),rangeTarget=E('input',{type:'number',min:1,max:10000,value:1,'data-visual-range-target':'','aria-label':L('First destination core or port','اولین کور یا پورت مقصد')});
 const rangeAdd=btn(L('Add range to drafts','افزودن بازه به پیش‌نویس'),()=>{
  if(busy||!isEditable())return;
  try{const a=data.ends.find(e=>endKey(e)===selections.a),b=mode==='splice'?data.ends.find(e=>endKey(e)===selections.b):chosenPort;
   if(!a||!b)throw new Error('endpoint');const first=Number(rangeFirst.value),last=Number(rangeLast.value),start=Number(rangeTarget.value),n=Math.abs(last-first)+1;
   queue({a:cableSpec({...a,core:first},last),b:mode==='splice'?cableSpec({...b,core:start},start+n-1):panelSpec({...b,port:start},start+n-1)});
  }catch(e){status.textContent=errorText(e);}
 },{'data-visual-range-add':''});
 faceSelect.onchange=()=>{if(busy)return;face=faceSelect.value;clearSelection();render();};
 modeSelect.onchange=()=>{if(busy||hasText()){modeSelect.value=mode;textStatus.textContent=errorText(new Error('text-pending'));return;}mode=modeSelect.value;clearSelection();status.textContent='';render();};
 const textA=E('input',{'data-connection-text':'a','aria-label':L('Source endpoint','شناسه سر مبدأ'),list:'fp-text-a-'+pointId,autocomplete:'off',dir:'auto'}),textB=E('input',{'data-connection-text':'b','aria-label':L('Destination endpoint','شناسه سر مقصد'),list:'fp-text-b-'+pointId,autocomplete:'off',dir:'auto'});
 const listA=E('datalist',{id:'fp-text-a-'+pointId}),listB=E('datalist',{id:'fp-text-b-'+pointId});
 const textStatus=E('p',{'data-connection-text-status':'',role:'status'}),paste=E('textarea',{'data-connection-paste':'','aria-label':L('Paste two columns: source and destination','چسباندن دو ستون: مبدأ و مقصد'),rows:4,dir:'auto',placeholder:'ANBAR/end/44\tEDARI/start/44'});
 const textAdd=btn(L('Add pair to table','افزودن جفت به جدول'),()=>{
  if(busy||!active()||!isEditable()||!catalog||bulkReferences.size)return;
  try{const p={a:resolveConnectionEnd(catalog,textA.value,mode!=='patch-cord'),b:resolveConnectionEnd(catalog,textB.value)};
   if(mode==='patch-cord')p.patchCord=patchData();
   if(editingSaved)p.replace=structuredClone(editingSaved);
   else if(editing?.payload.replace)p.replace=structuredClone(editing.payload.replace);
   queueMany([p],editing,true);clearText();updateActions();}catch(e){textStatus.textContent=errorText(e);}
 },{'data-connection-text-add':''});
 const textCancel=btn(L('Clear text / cancel edit','پاک‌کردن متن / لغو ویرایش'),()=>{if(!busy){clearText();render();}},{'data-connection-text-cancel':''});
 const pasteAdd=btn(L('Add pasted pairs to table','افزودن جفت‌های چسبانده‌شده به جدول'),()=>{
  if(busy||!active()||!isEditable()||!catalog||editing||editingSaved||bulkReferences.size)return;
  try{queueMany(parseConnectionRows(catalog,paste.value),null,true);paste.value='';textStatus.textContent='';updateActions();}catch(e){textStatus.textContent=(e.line||e.row?L('Row ','ردیف ')+(e.line||e.row)+': ':'')+errorText(e);}
 },{'data-connection-paste-add':''});
 const bulkText=E('textarea',{'data-saved-bulk-text':'','aria-label':L('Saved edits: ID, source, destination','ویرایش گروهی: شناسه، مبدأ، مقصد'),rows:5,dir:'ltr'});
 const bulkStatus=E('p',{'data-saved-bulk-status':'',role:'status'});
 const bulkPrepare=btn(L('Edit selected saved rows','ویرایش گروهی ردیف‌های منتخب'),()=>{
  if(busy||!active()||!isEditable()||hasText()||!catalog||!bulkSelected.size)return;
  try{
   const ready=prepareSavedConnectionRows(catalog,data.links,[...bulkSelected]);
   bulkReferences=ready.references;bulkText.value=ready.text;bulkStatus.textContent='';render();bulkText.focus();bulkText.scrollIntoView({block:'nearest'});
  }catch(e){bulkStatus.textContent=errorText(e);}
 },{'data-saved-bulk-prepare':''});
 const bulkAdd=btn(L('Queue all saved edits','افزودن همه ویرایش‌ها به صف'),()=>{
  if(busy||!active()||!isEditable()||!catalog||!bulkReferences.size)return;
  try{
   // One validation for the entire pasted set permits swaps of occupied
   // destinations only when their original rows are also being replaced.
   queueMany(parseSavedConnectionRows(catalog,bulkReferences,bulkText.value),null,true);
   clearText();render();
  }catch(e){bulkStatus.textContent=(e.line||e.row?L('Row ','ردیف ')+(e.line||e.row)+': ':'')+errorText(e);}
 },{'data-saved-bulk-add':''});
 const bulkCount=E('span',{'data-saved-bulk-count':'','aria-live':'polite'});
 const bulkClear=btn(L('Cancel group edit','لغو ویرایش گروهی'),()=>{if(!busy){clearText();render();}},{'data-saved-bulk-cancel':''});
 const bulkInput=E('div',{'data-saved-bulk-input':'',hidden:true},E('p',{text:L('Keep column 1 (saved connection ID) unchanged. Edit source and destination in columns 2 and 3; paste all selected rows back using Tab-separated columns. Nothing is written until Save all.','ستون اول (شناسه اتصال ذخیره‌شده) را تغییر ندهید. مبدأ و مقصد را در ستون‌های دوم و سوم اصلاح کنید؛ همه ردیف‌های منتخب را با Tab بچسبانید. تا ذخیره همه، چیزی ثبت نمی‌شود.')}),bulkText,E('div',{class:'fp-toolbar'},bulkAdd,bulkClear));
 const bulkEditor=E('section',{class:'fp-connection-editor','data-saved-bulk-editor':''},E('div',{class:'fp-toolbar'},bulkPrepare,bulkCount),E('p',{class:'fp-muted',text:L('Select saved splices or terminations in the table for a single spreadsheet edit. Patch cords use their own editor.','برای اصلاح یکباره در جدول، فیوژن‌ها یا اتصال‌های پنل ثبت‌شده را انتخاب کنید. پچ‌کوردها ویرایشگر جداگانه دارند.')}),bulkInput,bulkStatus);
 bulkText.oninput=()=>updateActions();
 const conversionNotice=E('p',{'data-connection-conversion-notice':'',role:'status',class:'fp-muted',hidden:true});
 const editor=E('section',{class:'fp-connection-editor','data-connection-editor':''},E('h4',{text:L('Type or draw · one connection table','تایپ یا ترسیم · یک جدول اتصال')}),
  E('p',{'data-cable-entry-help':'',class:'fp-muted',text:L('Choose a suggestion or type code/end/core (ANBAR/end/44), or panel/face/port (PP-24/rear/1). start/end name recorded cable ends; front/rear name panel faces. Names alone cannot identify an endpoint.','از پیشنهادها انتخاب کنید یا کد/سر/کور (ANBAR/end/44) و برای پنل کد/سمت/پورت (PP-24/rear/1) بنویسید. start/end ابتدای/انتهای کابل و front/rear جلو/پشت پنل است. نام به‌تنهایی شناسه سر اتصال نیست.')}),
  E('p',{'data-cable-entry-help':'',class:'fp-muted',text:L('Edit a saved row using text or clicks, then add the change to the queue. The original stays connected until Save all succeeds. Undo cancels only the proposed change; splice cassette positions are kept when editing a splice without changing its type.','ردیف ذخیره‌شده را با متن یا کلیک ویرایش و تغییر را به صف اضافه کنید. اتصال قبلی تا موفقیت «ذخیره همه» برقرار می‌ماند. برگشت فقط تغییر پیشنهادی را لغو می‌کند؛ در ویرایش فیوژن بدون تغییر نوع، جای کاست حفظ می‌شود.')}),
  conversionNotice,E('div',{class:'fp-connection-inputs'},E('label',{},L('Source endpoint','شناسه سر مبدأ'),textA,listA),E('label',{},L('Destination endpoint','شناسه سر مقصد'),textB,listB)),
  E('div',{class:'fp-toolbar'},textAdd,textCancel),E('details',{'data-connection-paste-box':''},E('summary',{text:L('Paste pairs from two spreadsheet columns','چسباندن جفت‌ها از دو ستون جدول')}),E('p',{text:L('One pair per line, separated by a Tab. All rows must be valid; nothing is written until Save all.','هر خط یک جفت؛ دو ستون با Tab جدا شوند. همه ردیف‌ها باید معتبر باشند؛ تا «ذخیره همه» چیزی ثبت نمی‌شود.')}),paste,pasteAdd),textStatus);
 const search=E('input',{type:'search','data-connection-search':'','aria-label':L('Search connections','جستجوی اتصال‌ها'),placeholder:L('Search name, code, core or status','جستجوی نام، کد، کور یا وضعیت')}),shown=E('span',{'data-connection-shown':'','aria-live':'polite'});
 const table=E('div',{class:'fp-visual-table'},E('table',{},E('caption',{text:L('Connections · saved records and unsaved drafts','اتصال‌ها · ثبت‌شده‌ها و پیش‌نویس‌های ذخیره‌نشده')}),E('thead',{},E('tr',{},...['Point / operation','Source','Destination','Status','Action'].map((en,i)=>E('th',{scope:'col',text:L(en,['نقطه / عمل','مبدأ','مقصد','وضعیت','عملیات'][i])})))),rows));
 textA.oninput=()=>{suggestions();updateActions();};textB.oninput=textA.oninput;paste.oninput=()=>updateActions();search.oninput=()=>renderTable();
 // Independent, explicit documentation of an open intermediate core. This
 // never writes a splice, changes route geometry or touches physical equipment.
 const midSelect=E('select',{'data-midspan-cable':'','aria-label':L('Passing cable occurrence','کابل عبوری و محل عبور')}),
  midFirst=E('input',{type:'number',min:1,value:1,'data-midspan-first':''}),midLast=E('input',{type:'number',min:1,value:1,'data-midspan-last':''}),
  midRows=E('div',{'data-midspan-rows':''});
 const midPending=()=>midDrafts.length>0||midUnknown;
 const normalBlocked=()=>midPending();
 const midBlocked=()=>busy||!active()||!isEditable()||uncertain||drafts.length>0||hasText();
 const midWrite=async(path,options,message)=>{
  if(midBlocked()||midPending())return;
  setBusy(true);try{await request(base+'/midspan'+path,options);if(active())await load(message);}
  catch(e){if(active())await load(e.message);}finally{setBusy(false);}
 };
 const midAdd=btn(L('Record open cores','ثبت کورهای باز'),()=>{
  const c=data?.midspan.candidates.find(c=>c.cableId+':'+c.stepId===midSelect.value);
  const first=Number(midFirst.value),last=Number(midLast.value);
  if(!c||!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<1||last<first||last>c.profile.total||last-first>=288){status.textContent=L('Choose a valid core range (max 288).','بازه معتبر کور (حداکثر ۲۸۸) انتخاب کنید.');return;}
  if(midBlocked()||midPending()||!confirm(L('Record the selected cores as open at this occurrence? This is a documentation change only.','کورهای انتخاب‌شده در این محل باز ثبت شوند؟ فقط مستندات تغییر می‌کنند.')))return;
  midWrite('',{method:'POST',body:JSON.stringify({cableId:c.cableId,routeId:c.routeId,routeRevision:c.routeRevision,stepId:c.stepId,first,last})},L('Open cores recorded. Other cores and the route are unchanged.','کورهای باز ثبت شدند؛ مسیر و سایر کورها بدون تغییرند.'));
 },{'data-midspan-add':''});
 const midForm=E('div',{class:'fp-toolbar'},E('label',{},L('Cable / occurrence','کابل / محل عبور'),midSelect),E('label',{},L('First core','از کور'),midFirst),E('label',{},L('Last core','تا کور'),midLast),midAdd);

 const spliceCut=E('select',{'data-midsplice-cut':'','aria-label':L('Recorded cut core / occurrence','کور برش‌خورده / محل عبور')}),spliceSide=E('select',{'data-midsplice-side':'','aria-label':L('Cut side','سمت برش')},E('option',{value:'before',text:L('Toward previous point','سمت نقطه قبلی')}),E('option',{value:'after',text:L('Toward next point','سمت نقطه بعدی')})),
  spliceLast=E('input',{type:'number',min:1,value:1,'data-midsplice-last':''}),spliceEnd=E('select',{'data-midsplice-end':'','aria-label':L('Other cable end','سر کابل دیگر')}),spliceFirst=E('input',{type:'number',min:1,value:1,'data-midsplice-first':''}),
  spliceSummary=E('p',{'data-midsplice-summary':'','aria-live':'polite'}),spliceRows=E('div',{'data-midsplice-rows':''}),midQueueRows=E('tbody',{'data-midsplice-drafts':''}),midMessage=E('p',{role:'status','data-midsplice-message':''});
 const cutSideName=side=>side==='before'?L('toward previous point','سمت نقطه قبلی'):L('toward next point','سمت نقطه بعدی');
 const occurrenceFor=c=>data?.midspan.candidates.find(x=>x.stepId===c?.stepId&&x.cableId===c?.cableId);
 const selectedCut=()=>data?.midspan.cuts.find(c=>c.id===spliceCut.value&&!c.stale);
 const occurrenceKey=(e,side)=>'cut:'+e.stepId+':'+e.cableId+':'+side;
 const cutTargets=()=> (data?.midspan.candidates||[]).filter(e=>data.midspan.cuts.some(c=>!c.stale&&c.cableId===e.cableId&&c.stepId===e.stepId)).flatMap(e=>['before','after'].map(cutSide=>({...e,cutSide})));
 const panelTargets=()=> (data?.panels||[]).flatMap(p=>['rear','front'].map(panelFace=>({...p,panelId:p.id,panelFace,panelRevision:p.revision})));
 const targetTotal=e=>e.panelId?e.adapters*(e.duplex?2:1):e.profile.total;
 const targetKey=e=>e.panelId?'panel:'+e.panelId+':'+e.panelFace:e.cutSide?occurrenceKey(e,e.cutSide):endKey(e);
 const targets=()=>[...(data?.ends||[]),...cutTargets(),...panelTargets()].filter(e=>e.panelId||e.cableId!==selectedCut()?.cableId);
 const selectedEnd=()=>targets().find(e=>targetKey(e)===spliceEnd.value);
 const cutDescription=c=>{const o=occurrenceFor(c);return c.code+' · '+L('Core ','کور ')+c.core+(o?' · '+o.previousCode+' → '+o.nextCode+' · #'+(o.position+1):'');};
 const cutKey=(id,side)=>id+':'+side;
 const midKey=e=>e?.cutId?cutKey(e.cutId,e.cutSide):e?key(e):'';
 const pairKeys=p=>[cutKey(p.cutId,p.cutSide),midKey(p.end)];
 const pairKey=p=>pairKeys(p).join('|');
 const midLabel=e=>e.cutId?((data?.midspan.cuts.find(c=>c.id===e.cutId)?.code||e.code||e.cableId)+' / '+L('Core ','کور ')+e.core+' · '+cutSideName(e.cutSide)):label(e);
 const cutIdentity=c=>[c.cableId,c.routeId,c.routeRevision,c.stepId,c.core].join(':');
 const exactEnd=(a,b)=>a&&b&&['cableId','endSide','routeId','routeRevision','stepId'].every(k=>a[k]===b[k]);
 const findSavedCut=(c,side)=>c&&data?.midspanSplices?.splices.find(l=>[l.a,l.b].some(e=>e.cutId===c.id&&e.cutSide===side));
 const targetFrom=e=>e.panelId?panelTargets().find(p=>p.panelId===e.panelId&&p.panelFace===e.panelFace&&p.panelRevision===e.panelRevision):e.cutId?cutTargets().find(x=>x.cableId===e.cableId&&x.stepId===e.stepId&&x.cutSide===e.cutSide):data?.ends.find(x=>exactEnd(e,x));
 const targetCut=(e,n)=>data?.midspan.cuts.find(c=>!c.stale&&c.cableId===e.cableId&&c.stepId===e.stepId&&c.core===n);
 const cutEnd=(c,side)=>({...c,cutId:c.id,cutSide:side});
 const sameTarget=(a,b)=>a.panelId?!!b.panelId&&key(a)===key(b):a.cutId?!!b.cutId&&a.cutId===b.cutId&&a.cutSide===b.cutSide&&cutIdentity(a)===cutIdentity(b):!b.cutId&&exactEnd(a,b)&&a.core===b.core;
 const makePair=(c,side,e,n)=>{
  const peer=e.cutSide?targetCut(e,n):null;if(e.cutSide&&!peer)return null;
  return {cutId:c.id,cutSide:side,cutIdentity:cutIdentity(c),end:peer?cutEnd(peer,e.cutSide):e.panelId?{panelId:e.panelId,panelFace:e.panelFace,panelRevision:e.panelRevision,port:n}:{...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]])),core:n}};
 };
 function pairError(p,queue=[]){
  if(!p)return L('Record the destination cut first.','ابتدا برش کور مقصد را ثبت کنید.');
  const c=data?.midspan.cuts.find(c=>c.id===p.cutId&&!c.stale),e=targetFrom(p.end);
  const peer=p.end.cutId?data?.midspan.cuts.find(x=>!x.stale&&x.id===p.end.cutId&&cutIdentity(x)===cutIdentity(p.end)):null;
  const n=p.end.panelId?p.end.port:p.end.core;
  if(!c||!e||p.cutIdentity!==cutIdentity(c)||c.cableId===e.cableId||!Number.isSafeInteger(n)||n<1||n>targetTotal(e)||(p.end.cutId&&!peer))return L('Endpoint changed; remove and select again.','سر اتصال تغییر کرده؛ حذف و دوباره انتخاب کنید.');
  if(findSavedCut(c,p.cutSide)||(peer?findSavedCut(peer,p.end.cutSide):occupied(p.end)||midOccupied(p.end)||boundaryAt(p.end))||queue.some(q=>pairKeys(q).some(k=>pairKeys(p).includes(k))))return L('A cut side or destination is occupied.','سمت برش یا کور مقصد اشغال است.');
  return '';
 }
 function addMidPairs(pairs){
  if(midBlocked()||midUnknown||!pairs?.length)return;
  const next=[...midDrafts];for(const p of pairs){const error=pairError(p,next);if(error||next.length>=288){midMessage.textContent=error||L('Maximum 288 draft pairs.','حداکثر ۲۸۸ جفت پیش‌نویس.');return;}next.push(p);}
  midDrafts=next;midSelected=null;midFocus=null;midMessage.textContent=L('Pair(s) queued. Select another pair or save once.','جفت‌ها در صف قرار گرفتند؛ جفت بعدی را انتخاب کنید یا یکجا ذخیره کنید.');render();
 }
 const spliceWrite=async(path,options,message)=>{
  if(midBlocked()||midPending())return;
  setBusy(true);try{await request(base+'/midspan-splices'+path,options);if(active())await load(message);}
  catch(e){if(active())await load(errorText(e));}finally{setBusy(false);}
 };
 function splicePairs(){
  const cut=selectedCut(),last=Number(spliceLast.value),first=Number(spliceFirst.value),end=selectedEnd();
  if(!cut||!end||cut.cableId===end.cableId||!Number.isSafeInteger(last)||last<cut.core||last-cut.core>=288||!Number.isSafeInteger(first)||first<1||first+last-cut.core>targetTotal(end))return null;
  const pairs=[];
  for(let n=cut.core;n<=last;n++){
   const c=data.midspan.cuts.find(x=>!x.stale&&x.cableId===cut.cableId&&x.stepId===cut.stepId&&x.core===n);
   if(!c)return null;const p=makePair(c,spliceSide.value,end,first+n-cut.core);
   if(pairError(p,[...midDrafts,...pairs]))return null;pairs.push(p);
  }
  return midDrafts.length+pairs.length<=288?pairs:null;
 }
 const spliceAdd=btn(L('Add range to drafts','افزودن بازه به پیش‌نویس'),()=>addMidPairs(splicePairs()),{'data-midsplice-range-add':''});
 const spliceSave=btn(L('Save intermediate connections','ذخیره اتصال‌های میانی'),async()=>{
  if(midBlocked()||midUnknown||!midDrafts.length||midDrafts.some((p,i)=>pairError(p,midDrafts.slice(0,i))))return;
  const payload=midDrafts.map(({cutIdentity,...p})=>({...p,end:p.end.cutId?{cutId:p.end.cutId,cutSide:p.end.cutSide}:p.end}));setBusy(true);
  try{const r=await request(base+'/midspan-splices',{method:'POST',body:JSON.stringify({pairs:payload})});if(!active())return;if(r.atomic!==true||r.count!==payload.length)throw Error('Unexpected save response');midDrafts=[];midMessage.textContent='';await load(L('Intermediate connections saved. The opposite cut sides remain independent.','اتصال‌های میانی ذخیره شدند؛ سمت دیگر هر برش مستقل باقی ماند.'));}
  catch(e){if(active()){midUnknown=true;await load(L('Save not confirmed. Refresh and review before any retry: ','ذخیره تأیید نشد؛ پیش از تلاش مجدد، تازه‌سازی و بررسی کنید: ')+errorText(e));}}finally{setBusy(false);}
 },{'data-midsplice-save':'',class:'btn primary'});
 const midBoard=E('div',{class:'fp-visual-board fp-midsplice-board','data-midsplice-board':'',dir:'ltr'}),midA=E('div',{class:'fp-visual-assets'}),midB=E('div',{class:'fp-visual-assets'}),midSvg=document.createElementNS(svg.namespaceURI,'svg');
 midSvg.setAttribute('class','fp-midsplice-wires');midSvg.setAttribute('aria-hidden','true');midBoard.append(midA,midB,midSvg);
 const midCount=E('strong',{'data-midsplice-count':'','aria-live':'polite'});
 const midFocusStatus=E('span',{'data-midsplice-focus-status':'','aria-live':'polite'});
 const midShowAll=btn(L('Show all wires','نمایش همهٔ خطوط'),()=>{midFocus=null;spliceActions();},{'data-midsplice-show-all':''});
 const midUndo=btn(L('Undo last pair','برگشت آخرین جفت'),()=>{if(!busy&&isEditable()&&!midUnknown){midDrafts.pop();midSelected=null;midFocus=null;render();}},{'data-midsplice-undo':''});
 const midDiscard=btn(L('Discard drafts','لغو پیش‌نویس‌ها'),()=>{if(!busy&&isEditable()&&!midUnknown){midDrafts=[];midSelected=null;midFocus=null;midMessage.textContent='';render();}},{'data-midsplice-discard':''});
 const spliceForm=E('div',{class:'fp-toolbar'},E('label',{},L('Cut core / occurrence','کور برش‌خورده / محل عبور'),spliceCut),E('label',{},L('Cut side','سمت برش'),spliceSide),
  E('label',{},L('Destination cable / cut / panel socket','مقصد: کابل دیگر / سمت برش / سوکت پنل'),spliceEnd));
 const rangeForm=E('div',{class:'fp-toolbar','data-midsplice-range':''},E('label',{},L('Through core','تا کور'),spliceLast),E('label',{},L('Destination core or socket starts at','کور یا سوکت مقصد از'),spliceFirst),spliceAdd,spliceSummary);
 const midQueue=E('div',{class:'fp-visual-table'},E('table',{},E('thead',{},E('tr',{},...['Source','Destination','Status','Action'].map((en,i)=>E('th',{text:L(en,['مبدأ','مقصد','وضعیت','عملیات'][i])})))),midQueueRows));
 const spliceRoot=E('section',{'data-midsplice-editor':'',hidden:true},E('h4',{text:L('Connect an intermediate cut to a cable or panel','اتصال برش میانی به کابل یا پنل')}),
  E('p',{text:L('Click a recorded open core on A, then a free core or panel socket on B. The cut side and panel face are explicit. Dashed = draft; solid = saved.','روی کور باز ثبت‌شده در A و سپس کور آزاد یا سوکت پنل در B کلیک کنید. سمت برش و سمت پنل مشخص است. خط‌چین پیش‌نویس، خط پیوسته ثبت‌شده است.')}),spliceForm,E('div',{class:'fp-toolbar'},midShowAll,midFocusStatus),midBoard,rangeForm,midMessage,midQueue,E('div',{class:'fp-toolbar'},midCount,midUndo,midDiscard,spliceSave),spliceRows);
 const midJump=btn(L('Passing cable / midspan splices','کابل عبوری / فیوژن برش میانی'),()=>midRoot.scrollIntoView({block:'start'}),{'data-midspan-jump':'',hidden:true});
 function selectMidCut(c){
  spliceCut.value=c.id;spliceLast.value=c.core;const o=occurrenceFor(c);if(o)midTubes.a=buildLayout({cableId:o.cableId,...o.profile}).find(t=>t.cores.some(x=>x.number===c.core))?.number??null;
  spliceTargets();
 }
 function inspectMidDraft(p){
  const c=data?.midspan.cuts.find(x=>x.id===p.cutId&&!x.stale),e=targetFrom(p.end);
  if(busy||!active()||!c||!e||pairError(p,midDrafts.filter(q=>q!==p))){midMessage.textContent=L('Needs route review.','نیازمند بازبینی مسیر.');return;}
  selectMidCut(c);spliceSide.value=p.cutSide;spliceEnd.value=targetKey(e);if(!e.panelId)midTubes.b=buildLayout({cableId:e.cableId,...e.profile}).find(t=>t.cores.some(x=>x.number===p.end.core))?.number??null;
  midSelected=null;midFocus=pairKey(p);spliceActions();
 }
 function inspectMid(l){
  const c=data?.midspan.cuts.find(x=>x.id===l.a.cutId&&!x.stale),e=targetFrom(l.b);
  if(!c||!e||l.stale){midMessage.textContent=L('Needs route review.','نیازمند بازبینی مسیر.');return;}
  clearSelection();selectMidCut(c);spliceSide.value=l.a.cutSide;spliceEnd.value=targetKey(e);if(!e.panelId)midTubes.b=buildLayout({cableId:e.cableId,...e.profile}).find(t=>t.cores.some(x=>x.number===l.b.core))?.number??null;midSelected=null;midFocus=l.id;spliceActions();
 }
 function midCoreBank(into,role,cable,cut,end){
  const isA=role==='a',isCut=isA||!!end?.cutSide,side=isA?spliceSide.value:end?.cutSide,layout=buildLayout({cableId:cable.cableId,...cable.profile}),direct=cable.profile.construction==='direct';
  if(direct)midTubes[role]=null;else if(!layout.some(t=>t.number===midTubes[role]))midTubes[role]=layout[0].number;
  const t=layout.find(t=>t.number===midTubes[role]),section=E('section',{class:'fp-visual-cable','data-midsplice-side-bank':role},E('h4',{text:role.toUpperCase()+' · '+cable.code+' · '+cable.profile.total+' '+L('cores','کور')+' · '+(isCut?(side==='before'?cable.previousCode:cable.nextCode):(end.endSide==='start'?L('start','ابتدا'):L('end','انتها')))}));
  const profile=E('div',{class:'fp-midsplice-profile'});
  if(!direct){const cross=E('div',{class:'fp-visual-cross','aria-label':L('Cable cross section','مقطع کابل')});for(const [i,t] of layout.entries()){
   const angle=2*Math.PI*i/layout.length-Math.PI/2,ring=layout.length===1?0:38;
   const b=btn(String(t.number),()=>{midTubes[role]=t.number;midFocus=null;if(isA)midSelected=null;spliceActions();},{'data-midsplice-tube':t.number,'data-midsplice-bank':role,'aria-pressed':String(t.number===midTubes[role]),'aria-label':L('Tube ','تیوب ')+t.number+' · '+colorName(t.color)+(t.marker?' · '+t.marker:''),style:'--tube-color:'+palette[colors.indexOf(t.color)]+';left:'+(50+ring*Math.cos(angle))+'%;top:'+(50+ring*Math.sin(angle))+'%'});
   for(const [j,c] of t.cores.entries()){const r=t.cores.length===1?0:37,a=2*Math.PI*j/t.cores.length;b.append(E('i',{'aria-hidden':'true',style:'background:'+palette[colors.indexOf(c.color)]+';left:'+(50+r*Math.cos(a))+'%;top:'+(50+r*Math.sin(a))+'%'}));}cross.append(b);
  }profile.append(cross);}
  profile.append(E('p',{text:direct?L('Direct numbered cores · no tube','کورهای مستقیم شماره‌دار · بدون تیوب'):L('Tube ','تیوب ')+t.number+' · '+colorName(t.color)+' · '+t.cores[0].number+'–'+t.cores.at(-1).number}));section.append(profile);
  const bank=E('div',{class:'fp-visual-cores','data-midsplice-core-bank':role,...(direct?{'data-midsplice-direct':role}:{})});
  for(const x of t.cores){
   const c=isCut?targetCut(cable,x.number):null,e=isCut?(c?cutEnd(c,side):null):{cableId:end.cableId,endSide:end.endSide,core:x.number};
   const saved=isCut?findSavedCut(c,side):!splitterOccupied(e)&&midOccupied(e),other=!isCut&&(occupied(e)||splitterOccupied(e));
   const draft=e&&midDrafts.find(p=>pairKeys(p).includes(midKey(e)));
   const state=isCut&&!c?L('Not cut','عبور دست‌نخورده'):saved||other?L('Connected','متصل'):draft?L('Draft','پیش‌نویس'):L('Free','آزاد');
   const disabled=busy||!active()||(!saved&&!draft&&(midBlocked()||midUnknown||!isEditable()||!!other||(isCut&&!c)||(!isA&&!midSelected)));
   bank.append(btn(String(x.number),()=>{
    if(saved){inspectMid(saved);return;}
    if(draft){inspectMidDraft(draft);return;}
    if(disabled)return;
    if(isA){midSelected=c;midFocus=null;spliceCut.value=c.id;spliceLast.value=c.core;midMessage.textContent=L('Now select the destination core or socket in B.','اکنون کور یا سوکت مقصد را در B انتخاب کنید.');spliceActions();}
    else if(midSelected)addMidPairs([makePair(midSelected,spliceSide.value,end,x.number)]);
   },{'data-midsplice-core':x.number,'data-midsplice-bank':role,'data-mid-key':e?midKey(e):role+':uncut:'+x.number,'data-connected':String(!!(saved||other)),'data-draft':String(!!draft),'data-midsplice-focused':String(!!midFocus&&(saved?.id===midFocus||(draft&&pairKey(draft)===midFocus))),'aria-pressed':String(isA&&!!c&&c.id===midSelected?.id),'aria-label':cable.code+' / '+x.number+' · '+colorName(x.color)+(x.marker?' · '+x.marker:'')+' · '+state,style:'--core-color:'+palette[colors.indexOf(x.color)],disabled}));
  }section.append(bank);into.append(section);
 }
 function midPanelBank(into,p){
  const card=E('section',{class:'fp-visual-panel','data-midsplice-panel':p.panelId},E('h4',{text:'B · '+p.code+' · '+p.name+' · '+faceName(p.panelFace)})),sockets=E('div',{class:'fp-visual-sockets'});
  for(let i=1;i<=p.adapters;i++){const pair=E('div',{class:'fp-visual-adapter','data-socket-stack':p.duplex?'2':'1'},E('small',{text:L('Adapter ','آداپتور ')+i}));
   for(let j=0;j<(p.duplex?2:1);j++){
    const port=(i-1)*(p.duplex?2:1)+j+1,e={panelId:p.panelId,port,panelFace:p.panelFace},saved=midOccupied(e),other=occupied(e)||boundaryAt(e),draft=midDrafts.find(q=>pairKeys(q).includes(midKey(e)));
    const disabled=busy||!active()||(!saved&&!draft&&(midBlocked()||midUnknown||!!other||!midSelected));
    pair.append(btn(String(port),()=>{if(saved)inspectMid(saved);else if(draft)inspectMidDraft(draft);else if(!disabled&&midSelected)addMidPairs([makePair(midSelected,spliceSide.value,p,port)]);},{
     'data-midsplice-panel-port':port,'data-socket-lane':j,'data-mid-key':midKey(e),'data-connected':String(!!(saved||other)),'data-draft':String(!!draft),
     'data-midsplice-focused':String(!!midFocus&&(saved?.id===midFocus||(draft&&pairKey(draft)===midFocus))),
     'aria-label':label(e)+' · '+statusNames(e),disabled}));
   }sockets.append(pair);
  }
  sockets.addEventListener('scroll',drawMid);card.append(sockets);into.append(card);
 }
 function drawMid(){
  midSvg.replaceChildren();if(!active()||!data||spliceRoot.hidden||!midBoard.getClientRects().length)return;
  const rect=midSvg.getBoundingClientRect();if(!rect.width||!rect.height)return;midSvg.setAttribute('viewBox','0 0 '+rect.width+' '+rect.height);
  const make=(tag,attrs)=>{const el=document.createElementNS(midSvg.namespaceURI,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el;};
  const defs=make('defs',{});midSvg.append(defs);const nodes=new Map([...midBoard.querySelectorAll('[data-mid-key]')].map(e=>[e.dataset.midKey,e]));
  const bounds=r=>({left:r.left-rect.left,right:r.right-rect.left,top:r.top-rect.top,bottom:r.bottom-rect.top});
  const local=e=>{const r=bounds(e.getBoundingClientRect()),a=e.closest('[data-socket-stack]');return a?{...r,lane:Number(e.dataset.socketLane),stack:Number(a.dataset.socketStack),adapter:bounds(a.getBoundingClientRect())}:r;};
  const links=[...(data.midspanSplices?.splices||[]).filter(l=>!l.stale).map(l=>({id:l.id,cutId:l.a.cutId,cutSide:l.a.cutSide,end:l.b})),...midDrafts.filter((p,i)=>!pairError(p,midDrafts.slice(0,i))).map(p=>({...p,draft:true}))];
  const focused=l=>(l.draft?pairKey(l):l.id)===midFocus;
  const visible=links.filter(l=>nodes.has(cutKey(l.cutId,l.cutSide))&&nodes.has(midKey(l.end)));
  const hasFocus=visible.some(focused);midSvg.dataset.midspliceFocus=String(hasFocus);
  // Paint selected path last, above crossings. Both anchors face the empty central gutter.
  visible.sort((a,b)=>Number(focused(a))-Number(focused(b)));let n=0;
  for(const l of visible){const a=nodes.get(cutKey(l.cutId,l.cutSide)),b=nodes.get(midKey(l.end));if(!a||!b)continue;const g=wireGeometry(local(a),local(b),l.end.panelId?'termination':'splice'),ca=a.style.getPropertyValue('--core-color'),cb=l.end.panelId?ca:b.style.getPropertyValue('--core-color'),id='fp-mid-gradient-'+pointId+'-'+(++n),grad=make('linearGradient',{id,gradientUnits:'userSpaceOnUse',x1:g.start.x,y1:g.start.y,x2:g.end.x,y2:g.end.y});
   for(const [offset,c] of [['0%',ca],['50%',ca],['50%',cb],['100%',cb]])grad.append(make('stop',{offset,'stop-color':c}));defs.append(grad);
   const attrs={d:g.d,fill:'none','stroke-linecap':'round',...(l.draft?{'stroke-dasharray':'7 5'}:{})},width=focused(l)?5:3;
   const group=make('g',{'data-midsplice-wire-focused':String(focused(l)),opacity:hasFocus&&!focused(l)?'.15':'1'});
   group.append(make('path',{...attrs,stroke:'var(--ink)','stroke-opacity':'.42','stroke-width':width+2}),make('path',{...attrs,stroke:'url(#'+id+')','stroke-width':width,'data-midsplice-wire':l.draft?'draft':'saved','data-midsplice-wire-a':a.dataset.midKey,'data-midsplice-wire-b':b.dataset.midKey,'data-midsplice-wire-start':g.start.x+','+g.start.y,'data-midsplice-wire-end':g.end.x+','+g.end.y}));midSvg.append(group);
  }
 }
 function spliceActions(){
  const blocked=midBlocked()||midUnknown,pairs=splicePairs();
  spliceForm.hidden=!data?.midspan.cuts.some(c=>!c.stale);rangeForm.hidden=!isEditable();for(const el of [spliceCut,spliceSide,spliceEnd])el.disabled=busy||!active();
  for(const el of [spliceLast,spliceFirst])el.disabled=blocked;spliceAdd.disabled=blocked||!pairs;
  spliceSave.disabled=blocked||!midDrafts.length||midDrafts.some((p,i)=>pairError(p,midDrafts.slice(0,i)));midUndo.disabled=midDiscard.disabled=busy||!isEditable()||midUnknown||!midDrafts.length;
  spliceSummary.textContent=pairs?L('Pairs ready: ','جفت آماده: ')+pairs.length+' · '+cutSideName(spliceSide.value)+' · '+midLabel(pairs[0].end)+' → '+midLabel(pairs.at(-1).end):L('Choose a recorded open side and free destination cores or sockets.','سمت کور باز ثبت‌شده و کور یا سوکت آزاد مقصد را انتخاب کنید.');
  midCount.textContent=L('Drafts ready to save: ','پیش‌نویس آماده ذخیره: ')+midDrafts.length+(midUnknown?L(' · Refresh and review',' · تازه‌سازی و بررسی لازم است'):'');
  midShowAll.disabled=!midFocus;
  midFocusStatus.textContent=midFocus?L('Selected pair emphasized','جفت انتخاب‌شده برجسته است'):L('All visible pairs','همهٔ جفت‌های قابل مشاهده');
  midQueueRows.replaceChildren(...midDrafts.map((p,i)=>{const c=data?.midspan.cuts.find(c=>c.id===p.cutId),err=pairError(p,midDrafts.slice(0,i));return E('tr',{'data-midsplice-draft':pairKey(p),'data-invalid':String(!!err)},E('td',{text:(c?cutDescription(c):p.cutId)+' · '+cutSideName(p.cutSide)}),E('td',{text:data?midLabel(p.end):p.end.cableId+' / '+p.end.core}),E('td',{text:err||L('Draft','پیش‌نویس')}),E('td',{},btn(L('Inspect drawing','نمایش در تصویر'),()=>{inspectMidDraft(p);midBoard.scrollIntoView({block:'nearest'});},{'data-midsplice-draft-inspect':'',disabled:busy||!!err}),btn(L('Remove','حذف'),()=>{if(!busy&&!midUnknown&&isEditable()){if(midFocus===pairKey(p))midFocus=null;midDrafts.splice(i,1);render();}},{disabled:busy||midUnknown||!isEditable(),'data-midsplice-draft-remove':''})));}));
  midA.replaceChildren();midB.replaceChildren();midSvg.replaceChildren();
  const c=selectedCut(),o=occurrenceFor(c),e=selectedEnd();midBoard.dataset.target=e?.panelId?'panel':'cable';
  if(o)midCoreBank(midA,'a',o,c,e);else midA.append(E('p',{text:L('No current recorded open core.','کور باز معتبر ثبت نشده است.')}));
  if(e?.panelId)midPanelBank(midB,e);else if(e)midCoreBank(midB,'b',e,c,e);else midB.append(E('p',{text:L('Record another cable end, cut side or panel at this point.','سر کابل مستقل، سمت برش یا پچ پنل را در همین نقطه ثبت کنید.')}));
  for(const el of spliceRows.querySelectorAll('[data-midsplice-remove]'))el.disabled=blocked||midPending();
  for(const el of spliceRows.querySelectorAll('[data-midsplice-trace],[data-midsplice-inspect]'))el.disabled=busy||!active();
  updateCassettes();requestAnimationFrame(drawMid);
 }
 function spliceTargets(){
  const keep=spliceEnd.value,cut=selectedCut();
  spliceEnd.replaceChildren(...targets().map(e=>E('option',{value:targetKey(e),text:e.code+' · '+e.name+' · '+(e.panelId?L('Panel: ','پنل: ')+faceName(e.panelFace):e.cutSide?L('Cut: ','برش: ')+cutSideName(e.cutSide)+' · '+(e.cutSide==='before'?e.previousCode:e.nextCode)+' · #'+(e.position+1):(e.endSide==='start'?L('start','ابتدا'):L('end','انتها')))+' · '+targetTotal(e)})));
  if([...spliceEnd.options].some(o=>o.value===keep))spliceEnd.value=keep;
 }
 spliceCut.onchange=()=>{midSelected=null;midFocus=null;const c=selectedCut();if(c)selectMidCut(c);spliceActions();};
 spliceSide.onchange=()=>{midSelected=null;midFocus=null;spliceActions();};spliceEnd.onchange=()=>{midSelected=null;midFocus=null;midTubes.b=1;spliceActions();};
 for(const el of [spliceLast,spliceFirst])el.oninput=()=>{spliceAdd.disabled=midBlocked()||midUnknown||!splicePairs();const pairs=splicePairs();spliceSummary.textContent=pairs?L('Pairs ready: ','جفت آماده: ')+pairs.length:L('Choose a valid free range.','بازه آزاد معتبر انتخاب کنید.');};
 function renderSplices(){
  const cuts=data?.midspan.cuts||[],saved=data?.midspanSplices?.splices||[],keep=spliceCut.value;
  spliceRoot.hidden=!cuts.length&&!saved.length&&!midPending();
  spliceCut.replaceChildren(...cuts.filter(c=>!c.stale).map(c=>E('option',{value:c.id,text:cutDescription(c)})));
  if([...spliceCut.options].some(o=>o.value===keep))spliceCut.value=keep;else if(selectedCut())selectMidCut(selectedCut());
  spliceTargets();
  spliceRows.replaceChildren(...saved.map(l=>E('div',{class:'fp-toolbar','data-midsplice-row':l.id},
   E('span',{text:l.a.code+' / '+l.a.core+' · '+cutSideName(l.a.cutSide)+' ↔ '+midLabel(l.b)+' · '+(l.stale?L('Needs review','نیازمند بازبینی'):L('Saved','ذخیره‌شده'))+(l.cassette?' · '+L('Cassette ','کاست ')+l.cassette.code+' / '+l.cassette.position:'')}),
   btn(L('Inspect drawing','نمایش در تصویر'),()=>{inspectMid(l);midBoard.scrollIntoView({block:'nearest'});},{'data-midsplice-inspect':l.id}),
   btn(L('Trace','ردیابی'),()=>{reset();traceOrigin=l.a;updateActions();traceButton.click();},{'data-midsplice-trace':l.id}),
   ...(isEditable()?[btn(L('Unlink connection','حذف اتصال'),()=>{if(!midBlocked()&&!midPending()&&confirm(L('Unlink only this connection? The cut remains documented.','فقط این اتصال حذف شود؟ برش ثبت‌شده باقی می‌ماند.')))spliceWrite('/'+l.id,{method:'DELETE'},L('Connection removed; cut remains recorded.','اتصال حذف شد؛ برش همچنان ثبت‌شده است.'));},{'data-midsplice-remove':l.id})]:[]))));
  spliceActions();
 }
  const midRoot=E('section',{class:'fp-connection-editor','data-midspan-editor':'',hidden:true},E('h4',{text:L('Open cores in a passing cable','برش میانی کابل عبوری')}),
  E('p',{class:'fp-muted',text:L('Unrecorded passages remain intact. Record an open core only after verifying the physical cut. This does not join its ends to another cable.','عبور ثبت‌نشده دست‌نخورده می‌ماند. فقط پس از بررسی برش فیزیکی، کور باز را ثبت کنید. این عمل دو سر را به کابل دیگری متصل نمی‌کند.')}),midForm,midRows,spliceRoot);
 function midActions(){
  const blocked=midBlocked()||midPending();midForm.hidden=!isEditable()||!data?.midspan.candidates.length;
  midSelect.disabled=midFirst.disabled=midLast.disabled=blocked;midAdd.disabled=blocked||!midSelect.value;
  for(const el of midRows.querySelectorAll('button'))el.disabled=blocked||!!data?.midspanSplices?.splices.some(l=>[l.a,l.b].some(e=>e.cutId===el.dataset.midspanRestore));
  spliceActions();
 }
 function renderMidspan(){
  const mid=data?.midspan;midRoot.hidden=!mid||(!mid.candidates.length&&!mid.cuts.length);midJump.hidden=midRoot.hidden;
  const selected=midSelect.value;
  midSelect.replaceChildren(...(mid?.candidates||[]).map(c=>E('option',{value:c.cableId+':'+c.stepId,text:c.code+' · '+c.name+' · '+c.previousCode+' → '+c.nextCode+' · #'+(c.position+1)+' · '+c.profile.total+' '+L('cores','کور')})));
  if([...midSelect.options].some(o=>o.value===selected))midSelect.value=selected;
  const max=()=>{const c=mid?.candidates.find(c=>c.cableId+':'+c.stepId===midSelect.value);midFirst.max=midLast.max=c?.profile.total||1;};
  max();midSelect.onchange=max;
  midRows.replaceChildren(...(mid?.cuts||[]).map(c=>{
   const occurrence=mid.candidates.find(e=>e.cableId===c.cableId&&e.stepId===c.stepId);
   const desc=c.code+' · '+L('Core ','کور ')+c.core+(occurrence?' · #'+(occurrence.position+1)+' · '+occurrence.previousCode+' → '+occurrence.nextCode:'');
   return E('div',{class:'fp-toolbar','data-midspan-row':c.id,'data-midspan-core':c.core},
    E('span',{text:desc+' · '+(c.stale?L('Route changed; review required','مسیر تغییر کرده؛ نیازمند بازبینی'):L('Recorded open','باز ثبت‌شده'))}),
    ...(isEditable()?[btn(c.stale?L('Clear stale cut after physical review','رفع رکورد قدیمی پس از بررسی'):L('Record restored continuity','ثبت پیوستگی مجدد'),()=>{
     if(midBlocked()||!confirm(L('Confirm that the physical core is continuous before removing this open record.','پیش از حذف رکورد برش، پیوستگی واقعی این کور را تأیید کنید.')))return;
     midWrite('/'+c.id,{method:'DELETE'},L('Open record removed after review.','رکورد برش پس از بررسی برداشته شد.'));
    },{'data-midspan-restore':c.id})]:[]));
  }));renderSplices();midActions();
 }
 dialog.append(E('header',{class:'fp-toolbar'},E('h3',{text:L('Inside: ','نمای داخلی: ')+(pointLabel||L('Selected point','نقطه انتخاب‌شده'))}),close),instructions,
  E('div',{class:'fp-toolbar'},E('label',{},L('Connection type: ','نوع اتصال: '),modeSelect),E('label',{},L('Panel face: ','سمت پنل: '),faceSelect),reload,allWires,midJump,splitterButton),status,patchDetails,selectors,wireLegend,board,
  E('details',{class:'fp-visual-range'},E('summary',{text:L('Connect a numbered range','اتصال یک بازه شماره‌دار')}),E('div',{class:'fp-toolbar'},E('label',{},L('Source from','مبدأ از'),rangeFirst),E('label',{},L('to','تا'),rangeLast),E('label',{},L('Destination starts at','مقصد از'),rangeTarget),rangeAdd)),
  editor,E('div',{class:'fp-toolbar'},search,shown),bulkEditor,table,E('div',{class:'fp-visual-savebar'},count,undo,save),E('div',{class:'fp-toolbar'},traceButton,remove),midRoot,cassettes.root,trace,
  E('p',{class:'fp-muted',text:L('Recorded cable ends only. A passing route is not a cut or splice. Use the passing-cable section for open cores. Switch interfaces are not edited here.','فقط سر کابل‌های ثبت‌شده؛ عبور مسیر، برش یا فیوژن نیست. کور باز را در بخش کابل عبوری ثبت کنید؛ اینترفیس سوئیچ در این نما ویرایش نمی‌شود.')}));
 function errorText(e){const messages={
  occupied:['An endpoint is occupied or already in the draft table.','سر اتصال اشغال است یا قبلاً در جدول پیش‌نویس آمده است.'],endpoint:['Select both cable ends, or a panel socket.','دو سر کابل یا سوکت پنل مقصد را انتخاب کنید.'],
  'same-cable':['Choose a different physical cable for B.','برای B یک کابل فیزیکی دیگر انتخاب کنید.'],range:['Invalid numbered range.','بازه شماره‌دار نامعتبر است.'],limit:['Maximum 288 draft pairs.','حداکثر ۲۸۸ جفت در هر ذخیره.'],
  'text-endpoint':['Endpoint not found at this point. Choose an exact suggestion or code/end/number.','این سر اتصال در این نقطه پیدا نشد؛ پیشنهاد دقیق یا کد/سر/شماره را انتخاب کنید.'],
  'ambiguous-endpoint':['This identifier is ambiguous. Choose the suggestion with the physical ID.','این شناسه مبهم است؛ پیشنهاد دارای شناسه فیزیکی را انتخاب کنید.'],
  'source-cable':['The source must be a recorded cable core.','مبدأ باید کور یک کابل ثبت‌شده باشد.'],
  'two-columns':['Paste two Tab-separated columns, one pair per line.','دو ستون جداشده با Tab بچسبانید؛ هر خط یک جفت.'],
  'three-columns':['Paste exactly three Tab-separated columns: saved ID, source, destination.','دقیقاً سه ستون با Tab بچسبانید: شناسه اتصال، مبدأ، مقصد.'],
  'saved-selection':['Use all selected saved IDs exactly once. Cancel and select again if needed.','همه شناسه‌های منتخب را دقیقاً یک‌بار وارد کنید؛ در صورت نیاز لغو و دوباره انتخاب کنید.'],
  'panel-changed':['Panel changed; refresh and select its socket again.','پنل تغییر کرده؛ تازه‌سازی و سوکت آن را دوباره انتخاب کنید.'],
  'draft-missing':['This draft is no longer in the queue. Cancel the edit and review saved rows.','این پیش‌نویس دیگر در صف نیست؛ ویرایش را لغو و ردیف‌های ثبت‌شده را بررسی کنید.'],
  'saved-changed':['The saved connection changed or was removed. Cancel this change, refresh and review it again.','اتصال ذخیره‌شده تغییر کرده یا حذف شده است؛ این تغییر را لغو، تازه‌سازی و دوباره بررسی کنید.'],
  'saved-duplicate':['This saved connection already has a queued edit. Edit that draft row.','ویرایش این اتصال در صف است؛ همان ردیف پیش‌نویس را ویرایش کنید.'],
  'saved-kind':['Use the explicit type conversion action on the saved row. Patch cords cannot be converted.','برای تغییر نوع، از گزینه تبدیل در ردیف ثبت‌شده استفاده کنید؛ تبدیل پچ‌کورد مجاز نیست.'],
  'saved-duplex':['Edit both registered lanes together. An incomplete duplex cannot be edited as a single lane, or converted to simplex.','هر دو رشته ثبت‌شده را با هم ویرایش کنید. پچ‌کورد دو رشته‌ای ناقص را نمی‌توان تک‌رشته‌ای ویرایش یا تبدیل کرد.'],
  'patch-fields':['Enter valid patch cord details.','مشخصات معتبر پچ‌کورد را وارد کنید.'],
  'patch-single':['Choose one panel socket for A and one for B. A patch cord has no tube or core range.','یک سوکت پنل برای A و یکی برای B انتخاب کنید؛ پچ‌کورد تیوب یا بازه کور ندارد.'],
  'duplex-mapping':['Choose crossed or straight duplex mapping; the code must be at most 62 characters.','نگاشت crossed یا straight را انتخاب کنید؛ کد duplex حداکثر ۶۲ نویسه است.'],
  'duplex-adapter':['Duplex needs two duplex adapters. Select the odd-numbered first socket of each adapter.','duplex به دو آداپتور duplex نیاز دارد؛ سوکت اول هر آداپتور با شماره فرد را انتخاب کنید.'],
  details:['Enter the patch cord code and name.','کد و نام پچ‌کورد را وارد کنید.'],connector:['Choose the fiber type and both connectors.','نوع فیبر و هر دو کانکتور را انتخاب کنید.'],length:['Enter a positive length in metres, or leave it empty.','طول مثبت بر حسب متر وارد کنید یا خالی بگذارید.'],
  'same-socket':['A and B must be different sockets.','A و B باید سوکت‌های متفاوت باشند.'],duplicate:['Patch cord code is already saved or queued.','کد پچ‌کورد قبلاً ثبت شده یا در صف است.'],
  'saved-range':['A saved row edits one pair. Select other saved rows to edit more pairs in the same save.','هر ردیف ذخیره‌شده یک جفت است؛ برای اصلاح چند جفت، ردیف‌های دیگر را نیز به همین صف اضافه کنید.'],
  'text-pending':['Add the typed pairs to the table or cancel the text edit before continuing.','ابتدا متن را به جدول اضافه کنید یا ویرایش متن را لغو کنید.']
 };return messages[e.message]?L(...messages[e.message]):e.message;}
 function patchData(){return Object.fromEntries(Object.entries(patchFields).filter(([k,v])=>k!=='mapping'||v.value).map(([k,v])=>[k,k==='lengthM'?(v.value===''?null:Number(v.value)):v.value.trim()]));}
 function hasText(){return !!(bulkReferences.size||editing||editingSaved||textA.value.trim()||textB.value.trim()||paste.value.trim()||Object.values(patchFields).some(e=>e.value!==''));}
 function clearText(){bulkSelected.clear();bulkReferences=new Map();bulkText.value='';bulkStatus.textContent='';editing=editingSaved=null;textA.value=textB.value=paste.value='';for(const el of Object.values(patchFields))el.value='';textStatus.textContent='';suggestions();}
 function canClose(){return (!drafts.length&&!hasText()&&!midPending())||confirm(L('Close and discard unsaved pairs and text?','بستن و کنارگذاشتن جفت‌ها و متن ذخیره‌نشده؟'));}
 function setBusy(value){busy=value;if(!dialog.isConnected)return;for(const el of dialog.querySelectorAll('button,input,select,textarea'))el.disabled=value;if(!value)render();cassettes.setBusy(value);}
 function suggestions(){
  for(const [input,list,source] of [[textA,listA,true],[textB,listB,false]]){
   const q=input.value.trim().toLocaleLowerCase();list.replaceChildren();if(!catalog)return;
   const converting=editingSaved?.changeKind||editing?.payload.replace?.changeKind;
   const found=catalog.entries.filter(e=>(mode==='patch-cord'?!!e.endpoint.panelId:source?!!e.endpoint.cableId:converting?(mode==='splice'?!!e.endpoint.cableId:!!e.endpoint.panelId):true)&&(!q||[e.value,e.short,e.id].some(s=>s.toLocaleLowerCase().includes(q)))).slice(0,100);
   list.append(...found.map(e=>E('option',{value:e.value,label:e.short+' · '+statusNames(e.endpoint)})));
  }
 }
 function focusDraft(d){
  mode=d.payload?.patchCord||d.kind==='patch-cord'?'patch-cord':d.b.cableId?'splice':'termination';modeSelect.value=mode;
  if(mode==='patch-cord'){patchFaces.a=d.a.panelFace;patchFaces.b=d.b.panelFace;patchPanels.a=d.a.panelId;patchPanels.b=d.b.panelId;}
  if(d.b.panelId){face=['front','rear'].includes(d.b.panelFace)?d.b.panelFace:'rear';faceSelect.value=face;}
  for(const [role,e] of [['a',d.a],['b',d.b]])if(e.cableId){selections[role]=endKey(e);const end=endFor(e);if(end)tubes[role]=buildLayout({cableId:end.cableId,...end.profile}).find(t=>t.cores.some(c=>c.number===e.core))?.number??1;}
 }
 function editDraft(d){if(busy||!active()||!isEditable())return;if(hasText()){textStatus.textContent=errorText(new Error('text-pending'));return;}
  editing=d;textA.value=label(d.a);textB.value=label(d.b);if(d.payload.patchCord)for(const [k,v] of Object.entries(patchFields))v.value=d.payload.patchCord[k]??'';clearSelection();focusDraft(d);render();textA.focus();editor.scrollIntoView({block:'nearest'});
 }
 function editSaved(l,convert=false){if(busy||!active()||!isEditable()||normalBlocked())return;if(hasText()){textStatus.textContent=errorText(new Error('text-pending'));return;}
  const pair=savedEditLinks(data.links,l);if(!pair.length)return;
  if(pair.some(old=>drafts.some(d=>replacementIds(d.payload.replace).includes(old.id))))return;
  editingSaved=replacementReference(data.links,l);l=pair[0];
  if(convert){if(!savedBulkEligible(catalog,l)){editingSaved=null;return;}editingSaved.changeKind=true;}
  const a={...l.a,panelFace:l.a.panelFace??l.panelFace},b={...l.b,panelFace:l.b.panelFace??l.panelFace},cord=l.patchCord;
  if(cord){
   const duplex=cord.duplex;
   if(duplex){a.port-=duplex.laneA==='B'?1:0;b.port-=duplex.laneB==='B'?1:0;}
   const details={...cord,code:duplex?.code??cord.code,mapping:duplex?(duplex.laneA===duplex.laneB?'straight':'crossed'):''};
   for(const [k,v] of Object.entries(patchFields))v.value=details[k]??'';
  }
  textA.value=label(a);textB.value=convert?'':label(b);clearSelection();
  if(convert){
   // The old link stays intact; select a new destination in the opposite mode.
   focusDraft({a,b,kind:l.kind});mode=l.kind==='splice'?'termination':'splice';modeSelect.value=mode;
   if(mode==='termination'){face='rear';faceSelect.value=face;}
  }else focusDraft({a,b,kind:l.kind});
  render();textA.focus();editor.scrollIntoView({block:'nearest'});
 }
 function cableSpec(c,last=c.core){const e=endFor(c);if(!e)throw new Error('endpoint');return {cableId:e.cableId,endSide:e.endSide,routeId:e.routeId,routeRevision:e.routeRevision,stepId:e.stepId,first:c.core,last};}
 function panelSpec(p,last=p.port){const panel=data.panels.find(x=>x.id===p.panelId);if(!panel)throw new Error('endpoint');return {panelId:p.panelId,panelFace:p.panelFace,panelRevision:panel.revision,first:p.port,last};}
 function payload(){if(!chosenCore||!target())throw new Error('endpoint');return {a:cableSpec(chosenCore),b:mode==='splice'?cableSpec(chosenPeer):panelSpec(chosenPort)};}
 function validateDrafts(){if(!data)return;for(const d of drafts)d.error=null;
  try{queueConnectionDrafts(reviewData(),[],drafts.map(d=>d.payload));}
  catch(e){const d=drafts[(e.row||1)-1];if(d)d.error=errorText(e);}
 }
 function queue(p){if(hasText())throw new Error('text-pending');queueMany([p]);}
 function queueMany(payloads,replace=null,focus=false){
  if(normalBlocked())throw Error(L('Save or discard intermediate drafts first.','ابتدا پیش‌نویس فیوژن میانی را ذخیره یا لغو کنید.'));
  const next=queueConnectionDrafts(reviewData(),drafts,payloads,replace),selected=replace?next[drafts.indexOf(replace)]:next.at(-1);
  drafts=next;clearSelection();if(focus&&selected)focusDraft(selected);validateDrafts();
  status.textContent=L('Pair(s) added to drafts. Select the next pair or save all.','جفت‌ها به پیش‌نویس اضافه شدند؛ جفت بعدی را انتخاب کنید یا همه را ذخیره کنید.');render();
 }
 function updateActions(){
  midActions();
  const blocked=busy||!active()||!isEditable()||normalBlocked();
  bulkCount.textContent=L('Selected: ','انتخاب‌شده: ')+bulkSelected.size;
  bulkPrepare.disabled=blocked||hasText()||!bulkSelected.size;bulkInput.hidden=!bulkReferences.size;
  bulkAdd.disabled=blocked||!bulkReferences.size||!bulkText.value.trim();bulkClear.disabled=busy;
  bulkText.disabled=blocked;bulkEditor.hidden=!isEditable();
  for(const el of rows.querySelectorAll('[data-saved-bulk-select]')){el.checked=bulkSelected.has(el.dataset.savedBulkSelect);el.disabled=blocked||hasText()||drafts.some(d=>replacementIds(d.payload.replace).includes(el.dataset.savedBulkSelect));}
  save.disabled=blocked||!drafts.length||uncertain||drafts.some(d=>d.error)||hasText();undo.disabled=blocked||!drafts.length||!!editing||!!editingSaved;
  splitterButton.disabled=busy||!data||!!drafts.length||hasText()||midPending();
  remove.disabled=blocked||!chosenLink||!!drafts.length||hasText();traceButton.disabled=busy||!traceOrigin;traceButton.textContent=traceOrigin?.panelId?L('Trace from selected socket','ردیابی از سوکت انتخاب‌شده'):L('Trace both directions','ردیابی دو جهت');faceSelect.disabled=busy||mode!=='termination';rangeAdd.disabled=blocked||hasText()||mode==='patch-cord';
  textA.disabled=textB.disabled=paste.disabled=blocked||!!bulkReferences.size;paste.disabled||=!!editing||!!editingSaved;
  textAdd.disabled=blocked||!!bulkReferences.size||!textA.value.trim()||!textB.value.trim()||!!paste.value.trim();textCancel.disabled=busy||!hasText();pasteAdd.disabled=blocked||!!bulkReferences.size||!!editing||!!editingSaved||!paste.value.trim()||!!textA.value.trim()||!!textB.value.trim();
  const ref=editingSaved||editing?.payload.replace;
  const old=ref?.changeKind?data?.links.find(l=>l.id===ref.id):null;
  conversionNotice.hidden=!old;
  conversionNotice.textContent=old?.kind==='splice'?L('Convert splice to termination: the old link and its cassette slot (if assigned) are released only after Save all succeeds. Choose a panel face and socket.','تبدیل فیوژن به اتصال پنل: اتصال قبلی و جای آن در کاست (در صورت تخصیص) فقط پس از موفقیت ذخیره همه آزاد می‌شوند. سمت و سوکت پنل را انتخاب کنید.'):L('Convert termination to splice: the old socket is freed only after Save all succeeds. The new splice has no cassette position until assigned explicitly.','تبدیل اتصال پنل به فیوژن: سوکت قبلی فقط پس از موفقیت ذخیره همه آزاد می‌شود. فیوژن جدید تا تخصیص صریح، جای کاست ندارد.');
  textAdd.textContent=editingSaved?L('Queue saved connection edit','افزودن ویرایش اتصال به صف'):editing?L('Apply draft edit','اعمال ویرایش پیش‌نویس'):L('Add pair to table','افزودن جفت به جدول');editor.hidden=!canEdit;
  for(const el of editor.querySelectorAll('[data-cable-entry-help]'))el.hidden=mode==='patch-cord';
  patchDetails.hidden=mode!=='patch-cord'||!isEditable();for(const el of Object.values(patchFields))el.disabled=blocked;
  dialog.querySelector('[data-connection-paste-box]').hidden=mode==='patch-cord';dialog.querySelector('.fp-visual-range').hidden=mode==='patch-cord';
  count.textContent=L('Ready to save (all connections): ','آماده ذخیره (همه اتصال‌ها): ')+draftCount(drafts.filter(d=>!d.error))+(uncertain?L(' · Refresh required',' · نیازمند تازه‌سازی'):'')+(hasText()?L(' · Text has not been added',' · متن هنوز به جدول اضافه نشده'):'');
 }
 function choose(e,role='a'){
  if(busy||!active())return;
  if(normalBlocked()){status.textContent=L('Save or discard intermediate drafts first.','ابتدا پیش‌نویس فیوژن میانی را ذخیره یا لغو کنید.');return;}
  midFocus=null;traceOrigin=e;focusWires=true;
  if(boundaryAt(e)||midOccupied(e)){chosenLink=chosenCore=chosenPeer=chosenPort=null;reset();traceOrigin=e;status.textContent=label(e)+' · '+statusNames(e);render();return;}
  if(mode==='patch-cord'){
   reset();const link=occupied(e);chosenLink=link||null;
   if(link&&!editing&&!editingSaved){status.textContent=(link.patchCord?L('Patch cord ','پچ‌کورد ')+link.patchCord.code+' · ':'')+label(e)+' · '+statusNames(e);}
   else if(isEditable()){const entry=entryFor(e);if(!entry)return;(role==='a'?textA:textB).value=entry.value;}
   render();return;
  }
  if((editing||editingSaved)&&isEditable()){
   const entry=entryFor(e);if(!entry)return;
   if(e.cableId&&role==='a'){textA.value=entry.value;chosenCore=e;}else{textB.value=entry.value;if(e.cableId)chosenPeer=e;else chosenPort=e;}
   reset();render();return;
  }
  reset();chosenLink=occupied(e)||null;
  if(e.cableId){if(mode==='splice'&&role==='b')chosenPeer=e;else chosenCore=e;}else chosenPort=e;
  if(chosenLink){const c=[chosenLink.a,chosenLink.b].find(x=>x.cableId);if(c&&mode==='termination')chosenCore=c;
   if(mode==='splice'&&chosenLink.kind==='splice'){const peer=[chosenLink.a,chosenLink.b].find(x=>key(x)!==key(e));if(role==='b'){chosenCore=peer;chosenPeer=e;}else{chosenCore=e;chosenPeer=peer;}}
   if(chosenCore)selections.a=endKey(chosenCore);if(chosenPeer)selections.b=endKey(chosenPeer);
   status.textContent=label({...chosenLink.a,panelFace:chosenLink.a.panelFace??chosenLink.panelFace})+' ↔ '+label({...chosenLink.b,panelFace:chosenLink.b.panelFace??chosenLink.panelFace})+' · '+L('Saved','ذخیره‌شده');
  }else if(chosenCore&&target()&&isEditable()){
   try{queue(payload());return;}catch(err){status.textContent=errorText(err);}
  }else status.textContent=label(e)+' · '+statusNames(e);
  render();
 }
 function selectEnd(role,value){selections[role]=value;tubes[role]=1;clearSelection();render();}
 function cableCards(into,role){
  const source=data.ends.find(e=>endKey(e)===selections.a),options=data.ends.filter(e=>role==='a'||e.cableId!==source?.cableId);
  if(!options.some(e=>endKey(e)===selections[role]))selections[role]=options[0]?endKey(options[0]):'';
  const select=E('select',{'data-visual-cable-select':role,'aria-label':L(role==='a'?'Cable A · source':'Cable B · destination',role==='a'?'کابل A · مبدأ':'کابل B · مقصد')},...options.map(e=>E('option',{value:endKey(e),text:e.code+' · '+e.name+' · '+L(e.endSide,e.endSide==='start'?'ابتدا':'انتها')})));select.value=selections[role];select.onchange=()=>selectEnd(role,select.value);
  selectors.append(E('label',{},L(role==='a'?'Cable A · source':'Cable B · destination',role==='a'?'کابل A · مبدأ':'کابل B · مقصد'),select));
  const end=options.find(e=>endKey(e)===selections[role]);if(!end){into.append(E('p',{'data-visual-missing-cable':'',text:L('No second cable end at this point. Add another physical cable and a route starting or ending here. A passing cable is not an end.','سر کابل دوم در این نقطه وجود ندارد. یک کابل فیزیکی دیگر ثبت و مسیر آن را در همین نقطه شروع یا تمام کنید؛ کابل عبوری سرِ قابل فیوژن نیست.')}),btn(L('Open cable routes','بازکردن مسیرهای کابل'),()=>{if(canClose()){dialog.close();document.querySelector('[data-fp-tab=routes]')?.click();}},{'data-visual-open-routes':''}));return;}
  const selected=role==='b'?chosenPeer:chosenCore,layout=buildLayout({cableId:end.cableId,...end.profile});
  if(selected&&selected.cableId===end.cableId)tubes[role]=layout.find(t=>t.cores.some(c=>c.number===selected.core))?.number||tubes[role];
  const direct=end.profile.construction==='direct';
  if(direct)tubes[role]=null;else if(!layout.some(t=>t.number===tubes[role]))tubes[role]=1;
  const section=E('section',{class:'fp-visual-cable'}),cross=E('div',{class:'fp-visual-cross','aria-label':L('Cable cross section','مقطع کابل')});
  if(!direct)for(const [i,t] of layout.entries()){const angle=2*Math.PI*i/layout.length-Math.PI/2,ring=layout.length===1?0:38;const b=btn(String(t.number),()=>{if(!busy){tubes[role]=t.number;clearSelection();render();}},{'data-visual-tube':t.number,'data-visual-tube-role':role,'aria-pressed':String(t.number===tubes[role]),'aria-label':L('Tube ','تیوب ')+t.number+' · '+colorName(t.color)+(t.marker?' · '+t.marker:''),style:'--tube-color:'+palette[colors.indexOf(t.color)]+';left:'+(50+ring*Math.cos(angle))+'%;top:'+(50+ring*Math.sin(angle))+'%'});for(const [j,c] of t.cores.entries()){const r=t.cores.length===1?0:37,a=2*Math.PI*j/t.cores.length;b.append(E('i',{'aria-hidden':'true',style:'background:'+palette[colors.indexOf(c.color)]+';left:'+(50+r*Math.cos(a))+'%;top:'+(50+r*Math.sin(a))+'%'}));}cross.append(b);}
  const t=layout.find(t=>t.number===tubes[role]);section.append(E('h4',{text:end.code+' · '+end.profile.total+' '+L('cores','کور')}));if(!direct)section.append(cross);section.append(E('p',{text:direct?L('Direct numbered cores · no tube','کورهای مستقیم شماره‌دار · بدون تیوب'):L('Tube ','تیوب ')+t.number+' · '+colorName(t.color)+(t.marker?' · '+t.marker:'')+' · '+t.cores[0].number+'–'+t.cores.at(-1).number}));
  const cores=E('div',{class:'fp-visual-cores',...(direct?{'data-direct-core-bank':role}:{})});
  for(const c of t.cores){const e={cableId:end.cableId,endSide:end.endSide,core:c.number},k=key(e);cores.append(btn(String(c.number),()=>choose(e,role),{'data-visual-core':c.number,'data-visual-cable':end.cableId,'data-visual-end':end.endSide,'data-visual-role':role,'data-visual-key':role+':'+k,'data-connected':String(!!(occupied(e)||boundaryAt(e)||midOccupied(e))),'data-draft':String(pending(e)),'aria-pressed':String(!!selected&&key(selected)===k),'aria-label':label(e)+' · '+colorName(c.color)+(c.marker?' · '+c.marker:'')+' · '+statusNames(e),style:'--core-color:'+palette[colors.indexOf(c.color)]}));}
  section.append(cores);into.append(section);
 }
 function renderTable(){
  rows.replaceChildren();if(!data)return;if(!bulkReferences.size)for(const id of [...bulkSelected])if(!data.links.some(l=>l.id===id&&savedBulkEligible(catalog,l))||drafts.some(d=>replacementIds(d.payload.replace).includes(id)))bulkSelected.delete(id);const q=search.value.trim().toLocaleLowerCase();let visible=0;
  const kind=(b,cord)=>cord?L('Patch cord','پچ‌کورد'):b.cableId?L('Splice','فیوژن'):L('Termination','اتصال به پنل');
  const cordInfo=c=>c?(c.duplex?'Duplex '+c.duplex.code+' · '+c.duplex.laneA+'→'+c.duplex.laneB+' · '+L('Connected lanes: ','رشته متصل: ')+c.duplex.connectedLanes+'/2 · ':c.mapping?'Duplex '+(c.mapping==='crossed'?'A→B / B→A':'A→A / B→B')+' · ':'')+c.code+' · '+c.name+' · '+c.fiberType+' · '+(c.lengthM===null?L('Length unknown','طول نامشخص'):c.lengthM+' m'):'';
  const endLabel=(e,c,side)=>c?(c.duplex?L('End ','سر ')+(side==='a'?'1':'2')+' · '+c.duplex[side==='a'?'laneA':'laneB']:side.toUpperCase())+' · '+c[side==='a'?'connectorA':'connectorB']+' · '+label(e):label(e);
  const matches=(a,b,state,cord)=>[pointLabel||pointId,kind(b,cord),cordInfo(cord),endLabel(a,cord,'a'),endLabel(b,cord,'b'),state,entryFor(a)?.short||'',entryFor(b)?.short||''].join(' ').toLocaleLowerCase().includes(q);
  for(const d of drafts){const cord=d.payload.patchCord,state=d.error||(d.payload.replace?L('Saved edit · not applied','ویرایش ذخیره‌شده · اعمال نشده'):L('Unsaved','ذخیره‌نشده'));if(!matches(d.a,d.b,state,cord))continue;visible++;
   const conversion=d.payload.replace?.changeKind?E('small',{'data-conversion-draft':'',text:d.before?.kind==='splice'?L('Type conversion · release previous cassette slot','تبدیل نوع · آزادسازی جای قبلی کاست'):L('Type conversion · free previous socket','تبدیل نوع · آزادسازی سوکت قبلی')}):null;
   const before=d.before?E('small',{dir:'auto',text:L('Was: ','قبلی: ')+(Array.isArray(d.before)?d.before:[d.before]).map(l=>label({...l.a,panelFace:l.a.panelFace??l.panelFace})+' ↔ '+label({...l.b,panelFace:l.b.panelFace??l.panelFace})).join(' / ')}):null;
   const draftLabel=side=>d.lanes?d.lanes.map(r=>r[side==='a'?'laneA':'laneB']+' · '+label(r[side])).join(' / '):endLabel(d[side],cord,side);
   rows.append(E('tr',{'data-visual-row':'draft','data-invalid':String(!!d.error),'data-connection-replaces':d.payload.replace?.id||''},E('td',{text:(pointLabel||pointId)+' · '+kind(d.b,cord)+(cord?' · '+cordInfo(cord):'')}),E('td',{text:draftLabel('a'),dir:'auto'}),E('td',{text:draftLabel('b'),dir:'auto'}),E('td',{},state,...(before?[E('br'),before]:[]),...(conversion?[E('br'),conversion]:[])),E('td',{},
    btn(L('Edit draft','ویرایش پیش‌نویس'),()=>editDraft(d),{disabled:busy||!isEditable(),'data-connection-edit':''}),
    btn(L('Remove draft','حذف پیش‌نویس'),()=>{if(!busy&&isEditable()){drafts=drafts.filter(x=>x!==d);if(editing===d)clearText();validateDrafts();render();}},{disabled:busy||!isEditable(),'data-visual-remove-draft':''}))));
  }
  for(const l of data.links){const a={...l.a,panelFace:l.a.panelFace??l.panelFace},b={...l.b,panelFace:l.b.panelFace??l.panelFace},queued=drafts.some(d=>replacementIds(d.payload.replace).includes(l.id)),state=queued?L('Saved · change queued','ذخیره‌شده · تغییر در صف'):l.stale?L('Needs review','نیازمند بازبینی'):L('Saved','ذخیره‌شده');if(!matches(a,b,state,l.patchCord))continue;visible++;
   const actions=E('td',{},btn(L('Inspect','نمایش'),()=>{if(hasText()){textStatus.textContent=errorText(new Error('text-pending'));return;}clearSelection();focusDraft({...l,a,b});choose(a);},{'data-visual-inspect':l.id}));
   if(isEditable()&&savedBulkEligible(catalog,l)){
    const select=E('input',{type:'checkbox','data-saved-bulk-select':l.id,'aria-label':L('Select saved row for group edit: ','انتخاب ردیف برای ویرایش گروهی: ')+label(a)+' ↔ '+label(b),checked:bulkSelected.has(l.id),disabled:busy||queued||hasText()});
    select.onchange=()=>{if(select.checked)bulkSelected.add(l.id);else bulkSelected.delete(l.id);updateActions();};actions.prepend(E('label',{},select,' ',L('Select','انتخاب')));
   }
   if(isEditable()&&savedEditLinks(data.links,l).length)actions.append(btn(L('Edit saved connection','ویرایش اتصال ذخیره‌شده'),()=>editSaved(l),{disabled:busy||queued,'data-connection-edit-saved':l.id}));
   if(isEditable()&&savedBulkEligible(catalog,l))actions.append(btn(l.kind==='splice'?L('Convert to panel termination','تبدیل به اتصال پنل'):L('Convert to splice','تبدیل به فیوژن'),()=>editSaved(l,true),{disabled:busy||queued,'data-connection-convert-saved':l.id}));
   if(isEditable()&&l.patchCord?.duplex&&!savedEditLinks(data.links,l).length)actions.append(E('small',{text:L('Incomplete duplex · review disconnected lane','دو رشته‌ای ناقص · رشته قطع‌شده را بررسی کنید')}));
   rows.append(E('tr',{'data-visual-row':'saved','data-connection-id':l.id},E('td',{text:(pointLabel||pointId)+' · '+kind(b,l.patchCord)+(l.patchCord?' · '+cordInfo(l.patchCord):'')}),E('td',{text:endLabel(a,l.patchCord,'a'),dir:'auto'}),E('td',{text:endLabel(b,l.patchCord,'b'),dir:'auto'}),E('td',{text:state}),actions));
  }
  shown.textContent=L('Shown: ','نمایش: ')+visible+' / '+(drafts.length+data.links.length);
 }
 function panelCards(into,role,panelFace,selectedPanel=null){
  for(const p of data.panels.filter(p=>!selectedPanel||p.id===selectedPanel)){const card=E('section',{class:'fp-visual-panel','data-visual-panel':p.id},E('h4',{text:p.code+' · '+p.name+' · '+faceName(panelFace)})),sockets=E('div',{class:'fp-visual-sockets'});
   for(let i=1;i<=p.adapters;i++){const pair=E('div',{class:'fp-visual-adapter','data-socket-stack':p.duplex?'2':'1'},E('small',{text:L('Adapter ','آداپتور ')+i}));for(let j=0;j<(p.duplex?2:1);j++){
    const port=(i-1)*(p.duplex?2:1)+j+1,e={panelId:p.id,port,panelFace},selected=mode==='patch-cord'?traceOrigin:chosenPort;
    pair.append(btn(String(port),()=>choose(e,role),{'data-visual-port':port,'data-socket-lane':j,'data-visual-panel-role':role,'data-visual-key':role+':'+key(e),'data-connected':String(!!(occupied(e)||boundaryAt(e)||midOccupied(e))),'data-draft':String(pending(e)),'aria-pressed':String(!!selected&&key(selected)===key(e)),'aria-label':(mode==='patch-cord'?role.toUpperCase()+' · ':'')+label(e)+' · '+statusNames(e)}));
   }sockets.append(pair);}
   sockets.addEventListener('scroll',draw);card.append(sockets);into.append(card);
  }
 }
 function patchBank(into,role){
  if(!data.panels.some(p=>p.id===patchPanels[role]))patchPanels[role]=(role==='b'?data.panels.find(p=>p.id!==patchPanels.a):data.panels[0])?.id||data.panels[0]?.id||'';
  const panelSelect=E('select',{'data-visual-patch-panel':role,'aria-label':L('Panel at end ','پنل سر ')+(role==='a'?'1':'2')},...data.panels.map(p=>E('option',{value:p.id,text:p.code+' · '+p.name})));panelSelect.value=patchPanels[role];
  panelSelect.onchange=()=>{patchPanels[role]=panelSelect.value;reset();render();};
  const select=E('select',{'data-visual-patch-face':role,'aria-label':L('Face at end ','سمت پنل سر ')+role.toUpperCase()},...['front','rear'].map(value=>E('option',{value,text:faceName(value)})));select.value=patchFaces[role];
  select.onchange=()=>{patchFaces[role]=select.value;reset();render();};
  selectors.append(E('section',{},E('h4',{text:L('Patch cord end ','سر پچ‌کورد ')+(role==='a'?'1':'2')}),E('label',{},L('Panel','پنل'),panelSelect),E('label',{},L('Panel face','سمت پنل'),select)));into.append(E('h4',{text:L('Patch cord end ','سر پچ‌کورد ')+(role==='a'?'1':'2')}));panelCards(into,role,patchFaces[role],patchPanels[role]);
 }
 function updateCassettes(){
  const mid=(data?.midspanSplices?.splices||[]).find(l=>l.id===midFocus&&!l.stale&&!l.b.panelId);
  cassettes.update(data,mid||chosenLink,isEditable()&&!busy&&!uncertain&&!drafts.length&&!hasText()&&!normalBlocked(),mode==='splice'||!!data?.midspanSplices?.splices.some(l=>!l.b.panelId));
 }
 function render(){
  if(!active()||!data)return;board.dataset.mode=mode;
  instructions.textContent=L('Select cable A and cable B (or a panel socket). Each pair stays in the table and drawing. Save all once; no TX/RX is inferred.','کابل A و کابل B (یا سوکت پنل) را انتخاب کنید. هر جفت در جدول و تصویر باقی می‌ماند؛ همه را یک‌بار ذخیره کنید. TX/RX فرض نمی‌شود.');
  selectors.replaceChildren();cables.replaceChildren();panels.replaceChildren();
  if(mode==='patch-cord'){
   instructions.textContent=L('Enter the cord details, click socket A and socket B (or type their identifiers), then add the pair to the table. Save all once. A/B are physical ends; no tube or polarity is invented.','مشخصات پچ‌کورد را وارد کنید؛ سوکت A و B را کلیک کنید یا شناسه‌شان را بنویسید، سپس جفت را به جدول اضافه کنید. همه را یک‌بار ذخیره کنید. A/B سر فیزیکی‌اند؛ تیوب و قطبیت فرض نمی‌شود.');
   patchBank(panels,'a');patchBank(cables,'b');
  }else{cableCards(cables,'a');if(mode==='splice')cableCards(panels,'b');
  else{panels.append(E('h4',{text:(pointLabel||L('Selected point','نقطه انتخاب‌شده'))+' · '+L('Recorded patch panels','پچ پنل‌های ثبت‌شده')}));
   panelCards(panels,'b',face);
  }}
  if(mode!=='patch-cord'&&!data.ends.length)cables.append(E('p',{text:L('No eligible cable ends. A passing route does not create an end.','سر کابل قابل اتصال وجود ندارد؛ عبور مسیر، سر کابل ایجاد نمی‌کند.')}));
  if(mode!=='splice'&&!data.panels.length)panels.append(E('p',{text:L('No panel recorded here. Create it in the connection details first.','پچ پنل این نقطه ثبت نشده؛ ابتدا آن را در جزئیات اتصالات ایجاد کنید.')}));
  renderTable();suggestions();updateCassettes();updateActions();requestAnimationFrame(draw);
 }
 function draw(){
  if(!active()||!data)return;svg.replaceChildren();const rect=board.getBoundingClientRect();svg.setAttribute('viewBox',`0 0 ${rect.width} ${rect.height}`);
  const ns=svg.namespaceURI,make=(tag,attrs)=>{const el=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el;};
  const defs=make('defs',{});svg.append(defs);
  const local=r=>({left:r.left-rect.left,right:r.right-rect.left,top:r.top-rect.top,bottom:r.bottom-rect.top});
  const buttons=new Map([...board.querySelectorAll('[data-visual-key]')].map(el=>[el.dataset.visualKey,el]));
  const geometry=el=>{const r=el.getBoundingClientRect(),adapter=el.closest('[data-socket-stack]'),bank=el.closest('.fp-visual-sockets');
   // Do not draw a line from a hidden socket when a long panel is scrolled.
   if(bank){const clip=bank.getBoundingClientRect();if(r.left<clip.left-1||r.right>clip.right+1)return null;}
   return {...local(r),stack:Number(adapter?.dataset.socketStack||1),lane:Number(el.dataset.socketLane||0),adapter:adapter?local(adapter.getBoundingClientRect()):null};
  };
  let n=0,hasFocus=false;
  const wire=(a,b,pending=false,link=null)=>{
   let ea=buttons.get('a:'+key(a)),eb=buttons.get('b:'+key(b));if(mode!=='termination'&&(!ea||!eb)){ea=buttons.get('a:'+key(b));eb=buttons.get('b:'+key(a));}if(!ea||!eb||!ea.getClientRects().length||!eb.getClientRects().length)return;
   const ar=geometry(ea),br=geometry(eb);if(!ar||!br)return;
   const g=wireGeometry(ar,br,mode),color=el=>getComputedStyle(el).getPropertyValue('--core-color').trim();
   const ca=color(ea),cb=color(eb),focused=!!link&&link.id===chosenLink?.id&&focusWires;hasFocus||=focused;
   let stroke=ca||cb||'var(--blue)';
   if(ca&&cb&&ca!==cb){
    const id='fp-wire-gradient-'+pointId+'-'+(++n),gradient=make('linearGradient',{id,gradientUnits:'userSpaceOnUse',x1:g.start.x,y1:g.start.y,x2:g.end.x,y2:g.end.y});
    for(const [offset,c] of [['0%',ca],['50%',ca],['50%',cb],['100%',cb]])gradient.append(make('stop',{offset,'stop-color':c}));defs.append(gradient);stroke='url(#'+id+')';
   }
   const dash=pending?{'stroke-dasharray':'7 5'}:{},width=focused?5:3,common={d:g.d,fill:'none','stroke-linejoin':'round','stroke-linecap':'round',...dash};
   const group=make('g',{'data-wire-group':'','data-wire-focused':String(focused)});
   // A narrow contrast outline keeps white/black fibres legible in both themes.
   group.append(make('path',{...common,stroke:'var(--ink)','stroke-opacity':'.35','stroke-width':width+2}));
   group.append(make('path',{...common,stroke,'stroke-width':width,'data-visual-wire':pending?'preview':'saved','data-wire-a':ea.dataset.visualKey,'data-wire-b':eb.dataset.visualKey,'data-wire-start':g.start.x+','+g.start.y,'data-wire-end':g.end.x+','+g.end.y}));
   svg.append(group);
  };
  for(const l of data.links){if(mode==='patch-cord'){if(l.kind==='patch-cord')wire(l.a,l.b,false,l);}else if(mode==='splice'){if(l.kind==='splice')wire(l.a,l.b,false,l);}else{const a=l.a.cableId?l.a:l.b,b=l.a.panelId?l.a:l.b;if(a.cableId&&b.panelId&&(b.panelFace??l.panelFace)===face)wire(a,{...b,panelFace:face},false,l);}}
  for(const d of drafts)if(!d.error&&((mode==='patch-cord'&&d.payload.patchCord)||(mode==='splice'&&d.b.cableId)||(mode==='termination'&&d.a.cableId&&d.b.panelFace===face)))for(const r of draftLanes(d))wire(r.a,r.b,true);
  svg.dataset.wireFocus=String(hasFocus);allWires.disabled=!hasFocus;
 }
 async function load(message='',reviewUncertain=false){
  // The target may be a particular cut side among multiple independent cables.
  // Retain the exact selected occurrence and side across a successful reload.
  const previousMid={cut:spliceCut.value,side:spliceSide.value,target:spliceEnd.value,tubes:{...midTubes}};
  const n=++ticket;data=null;catalog=null;renderMidspan();allWires.disabled=true;clearSelection();cassettes.update(null,null,false,mode==='splice');selectors.replaceChildren();cables.replaceChildren();panels.replaceChildren();svg.replaceChildren();updateActions();status.textContent=L('Loading saved connections…','در حال دریافت اتصال‌های ثبت‌شده…');
  try{const [result,locations,midspan,midspanSplices,splitterData]=await Promise.all([request(base),request(base+'/cassettes'),request(base+'/midspan'),request(base+'/midspan-splices'),request(base+'/splitters')]);if(!active()||n!==ticket)return;data={...result,...locations,midspan,midspanSplices,splitterData};catalog=connectionCatalog(data);renderMidspan();
   if(previousMid.cut&&[...spliceCut.options].some(o=>o.value===previousMid.cut)){
    spliceCut.value=previousMid.cut;spliceSide.value=previousMid.side;spliceTargets();
    if([...spliceEnd.options].some(o=>o.value===previousMid.target)){
     spliceEnd.value=previousMid.target;Object.assign(midTubes,previousMid.tubes);
    }
   }
   if(reviewUncertain){uncertain=false;midUnknown=false;midDrafts=midDrafts.filter(p=>!data.midspanSplices.splices.some(l=>!l.stale&&l.a.cutId===p.cutId&&l.a.cutSide===p.cutSide&&sameTarget(l.b,p.end)));}midSelected=null;midFocus=null;
   // A saved response can be lost. Reconcile only exact endpoint pairs; never
   // replace occupied endpoints or rebase a stale route/panel revision silently.
   // An edit with an interrupted response must remain reviewable. Never silently
   // rebase its old identity onto a replacement or retry it against a fresh link.
   drafts=drafts.filter(d=>d.payload.replace||d.payload.patchCord||!data.links.some(l=>!l.stale&&[l.a,l.b].some(e=>key({...e,panelFace:e.panelFace??l.panelFace})===key(d.a))&&[l.a,l.b].some(e=>key({...e,panelFace:e.panelFace??l.panelFace})===key(d.b))));
   validateDrafts();render();status.textContent=message||L('Dashed lines are drafts. Solid lines are saved. Select the next pair; save all once.','خط‌چین پیش‌نویس و خط پیوسته ذخیره‌شده است؛ جفت‌های بعدی را انتخاب و همه را یک‌بار ذخیره کنید.');
  }catch(e){if(active()&&n===ticket)status.textContent=e.message;}
 }
 const observer=new ResizeObserver(()=>{draw();drawMid();});observer.observe(board);observer.observe(midBoard);
 const detached=new MutationObserver(()=>{if(!dialog.isConnected||!owns()){ticket++;traceTicket++;observer.disconnect();detached.disconnect();if(dialog.open)dialog.close();dialog.remove();}});
 dialog.addEventListener('close',()=>{ticket++;traceTicket++;observer.disconnect();detached.disconnect();dialog.remove();});
 dialog.addEventListener('cancel',e=>{if(busy||!canClose())e.preventDefault();});
 mount.append(dialog);dialog.showModal();detached.observe(document.body,{childList:true,subtree:true});load();return dialog;
}
