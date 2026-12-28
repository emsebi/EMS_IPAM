import {cassetteView} from './cassettes-ui.mjs';
import {buildLayout,colors} from './engine.mjs';
import {previewOpticalConnection} from './optical-review.mjs';
import {endpointKeys} from './panel-sockets.mjs';
const palette=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#ee8faf','#4fd6d6'];
const names=['آبی','نارنجی','سبز','قهوه‌ای','خاکستری','سفید','قرمز','مشکی','زرد','بنفش','صورتی','فیروزه‌ای'];

// The drawing and table project the same immutable endpoints. Only one explicit
// Save writes the queue; changing a selection never erases earlier draft pairs.
export function openVisualConnections({E,btn,L,request,pointId,pointLabel,canEdit,owns,mount}){
 const dialog=E('dialog',{class:'fp-dialog fp-visual-dialog','data-visual-point':pointId}),status=E('p',{role:'status','data-visual-status':''});
 const board=E('div',{class:'fp-visual-board'}),cables=E('div',{class:'fp-visual-assets','data-visual-cables':''}),panels=E('div',{class:'fp-visual-assets','data-visual-panels':''});
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('fp-visual-wires');svg.setAttribute('aria-hidden','true');board.append(panels,cables,svg);
 const trace=E('section',{'data-visual-trace':'','aria-live':'polite'}),rows=E('tbody',{'data-visual-rows':''}),count=E('strong',{'data-visual-count':'','aria-live':'polite'});
 const base='/api/fiber-planner/optical/'+encodeURIComponent(pointId);
 let data=null,mode='termination',face='rear',chosenCore=null,chosenPeer=null,chosenPort=null,chosenLink=null,busy=false,ticket=0,traceTicket=0,drafts=[],uncertain=false;
 const selections={a:'',b:''},tubes={a:1,b:1};
 const active=()=>dialog.isConnected&&dialog.open&&owns(),isEditable=()=>canEdit&&data?.canEdit;
 const key=e=>endpointKeys(e)[0],endKey=e=>e.cableId+':'+e.endSide;
 const faceName=v=>L(v==='front'?'Front':v==='rear'?'Rear':'Unknown face',v==='front'?'جلو':v==='rear'?'پشت':'سمت نامشخص');
 const colorName=c=>L(c,names[colors.indexOf(c)]);
 const endFor=e=>data?.ends.find(x=>x.cableId===e.cableId&&x.endSide===e.endSide);
 const label=e=>e.panelId?(data.panels.find(p=>p.id===e.panelId)?.code||'?')+' / '+e.port+' · '+faceName(e.panelFace):
  (endFor(e)?.code||'?')+' / '+L('Core ','کور ')+e.core;
 const occupied=e=>data?.links.find(l=>[l.a,l.b].some(x=>endpointKeys(x,x.panelFace??l.panelFace).some(k=>endpointKeys(e).includes(k))));
 const pending=e=>drafts.some(d=>[d.a,d.b].some(x=>endpointKeys(x).some(k=>endpointKeys(e).includes(k))));
 const statusNames=e=>occupied(e)?(occupied(e).stale?L('Needs review','نیازمند بازبینی'):L('Connected','متصل')):pending(e)?L('Draft','آماده ذخیره'):L('Free','آزاد');
 const cassettes=cassetteView({E,btn,L,request,base,active,selectLink:l=>choose(l.a),refresh:()=>load(),setBusy:value=>setBusy(value)});
 const reset=()=>{cassettes.invalidate();trace.replaceChildren();traceTicket++;};
 const clearSelection=()=>{chosenCore=chosenPeer=chosenPort=chosenLink=null;reset();};
 const target=()=>mode==='splice'?chosenPeer:chosenPort;
 const faceSelect=E('select',{'data-visual-face':'','aria-label':L('Panel face','سمت پنل')},...['rear','front'].map(value=>E('option',{value,text:faceName(value)})));faceSelect.value=face;
 const modeSelect=E('select',{'data-visual-mode':'','aria-label':L('Connection type','نوع اتصال')},E('option',{value:'termination',text:L('Core ↔ panel socket','کور ↔ سوکت پنل')}),E('option',{value:'splice',text:L('Splice: core ↔ core','فیوژن: کور ↔ کور')}));
 const instructions=E('p',{'data-visual-instructions':''});
 const close=btn(L('Close','بستن'),()=>{if(!busy&&canClose())dialog.close();},{'data-visual-close':''});
 const reload=btn(L('Refresh and review drafts','تازه‌سازی و بررسی پیش‌نویس‌ها'),()=>{if(!busy)load('',true);},{'data-visual-refresh':''});
 const save=btn(L('Save all connections','ذخیره همه اتصال‌ها'),async()=>{
  if(busy||!active()||!drafts.length||uncertain||!isEditable()||drafts.some(d=>d.error))return;
  // Recheck the local snapshot; the server repeats all checks in one transaction.
  validateDrafts();if(drafts.some(d=>d.error)){render();return;}
  const body={connections:drafts.map(d=>d.payload)};setBusy(true);
  try{const r=await request(base+'/batches',{method:'POST',body:JSON.stringify(body)});if(!active())return;
   if(r.atomic!==true||r.count!==drafts.length)throw new Error('Unexpected save response');
   drafts=[];await load(L('All connections saved. Solid lines and table rows are stored records.','همه اتصال‌ها ذخیره شدند؛ خطوط پیوسته و ردیف‌های ثبت‌شده از سرور خوانده شده‌اند.'));
  }catch(e){if(active()){
   // An interrupted response may follow a commit. Never retry automatically.
   uncertain=true;await load(L('Save not confirmed. Refresh and review the table before another save: ','ذخیره تأیید نشد؛ قبل از ذخیره مجدد، اطلاعات را تازه‌سازی و جدول را بررسی کنید: ')+e.message);
  }}finally{setBusy(false);}
 },{disabled:true,'data-visual-save':'',class:'btn primary'});
 const undo=btn(L('Undo last pair','برگشت آخرین جفت'),()=>{if(!busy&&drafts.length){drafts.pop();validateDrafts();render();}},{'data-visual-undo':''});
 const traceButton=btn(L('Trace both directions','ردیابی دو جهت'),async()=>{
  if(!active()||busy||!chosenCore)return;const n=++traceTicket;trace.replaceChildren();
  try{const r=await request(base+'/trace?'+new URLSearchParams({cableId:chosenCore.cableId,endSide:chosenCore.endSide,core:chosenCore.core}));if(!active()||n!==traceTicket)return;
   trace.append(...r.directions.map((d,i)=>E('section',{},E('h4',{text:L('Direction ','جهت ')+(i+1)}),
    E('ol',{},...d.hops.map(h=>E('li',{'data-visual-hop':h.kind,text:h.kind==='cable'?h.code+' / '+h.core+' · '+h.steps.map(s=>s.code).join(' → '):h.kind==='panel'?h.code+' / '+h.port+' · '+faceName(h.face):h.kind==='adapter'?L('Recorded internal adapter','آداپتور داخلی ثبت‌شده')+' / '+h.port:h.kind==='patch-cord'?h.code:L('Recorded splice','فیوژن ثبت‌شده')+(h.cassette?' · '+h.cassette.code+' / '+h.cassette.position:'')}))),
    E('p',{'data-visual-trace-reason':d.reason,text:L('Trace stops: ','توقف ردیابی: ')+L(d.reason,{'panel':'پیوستگی بعدی پنل ثبت نشده','unconnected':'اتصال ثبت نشده','adapter-disconnected':'آداپتور قطع است','face-unknown':'سمت نامشخص','route-changed':'مسیر تغییر کرده','route-unavailable':'مسیر نامشخص','loop':'حلقه','limit':'محدودیت'}[d.reason]||d.reason)}))));
  }catch(e){if(active()&&n===traceTicket)status.textContent=e.message;}
 },{disabled:true,'data-visual-run-trace':''});
 const remove=btn(L('Disconnect selected connection','قطع اتصال انتخاب‌شده'),async()=>{
  if(!active()||busy||!isEditable()||!chosenLink)return;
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
 modeSelect.onchange=()=>{if(busy)return;mode=modeSelect.value;clearSelection();status.textContent='';render();};
 const table=E('div',{class:'fp-visual-table'},E('table',{},E('caption',{text:L('Connections · saved records and unsaved drafts','اتصال‌ها · ثبت‌شده‌ها و پیش‌نویس‌های ذخیره‌نشده')}),E('thead',{},E('tr',{},...['Source','Destination','Status','Action'].map((en,i)=>E('th',{scope:'col',text:L(en,['مبدأ','مقصد','وضعیت','عملیات'][i])})))),rows));
 dialog.append(E('header',{class:'fp-toolbar'},E('h3',{text:L('Inside: ','نمای داخلی: ')+(pointLabel||L('Selected point','نقطه انتخاب‌شده'))}),close),instructions,
  E('div',{class:'fp-toolbar'},E('label',{},L('Connection type: ','نوع اتصال: '),modeSelect),E('label',{},L('Panel face: ','سمت پنل: '),faceSelect),reload),status,board,
  E('details',{class:'fp-visual-range'},E('summary',{text:L('Connect a numbered range','اتصال یک بازه شماره‌دار')}),E('div',{class:'fp-toolbar'},E('label',{},L('Source from','مبدأ از'),rangeFirst),E('label',{},L('to','تا'),rangeLast),E('label',{},L('Destination starts at','مقصد از'),rangeTarget),rangeAdd)),
  table,E('div',{class:'fp-visual-savebar'},count,undo,save),E('div',{class:'fp-toolbar'},traceButton,remove),cassettes.root,trace,
  E('p',{class:'fp-muted',text:L('Recorded cable ends only. A passing route is not a cut or splice. Switch interfaces and mid-span cuts are not edited here.','فقط سر کابل‌های ثبت‌شده؛ عبور مسیر، برش یا فیوژن نیست. برش میانی و اینترفیس سوئیچ در این نما ویرایش نمی‌شوند.')}));
 function errorText(e){return L({'occupied':'An endpoint is occupied or already in the draft table.','endpoint':'Select both cable ends, or a panel socket.','same-cable':'Choose a different physical cable for B.','range':'Invalid numbered range.','limit':'Maximum 288 draft pairs.'}[e.message]||e.message,{'occupied':'سر اتصال اشغال است یا قبلاً در جدول پیش‌نویس آمده است.','endpoint':'دو سر کابل یا سوکت پنل مقصد را انتخاب کنید.','same-cable':'برای B یک کابل فیزیکی دیگر انتخاب کنید.','range':'بازه شماره‌دار نامعتبر است.','limit':'حداکثر ۲۸۸ جفت در هر ذخیره.'}[e.message]||e.message);}
 function canClose(){return !drafts.length||confirm(L('Close and discard unsaved draft pairs?','بستن و کنارگذاشتن جفت‌های ذخیره‌نشده؟'));}
 function setBusy(value){busy=value;if(!dialog.isConnected)return;for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=value;if(!value)render();cassettes.setBusy(value);}
 function cableSpec(c,last=c.core){const e=endFor(c);if(!e)throw new Error('endpoint');return {cableId:e.cableId,endSide:e.endSide,routeId:e.routeId,routeRevision:e.routeRevision,stepId:e.stepId,first:c.core,last};}
 function panelSpec(p,last=p.port){const panel=data.panels.find(x=>x.id===p.panelId);if(!panel)throw new Error('endpoint');return {panelId:p.panelId,panelFace:p.panelFace,panelRevision:panel.revision,first:p.port,last};}
 function payload(){if(!chosenCore||!target())throw new Error('endpoint');return {a:cableSpec(chosenCore),b:mode==='splice'?cableSpec(chosenPeer):panelSpec(chosenPort)};}
 function validateDrafts(){if(!data)return;const links=[...data.links];for(const d of drafts){d.error=null;try{
   for(const e of [d.payload.a,d.payload.b])if(e.panelId&&data.panels.find(p=>p.id===e.panelId)?.revision!==e.panelRevision)throw new Error(L('Panel changed; remove and select again.','پنل تغییر کرده؛ این جفت را حذف و دوباره انتخاب کنید.'));
   previewOpticalConnection({...data,links},d.payload);links.push({a:d.a,b:d.b});
  }catch(e){d.error=errorText(e);}}}
 function queue(p){
  const reviewed=previewOpticalConnection({...data,links:[...data.links,...drafts.map(d=>({a:d.a,b:d.b}))]},p);
  if(drafts.length+reviewed.rows.length>288)throw new Error('limit');
  for(const row of reviewed.rows){const a={cableId:row.a.cableId,endSide:row.a.endSide,core:row.a.core},b=row.b.cableId?{cableId:row.b.cableId,endSide:row.b.endSide,core:row.b.core}:{panelId:row.b.panelId,panelFace:row.b.panelFace,port:row.b.port};drafts.push({a,b,payload:{a:{...p.a,first:a.core,last:a.core},b:{...p.b,first:b.core??b.port,last:b.core??b.port}}});}
  clearSelection();status.textContent=L('Pair(s) added to drafts. Select the next pair or save all.','جفت‌ها به پیش‌نویس اضافه شدند؛ جفت بعدی را انتخاب کنید یا همه را ذخیره کنید.');render();
 }
 function updateActions(){save.disabled=busy||!isEditable()||!drafts.length||uncertain||drafts.some(d=>d.error);undo.disabled=busy||!drafts.length||!isEditable();remove.disabled=busy||!isEditable()||!chosenLink;traceButton.disabled=busy||!chosenCore;faceSelect.disabled=busy||mode==='splice';rangeAdd.disabled=busy||!isEditable();count.textContent=L('Ready to save: ','آماده ذخیره: ')+drafts.filter(d=>!d.error).length+(uncertain?L(' · Refresh required',' · نیازمند تازه‌سازی'):'');}
 function choose(e,role='a'){
  if(busy||!active())return;reset();chosenLink=occupied(e)||null;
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
  into.append(E('label',{},L(role==='a'?'Cable A · source':'Cable B · destination',role==='a'?'کابل A · مبدأ':'کابل B · مقصد'),select));
  const end=options.find(e=>endKey(e)===selections[role]);if(!end){into.append(E('p',{'data-visual-missing-cable':'',text:L('No second cable end at this point. Add another physical cable and a route starting or ending here. A passing cable is not an end.','سر کابل دوم در این نقطه وجود ندارد. یک کابل فیزیکی دیگر ثبت و مسیر آن را در همین نقطه شروع یا تمام کنید؛ کابل عبوری سرِ قابل فیوژن نیست.')}),btn(L('Open cable routes','بازکردن مسیرهای کابل'),()=>{if(canClose()){dialog.close();document.querySelector('[data-fp-tab=routes]')?.click();}},{'data-visual-open-routes':''}));return;}
  const selected=role==='b'?chosenPeer:chosenCore,layout=buildLayout({cableId:end.cableId,...end.profile});
  if(selected&&selected.cableId===end.cableId)tubes[role]=layout.find(t=>t.cores.some(c=>c.number===selected.core))?.number||tubes[role];
  if(!layout.some(t=>t.number===tubes[role]))tubes[role]=1;
  const section=E('section',{class:'fp-visual-cable'}),cross=E('div',{class:'fp-visual-cross','aria-label':L('Cable cross section','مقطع کابل')});
  for(const [i,t] of layout.entries()){const angle=2*Math.PI*i/layout.length-Math.PI/2,ring=layout.length===1?0:38;const b=btn(String(t.number),()=>{if(!busy){tubes[role]=t.number;clearSelection();render();}},{'data-visual-tube':t.number,'data-visual-tube-role':role,'aria-pressed':String(t.number===tubes[role]),'aria-label':L('Tube ','تیوب ')+t.number+' · '+colorName(t.color)+(t.marker?' · '+t.marker:''),style:'--tube-color:'+palette[colors.indexOf(t.color)]+';left:'+(50+ring*Math.cos(angle))+'%;top:'+(50+ring*Math.sin(angle))+'%'});for(const [j,c] of t.cores.entries()){const r=t.cores.length===1?0:37,a=2*Math.PI*j/t.cores.length;b.append(E('i',{'aria-hidden':'true',style:'background:'+palette[colors.indexOf(c.color)]+';left:'+(50+r*Math.cos(a))+'%;top:'+(50+r*Math.sin(a))+'%'}));}cross.append(b);}
  const t=layout.find(t=>t.number===tubes[role]);section.append(E('h4',{text:end.code+' · '+end.profile.total+' '+L('cores','کور')}),cross,E('p',{text:L('Tube ','تیوب ')+t.number+' · '+colorName(t.color)+(t.marker?' · '+t.marker:'')+' · '+t.cores[0].number+'–'+t.cores.at(-1).number}));
  const cores=E('div',{class:'fp-visual-cores'});
  for(const c of t.cores){const e={cableId:end.cableId,endSide:end.endSide,core:c.number},k=key(e);cores.append(btn(String(c.number),()=>choose(e,role),{'data-visual-core':c.number,'data-visual-cable':end.cableId,'data-visual-end':end.endSide,'data-visual-role':role,'data-visual-key':role+':'+k,'data-connected':String(!!occupied(e)),'data-draft':String(pending(e)),'aria-pressed':String(!!selected&&key(selected)===k),'aria-label':label(e)+' · '+colorName(c.color)+(c.marker?' · '+c.marker:'')+' · '+statusNames(e),style:'--core-color:'+palette[colors.indexOf(c.color)]}));}
  section.append(cores);into.append(section);
 }
 function renderTable(){rows.replaceChildren();for(const d of drafts){const tr=E('tr',{'data-visual-row':'draft','data-invalid':String(!!d.error)},E('td',{text:label(d.a)}),E('td',{text:label(d.b)}),E('td',{text:d.error||L('Unsaved','ذخیره‌نشده')}),E('td',{},btn(L('Remove draft','حذف پیش‌نویس'),()=>{if(!busy){drafts=drafts.filter(x=>x!==d);validateDrafts();render();}},{disabled:!isEditable(),'data-visual-remove-draft':''})));rows.append(tr);}
  for(const l of data.links){const a={...l.a,panelFace:l.a.panelFace??l.panelFace},b={...l.b,panelFace:l.b.panelFace??l.panelFace};rows.append(E('tr',{'data-visual-row':'saved'},E('td',{text:label(a)}),E('td',{text:label(b)}),E('td',{text:l.stale?L('Needs review','نیازمند بازبینی'):L('Saved','ذخیره‌شده')}),E('td',{},btn(L('Inspect','نمایش'),()=>{mode=l.kind==='splice'?'splice':'termination';modeSelect.value=mode;if(l.kind==='termination'){face=l.panelFace==='front'?'front':'rear';faceSelect.value=face;}choose(a.cableId?a:b);},{'data-visual-inspect':l.id}))));}
 }
 function render(){
  if(!active()||!data)return;board.dataset.mode=mode;
  instructions.textContent=L('Select cable A and cable B (or a panel socket). Each pair stays in the table and drawing. Save all once; no TX/RX is inferred.','کابل A و کابل B (یا سوکت پنل) را انتخاب کنید. هر جفت در جدول و تصویر باقی می‌ماند؛ همه را یک‌بار ذخیره کنید. TX/RX فرض نمی‌شود.');
  cables.replaceChildren();panels.replaceChildren();cableCards(cables,'a');if(mode==='splice')cableCards(panels,'b');
  else{panels.append(E('h4',{text:(pointLabel||L('Selected point','نقطه انتخاب‌شده'))+' · '+L('Recorded patch panels','پچ پنل‌های ثبت‌شده')}));
   for(const p of data.panels){const card=E('section',{class:'fp-visual-panel','data-visual-panel':p.id},E('h4',{text:p.code+' · '+p.name+' · '+faceName(face)})),sockets=E('div',{class:'fp-visual-sockets'});
    for(let i=1;i<=p.adapters;i++){const pair=E('div',{class:'fp-visual-adapter'},E('small',{text:L('Adapter ','آداپتور ')+i}));for(let j=0;j<(p.duplex?2:1);j++){const port=(i-1)*(p.duplex?2:1)+j+1,e={panelId:p.id,port,panelFace:face};pair.append(btn(String(port),()=>choose(e,'b'),{'data-visual-port':port,'data-visual-key':'b:'+key(e),'data-connected':String(!!occupied(e)),'data-draft':String(pending(e)),'aria-pressed':String(!!chosenPort&&key(chosenPort)===key(e)),'aria-label':label(e)+' · '+statusNames(e)}));}sockets.append(pair);}
    sockets.addEventListener('scroll',draw);card.append(sockets);panels.append(card);
   }
  }
  if(!data.ends.length)cables.append(E('p',{text:L('No eligible cable ends. A passing route does not create an end.','سر کابل قابل اتصال وجود ندارد؛ عبور مسیر، سر کابل ایجاد نمی‌کند.')}));
  if(mode==='termination'&&!data.panels.length)panels.append(E('p',{text:L('No panel recorded here. Create it in the connection details first.','پچ پنل این نقطه ثبت نشده؛ ابتدا آن را در جزئیات اتصالات ایجاد کنید.')}));
  renderTable();cassettes.update(data,chosenLink,isEditable()&&!drafts.length,mode==='splice');updateActions();requestAnimationFrame(draw);
 }
 function draw(){
  if(!active()||!data)return;svg.replaceChildren();const rect=board.getBoundingClientRect();svg.setAttribute('viewBox',`0 0 ${rect.width} ${rect.height}`);
  const buttons=new Map([...board.querySelectorAll('[data-visual-key]')].map(el=>[el.dataset.visualKey,el]));
  const wire=(a,b,pending=false,link=null)=>{
   let ea=buttons.get('a:'+key(a)),eb=buttons.get('b:'+key(b));if(mode==='splice'&&(!ea||!eb)){ea=buttons.get('a:'+key(b));eb=buttons.get('b:'+key(a));}if(!ea||!eb||!ea.getClientRects().length||!eb.getClientRects().length)return;
   const ar=ea.getBoundingClientRect(),br=eb.getBoundingClientRect(),x1=ar.x+ar.width/2-rect.x,y1=ar.y+ar.height/2-rect.y,x2=br.x+br.width/2-rect.x,y2=br.y+br.height/2-rect.y;
   const line=document.createElementNS(svg.namespaceURI,'path');line.setAttribute('d',mode==='splice'?`M ${x1} ${y1} C ${(x1+x2)/2} ${y1}, ${(x1+x2)/2} ${y2}, ${x2} ${y2}`:`M ${x1} ${y1} C ${x1} ${(y1+y2)/2}, ${x2} ${(y1+y2)/2}, ${x2} ${y2}`);line.setAttribute('fill','none');line.setAttribute('stroke',getComputedStyle(ea).getPropertyValue('--core-color').trim()||'var(--blue)');line.setAttribute('stroke-width',link?.id===chosenLink?.id?'5':'3');if(pending)line.setAttribute('stroke-dasharray','7 5');line.setAttribute('data-visual-wire',pending?'preview':'saved');svg.append(line);
  };
  for(const l of data.links){if(mode==='splice'){if(l.kind==='splice')wire(l.a,l.b,false,l);}else{const a=l.a.cableId?l.a:l.b,b=l.a.panelId?l.a:l.b;if(a.cableId&&b.panelId&&(b.panelFace??l.panelFace)===face)wire(a,{...b,panelFace:face},false,l);}}
  for(const d of drafts)if(!d.error&&((mode==='splice'&&d.b.cableId)||(mode==='termination'&&d.b.panelFace===face)))wire(d.a,d.b,true);
 }
 async function load(message='',reviewUncertain=false){
  const n=++ticket;data=null;clearSelection();cassettes.update(null,null,false,mode==='splice');cables.replaceChildren();panels.replaceChildren();svg.replaceChildren();updateActions();status.textContent=L('Loading saved connections…','در حال دریافت اتصال‌های ثبت‌شده…');
  try{const [result,locations]=await Promise.all([request(base),request(base+'/cassettes')]);if(!active()||n!==ticket)return;data={...result,...locations};
   if(reviewUncertain)uncertain=false;
   // A saved response can be lost. Reconcile only exact endpoint pairs; never
   // replace occupied endpoints or rebase a stale route/panel revision silently.
   drafts=drafts.filter(d=>!data.links.some(l=>!l.stale&&[l.a,l.b].some(e=>key({...e,panelFace:e.panelFace??l.panelFace})===key(d.a))&&[l.a,l.b].some(e=>key({...e,panelFace:e.panelFace??l.panelFace})===key(d.b))));
   validateDrafts();render();status.textContent=message||L('Dashed lines are drafts. Solid lines are saved. Select the next pair; save all once.','خط‌چین پیش‌نویس و خط پیوسته ذخیره‌شده است؛ جفت‌های بعدی را انتخاب و همه را یک‌بار ذخیره کنید.');
  }catch(e){if(active()&&n===ticket)status.textContent=e.message;}
 }
 const observer=new ResizeObserver(draw);observer.observe(board);
 const detached=new MutationObserver(()=>{if(!dialog.isConnected||!owns()){ticket++;traceTicket++;observer.disconnect();detached.disconnect();if(dialog.open)dialog.close();dialog.remove();}});
 dialog.addEventListener('close',()=>{ticket++;traceTicket++;observer.disconnect();detached.disconnect();dialog.remove();});
 dialog.addEventListener('cancel',e=>{if(busy||!canClose())e.preventDefault();});
 mount.append(dialog);dialog.showModal();detached.observe(document.body,{childList:true,subtree:true});load();return dialog;
}
