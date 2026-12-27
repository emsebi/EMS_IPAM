import {cassetteView} from './cassettes-ui.mjs';
import {buildLayout,colors} from './engine.mjs';
import {previewOpticalConnection} from './optical-review.mjs';
import {endpointKeys} from './panel-sockets.mjs';
const palette=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#ee8faf','#4fd6d6'];
const names=['آبی','نارنجی','سبز','قهوه‌ای','خاکستری','سفید','قرمز','مشکی','زرد','بنفش','صورتی','فیروزه‌ای'];

// A projection/editor of existing optical records. No geometry, colocated
// equipment, panel pair or unrecorded cassette creates continuity here.
export function openVisualConnections({E,btn,L,request,pointId,pointLabel,canEdit,owns,mount}){
 const dialog=E('dialog',{class:'fp-dialog fp-visual-dialog','data-visual-point':pointId}),status=E('p',{role:'status','data-visual-status':''});
 const board=E('div',{class:'fp-visual-board'}),cables=E('div',{class:'fp-visual-assets','data-visual-cables':''}),panels=E('div',{class:'fp-visual-assets','data-visual-panels':''});
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('fp-visual-wires');svg.setAttribute('aria-hidden','true');
 board.append(cables,panels,svg);
 const review=E('section',{class:'fp-visual-review','data-visual-preview':''}),trace=E('section',{'data-visual-trace':'','aria-live':'polite'});
 const base='/api/fiber-planner/optical/'+encodeURIComponent(pointId);
 let data=null,mode='termination',face='rear',chosenCore=null,chosenPeer=null,chosenPort=null,chosenLink=null,reviewed=null,busy=false,ticket=0,traceTicket=0;
 const active=()=>dialog.isConnected&&dialog.open&&owns();
 const cassettes=cassetteView({E,btn,L,request,base,active,selectLink:l=>choose(l.a),refresh:()=>load(),setBusy:value=>setBusy(value)});
 const faceName=v=>L(v==='front'?'Front':v==='rear'?'Rear':'Unknown face',v==='front'?'جلو':v==='rear'?'پشت':'سمت نامشخص');
 const colorName=c=>L(c,names[colors.indexOf(c)]);
 const label=e=>e.panelId?(data.panels.find(p=>p.id===e.panelId)?.code||'')+' / '+e.port+' · '+faceName(e.panelFace):
   (data.ends.find(x=>x.cableId===e.cableId&&x.endSide===e.endSide)?.code||e.cableId)+' / '+L('Core ','کور ')+e.core;
 const isEditable=()=>canEdit&&data?.canEdit;
 const reset=()=>{cassettes.invalidate();reviewed=null;confirmation.checked=false;confirmation.disabled=true;save.disabled=true;review.replaceChildren();trace.replaceChildren();traceTicket++;};
 const key=e=>endpointKeys(e)[0];
 const occupied=e=>data.links.find(l=>[l.a,l.b].some(x=>endpointKeys(x,x.panelFace??l.panelFace).some(k=>endpointKeys(e).includes(k))));
 const statusNames=link=>link?(link.stale?L('Needs review','نیازمند بازبینی'):L('Connected','متصل')):L('Free','آزاد');
 const faceSelect=E('select',{'data-visual-face':'','aria-label':L('Panel face','سمت پنل')},...['rear','front'].map(value=>E('option',{value,text:faceName(value)})));faceSelect.value=face;
 const modeSelect=E('select',{'data-visual-mode':'','aria-label':L('Connection type','نوع اتصال')},
  E('option',{value:'termination',text:L('Core ↔ panel socket','کور ↔ سوکت پنل')}),E('option',{value:'splice',text:L('Splice: core ↔ core','فیوژن: کور ↔ کور')}));
 const target=()=>mode==='splice'?chosenPeer:chosenPort;
 const instructions=E('p',{'data-visual-instructions':''});
 const close=btn(L('Close','بستن'),()=>{if(!busy)dialog.close();},{'data-visual-close':''});
 const reload=btn(L('Refresh connections','تازه‌سازی اتصال‌ها'),()=>{if(!busy)load();});
 const confirmation=E('input',{type:'checkbox',disabled:true,'data-visual-confirm':''});
 const preview=btn(L('Preview connection','پیش‌نمایش اتصال'),()=>{
  if(busy||!active()||!isEditable())return;reset();
  try{reviewed=previewOpticalConnection(data,payload());
   review.append(E('strong',{text:L(mode==='splice'?'Splice: ':'Termination: ',mode==='splice'?'فیوژن: ':'اتصال به پنل: ')+label(chosenCore)+' ↔ '+label(target())}),E('p',{text:L('Only these two numbered endpoints will be connected. No TX/RX, cassette or other internal continuity is inferred.','فقط همین دو سر شماره‌دار متصل می‌شوند؛ TX/RX، کاست یا پیوستگی داخلی دیگری فرض نمی‌شود.')}));
   confirmation.disabled=false;status.textContent=L('Review the colored line and confirm before saving.','خط رنگی را بررسی و پیش از ذخیره تأیید کنید.');draw();
  }catch(e){status.textContent=errorText(e);}
 },{'data-visual-review':''});
 const save=btn(L('Save connection','ذخیره اتصال'),async()=>{
  if(busy||!active()||!reviewed||!confirmation.checked||!isEditable())return;
  if(JSON.stringify(payload())!==JSON.stringify(reviewed.payload)){reset();return;}
  const body=reviewed.payload;setBusy(true);
  try{await request(base+'/links',{method:'POST',body:JSON.stringify(body)});if(active())await load(L('Connection saved. Select a connected core to trace both directions.','اتصال ذخیره شد؛ برای ردیابی دو جهت، کور متصل را انتخاب کنید.'));}
  catch(e){if(active())await load(L('Save not confirmed. Inspect refreshed connections before retrying: ','ذخیره تأیید نشد؛ پیش از تلاش دوباره، اتصال‌های تازه‌شده را بررسی کنید: ')+e.message);}
  finally{setBusy(false);}
 },{disabled:true,'data-visual-save':''});
 confirmation.onchange=()=>{save.disabled=busy||!reviewed||!confirmation.checked;};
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
 faceSelect.onchange=()=>{if(busy)return;face=faceSelect.value;chosenPort=null;chosenLink=null;reset();render();};
 modeSelect.onchange=()=>{if(busy)return;mode=modeSelect.value;chosenCore=chosenPeer=chosenPort=chosenLink=null;reset();status.textContent='';render();};
 dialog.append(E('header',{class:'fp-toolbar'},E('h3',{text:L('Inside: ','نمای داخلی: ')+(pointLabel||L('Selected point','نقطه انتخاب‌شده'))}),close),
  instructions,
  E('div',{class:'fp-toolbar'},E('label',{},L('Connection type: ','نوع اتصال: '),modeSelect),E('label',{},L('Panel face: ','سمت پنل: '),faceSelect),reload),status,board,
  E('div',{class:'fp-toolbar'},preview,traceButton,remove),review,E('label',{class:'fp-confirm'},confirmation,L('I reviewed this connection','این اتصال را بررسی کردم')),save,cassettes.root,trace,
  E('p',{class:'fp-muted',text:L('Recorded cable ends only. Mid-span cuts and switch interfaces are not edited here. Sharing a point or crossing a manhole is not an optical connection.','فقط سر کابل‌های ثبت‌شده؛ برش میانی و اینترفیس سوئیچ در این نما ویرایش نمی‌شوند. هم‌مکانی یا عبور از منهول اتصال نوری نیست.')}));
 function errorText(e){return L({'occupied':'A selected end is already occupied. Refresh and inspect its connection.','endpoint':'Select both endpoints.','same-cable':'Choose a core from a different cable.','range':'Invalid core or socket number.'}[e.message]||e.message,{'occupied':'سر انتخاب‌شده اشغال است؛ اتصال را تازه‌سازی و بررسی کنید.','endpoint':'هر دو سر اتصال را انتخاب کنید.','same-cable':'کور مقصد را از کابل دیگری انتخاب کنید.','range':'شماره کور یا سوکت نامعتبر است.'}[e.message]||e.message);}
 function setBusy(value){busy=value;if(!dialog.isConnected)return;for(const el of dialog.querySelectorAll('button,input,select'))el.disabled=value;if(!value){confirmation.disabled=!reviewed;save.disabled=!reviewed||!confirmation.checked;updateActions();}cassettes.setBusy(value);}
 function payload(){
  const cableSpec=c=>{const e=data.ends.find(e=>e.cableId===c.cableId&&e.endSide===c.endSide);if(!e)throw new Error('endpoint');
   return {cableId:e.cableId,endSide:e.endSide,routeId:e.routeId,routeRevision:e.routeRevision,stepId:e.stepId,first:c.core,last:c.core};};
  if(!chosenCore||!target())throw new Error('endpoint');
  return {a:cableSpec(chosenCore),b:mode==='splice'?cableSpec(chosenPeer):{panelId:chosenPort.panelId,panelFace:face,first:chosenPort.port,last:chosenPort.port}};
 }
 function updateActions(){preview.disabled=busy||!isEditable()||!chosenCore||!target();remove.disabled=busy||!isEditable()||!chosenLink;traceButton.disabled=busy||!chosenCore;faceSelect.disabled=busy||mode==='splice';}
 function choose(e,role='a'){if(busy||!active())return;reset();chosenLink=occupied(e)||null;
  if(e.cableId){if(mode==='splice'&&role==='b')chosenPeer=e;else chosenCore=e;}else chosenPort=e;
  if(mode==='splice'&&chosenLink?.kind==='splice'){
   const peer=[chosenLink.a,chosenLink.b].find(x=>key(x)!==key(e));
   if(role==='b'){chosenCore=peer;chosenPeer=e;}else{chosenCore=e;chosenPeer=peer;}
  }
  if(chosenLink){const c=[chosenLink.a,chosenLink.b].find(x=>x.cableId);if(c&&mode==='termination')chosenCore=c;status.textContent=label({...chosenLink.a,panelFace:chosenLink.a.panelFace??chosenLink.panelFace})+' ↔ '+label({...chosenLink.b,panelFace:chosenLink.b.panelFace??chosenLink.panelFace})+' · '+statusNames(chosenLink);}
  else status.textContent=label(e)+' · '+statusNames(null);
  render();
 }
 function cableCards(into,role){
  for(const end of data.ends){const card=E('section',{class:'fp-visual-cable'},E('h4',{text:end.code+' · '+end.name+' · '+L(end.endSide,end.endSide==='start'?'ابتدا':'انتها')}));
   const selected=role==='b'?chosenPeer:chosenCore;
   for(const tube of buildLayout({cableId:end.cableId,...end.profile})){
    const group=E('details',{open:!selected||selected.cableId!==end.cableId||tube.cores.some(c=>c.number===selected.core)},E('summary',{text:L('Tube ','تیوب ')+tube.number+' · '+colorName(tube.color)}));
    const cores=E('div',{class:'fp-visual-cores'});
    for(const c of tube.cores){const e={cableId:end.cableId,endSide:end.endSide,core:c.number},link=occupied(e),k=key(e);const button=btn(String(c.number),()=>choose(e,role),{'data-visual-core':c.number,'data-visual-cable':end.cableId,'data-visual-end':end.endSide,'data-visual-role':role,'data-visual-key':role+':'+k,'data-connected':String(!!link),'aria-pressed':String(!!selected&&key(selected)===k),'aria-label':(mode==='splice'?L(role==='a'?'Source: ':'Destination: ',role==='a'?'مبدأ: ':'مقصد: '):'')+label(e)+' · '+colorName(c.color)+' · '+statusNames(link),style:'--core-color:'+palette[colors.indexOf(c.color)]});cores.append(button);}
    group.append(cores);group.addEventListener('toggle',draw);card.append(group);
   }into.append(card);
  }
 }
 function render(){
  if(!active()||!data)return;
  instructions.textContent=mode==='splice'?L('Select one core on each side from two different cable ends at this point, then preview and explicitly save the splice. No cassette or TX/RX is inferred.','یک کور از هر ستون و از دو کابل متفاوت در همین نقطه انتخاب کنید، سپس فیوژن را پیش‌نمایش و صریح ذخیره کنید. کاست یا TX/RX فرض نمی‌شود.'):
   L('Choose a colored cable core and a numbered panel socket, then preview and save. Pair 1–2 / 3–4 is numbering only, not TX/RX.','یک کور رنگی کابل و یک سوکت شماره‌دار پنل انتخاب کنید، سپس پیش‌نمایش و ذخیره. زوج ۱–۲ / ۳–۴ فقط شماره‌گذاری است، نه TX/RX.');
  cables.replaceChildren(E('h4',{text:mode==='splice'?L('Source cable · tube / core','کابل مبدأ · تیوب / کور'):L('Cable ends · tubes / cores','سر کابل‌ها · تیوب / کور')}));
  panels.replaceChildren(E('h4',{text:mode==='splice'?L('Destination cable · tube / core','کابل مقصد · تیوب / کور'):L('Patch panels · numbered sockets','پچ پنل‌ها · سوکت‌های شماره‌دار')}));
  cableCards(cables,'a');
  if(mode==='splice')cableCards(panels,'b');
  for(const p of mode==='splice'?[]:data.panels){const card=E('section',{class:'fp-visual-panel','data-visual-panel':p.id},E('h4',{text:p.code+' · '+p.name}),E('p',{class:'fp-muted',text:faceName(face)}));
   const sockets=E('div',{class:'fp-visual-sockets'});
   for(let i=1;i<=p.adapters;i++){const pair=E('div',{class:'fp-visual-adapter'},E('small',{text:L('Adapter ','آداپتور ')+i}));
    for(let j=0;j<(p.duplex?2:1);j++){const port=(i-1)*(p.duplex?2:1)+j+1,e={panelId:p.id,port,panelFace:face},link=occupied(e),k=key(e);pair.append(btn(String(port),()=>choose(e,'b'),{'data-visual-port':port,'data-visual-key':'b:'+k,'data-connected':String(!!link),'aria-pressed':String(!!chosenPort&&key(chosenPort)===k),'aria-label':p.code+' / '+port+' · '+faceName(face)+' · '+statusNames(link)}));}
    sockets.append(pair);
   }card.append(sockets);panels.append(card);
  }
  if(!data.ends.length)cables.append(E('p',{text:L('No eligible cable ends. A passing route does not create an end.','سر کابل قابل اتصال وجود ندارد؛ عبور مسیر، سر کابل ایجاد نمی‌کند.')}));
  if(mode==='termination'&&!data.panels.length)panels.append(E('p',{text:L('No panel recorded here. Create it in the connection details first.','پچ پنل این نقطه ثبت نشده؛ ابتدا آن را در جزئیات اتصالات ایجاد کنید.')}));
  cassettes.update(data,chosenLink,isEditable(),mode==='splice');updateActions();requestAnimationFrame(draw);
 }
 function draw(){
  if(!active()||!data)return;svg.replaceChildren();const rect=board.getBoundingClientRect();svg.setAttribute('viewBox',`0 0 ${rect.width} ${rect.height}`);
  const buttons=new Map([...board.querySelectorAll('[data-visual-key]')].map(el=>[el.dataset.visualKey,el]));
  const wire=(a,b,pending=false,link=null)=>{
   const ea=buttons.get('a:'+key(a)),eb=buttons.get('b:'+key(b));if(!ea||!eb||!ea.getClientRects().length||!eb.getClientRects().length)return;
   const ar=ea.getBoundingClientRect(),br=eb.getBoundingClientRect(),x1=ar.x+ar.width/2-rect.x,y1=ar.y+ar.height/2-rect.y,x2=br.x+br.width/2-rect.x,y2=br.y+br.height/2-rect.y;
   const line=document.createElementNS(svg.namespaceURI,'path');line.setAttribute('d',`M ${x1} ${y1} C ${(x1+x2)/2} ${y1}, ${(x1+x2)/2} ${y2}, ${x2} ${y2}`);line.setAttribute('fill','none');line.setAttribute('stroke',getComputedStyle(ea).getPropertyValue('--core-color').trim()||'var(--blue)');line.setAttribute('stroke-width',link?.id===chosenLink?.id?'5':'3');
   if(pending)line.setAttribute('stroke-dasharray','7 5');line.setAttribute('data-visual-wire',pending?'preview':'saved');svg.append(line);
  };
  for(const l of data.links){
   if(mode==='splice'){
    if(l.kind==='splice'){
     const reversed=l.id===chosenLink?.id&&chosenCore&&key(chosenCore)===key(l.b);
     wire(reversed?l.b:l.a,reversed?l.a:l.b,false,l);
    }
   }else{const a=l.a.cableId?l.a:l.b,b=l.a.panelId?l.a:l.b;if(a.cableId&&b.panelId&&(b.panelFace??l.panelFace)===face)wire(a,{...b,panelFace:face},false,l);}
  }
  if(chosenCore&&target()&&chosenCore.cableId!==target().cableId&&!occupied(chosenCore)&&!occupied(target()))wire(chosenCore,target(),true);
 }
 async function load(message=''){
  const n=++ticket;data=null;chosenCore=chosenPeer=chosenPort=chosenLink=null;reset();cassettes.update(null,null,false,mode==='splice');cables.replaceChildren();panels.replaceChildren();svg.replaceChildren();updateActions();status.textContent=L('Loading saved connections…','در حال دریافت اتصال‌های ثبت‌شده…');
  try{const [result,locations]=await Promise.all([request(base),request(base+'/cassettes')]);if(!active()||n!==ticket)return;data={...result,...locations};render();status.textContent=message||L('Select both endpoints. Solid lines are saved; dashed lines are only a preview.','دو سر اتصال را انتخاب کنید. خط پیوسته ذخیره‌شده و خط‌چین فقط پیش‌نمایش است.');}
  catch(e){if(active()&&n===ticket)status.textContent=e.message;}
 }
 const observer=new ResizeObserver(draw);observer.observe(board);
 const detached=new MutationObserver(()=>{if(!dialog.isConnected||!owns()){ticket++;traceTicket++;observer.disconnect();detached.disconnect();if(dialog.open)dialog.close();dialog.remove();}});
 dialog.addEventListener('close',()=>{ticket++;traceTicket++;observer.disconnect();detached.disconnect();dialog.remove();});
 dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
 mount.append(dialog);dialog.showModal();detached.observe(document.body,{childList:true,subtree:true});load();return dialog;
}
