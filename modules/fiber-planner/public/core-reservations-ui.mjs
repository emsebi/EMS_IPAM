// Reservation is administrative metadata, never a continuity assertion.
export function coreFacts(total,{reservations,connections,cuts}){
 const rows=Array.from({length:total},(_,i)=>({core:i+1,reservation:null,connections:[],cuts:[]}));
 for(const r of reservations)if(rows[r.core-1])rows[r.core-1].reservation=r;
 for(const r of connections)if(rows[r.core-1])rows[r.core-1].connections.push(r);
 for(const r of cuts)if(rows[r.core-1])rows[r.core-1].cuts.push(r);
 return rows.map(r=>({...r,free:!r.reservation&&!r.connections.length&&!r.cuts.length}));
}
export function coreReservationsUi({E,btn,L,request,item,layout,swatch,marked,choose,active,canEdit,path}){
 const root=E('section',{class:'fp-core-info fp-reservation-view',id:'fpCoreReservations'});
 const status=E('p',{role:'status','data-reservation-status':''}),results=E('div',{class:'fp-reservation-results'}),filter=E('select',{id:'fpCoreStateFilter','aria-label':L('Core status','وضعیت کور')},...[
  ['all',L('All cores','همه کورها')],['free',L('Unassigned in records','آزاد در مستندات')],['connected',L('Recorded attachment','دارای اتصال ثبت‌شده')],['reserved',L('Reserved','رزرو')],['open',L('Recorded cut','دارای قطع ثبت‌شده')]
 ].map(([value,text])=>E('option',{value,text})));
 const number=E('input',{id:'fpCoreStateNumber',type:'number',min:1,max:item.profile.total,placeholder:L('Core number','شماره کور'),'aria-label':L('Core number filter','فیلتر شماره کور')});
 const controls=E('div',{class:'fp-toolbar'},filter,number,btn(L('Refresh','بازخوانی'),()=>load(),{'data-core-reservation-refresh':''}));
 root.append(E('h4',{text:L('Core assignment and recorded status','رزرو و وضعیت ثبت‌شدهٔ کورها')}),
  E('p',{class:'fp-muted',text:L('Reservation is administrative; it does not change or lock optical connections. Unassigned means no reservation, attachment or cut is recorded, not verified physical availability.','رزرو مدیریتی است و اتصال نوری را تغییر نمی‌دهد یا قفل نمی‌کند. آزاد در مستندات یعنی رزرو، اتصال یا قطع ثبت نشده؛ نه تأیید آزادی فیزیکی.')}),controls,status,results);
 const allCores=layout.flatMap(t=>t.cores),start=E('input',{id:'fpReserveFirst',type:'number',min:1,max:item.profile.total,value:1,required:''}),end=E('input',{id:'fpReserveLast',type:'number',min:1,max:item.profile.total,value:1,required:''});
 const purpose=E('input',{id:'fpReservePurpose',type:'text',required:'',maxLength:160,placeholder:L('Reservation purpose','علت رزرو')});
 const save=E('button',{id:'fpReserveSave',type:'submit',class:'btn primary',text:L('Reserve range','رزرو بازه'),disabled:true});
 let rows=[],page=0,busy=false,ready=false,seq=0;
 const owned=()=>root.isConnected&&active();
 const failure=e=>L(e.message,({
  'A core in this range is already reserved. Nothing changed.':'حداقل یک کور در این بازه رزرو شده است؛ هیچ تغییری ثبت نشد.',
  'Invalid core range or reservation purpose':'بازه یا علت رزرو معتبر نیست.',
  'Cable or reservation not found':'کابل/رزرو موجود نیست یا دسترسی ندارید.'
 })[e.message]||e.message);
 function draw(){
  if(!owned())return;
  results.replaceChildren();save.disabled=busy||!ready;
  if(!ready)return;
  const selected=rows.filter(r=>(!number.value||r.core===Number(number.value))&&(
   filter.value==='all'||filter.value==='free'&&r.free||filter.value==='connected'&&r.connections.length||filter.value==='reserved'&&r.reservation||filter.value==='open'&&r.cuts.length));
  page=Math.max(0,Math.min(page,Math.ceil(selected.length/40)-1));
  const table=E('table',{class:'fp-reservation-table'},E('thead',{},E('tr',{},...[
   L('Core / color','کور / رنگ'),L('Recorded state','وضعیت ثبت‌شده'),L('Reservation','رزرو'),L('Action','عملیات')
  ].map(text=>E('th',{scope:'col',text})))),E('tbody',{},...selected.slice(page*40,page*40+40).map(r=>{
   const core=allCores[r.core-1],labels=[];
   if(r.connections.length)labels.push(L('Attachment: ','اتصال: ')+r.connections.map(c=>({start:L('start','ابتدا'),end:L('end','انتها'),before:L('before cut','قبل برش'),after:L('after cut','بعد برش')}[c.endSide])).join(' / '));
   if(r.cuts.length)labels.push(L('Open cut','قطع ثبت‌شده')+' × '+r.cuts.length);
   if([...r.connections,...r.cuts].some(c=>c.stale))labels.push(L('Route review required','نیازمند بازبینی مسیر'));
   if(!labels.length)labels.push(r.free?L('Unassigned in records','آزاد در مستندات'):L('No attachment/cut recorded','اتصال/قطع ثبت نشده'));
   const coreButton=btn('',()=>choose(r.core),{class:'fp-core'});coreButton.append(swatch(core.color),r.core+' · '+marked(core));
   return E('tr',{'data-core-state':r.core},E('th',{scope:'row'},coreButton),E('td',{text:labels.join(' · ')}),
    E('td',{text:r.reservation?L('Reserved: ','رزرو: ')+r.reservation.purpose:'—'}),E('td',{},canEdit&&r.reservation?btn(L('Release','آزادسازی'),()=>mutate('DELETE','/'+r.reservation.id),{disabled:busy,'data-core-release':r.core}):null));
  })));
  results.append(E('p',{text:selected.length+' / '+rows.length+' '+L('cores','کور')}),table,
   E('div',{class:'fp-toolbar'},btn(L('Previous','قبلی'),()=>{page--;draw();},{disabled:page===0}),btn(L('Next','بعدی'),()=>{page++;draw();},{disabled:(page+1)*40>=selected.length})));
 }
 async function load(message=''){
  if(!owned())return;
  const ticket=++seq;ready=false;rows=[];draw();status.textContent=L('Loading status…','در حال دریافت وضعیت…');
  try{const data=await request(path+'/cores');if(!owned()||seq!==ticket)return;
   if(data.total!==item.profile.total||data.canEdit!==canEdit)throw Error(L('Access or profile changed; reopen the cable.','دسترسی یا پروفایل تغییر کرده؛ کابل را بازخوانی کنید.'));
   rows=coreFacts(data.total,data);ready=true;status.textContent=message;
  }catch(e){if(owned()&&seq===ticket)status.textContent=failure(e);}
  finally{if(owned()&&seq===ticket)draw();}
 }
 async function mutate(method,suffix='',body){
  if(busy||!ready||!owned()||!canEdit)return;
  busy=true;draw();
  try{await request(path+'/cores'+suffix,{method,...(body?{body:JSON.stringify(body)}:{})});
   if(owned())await load(method==='POST'?L('Reservation saved.','رزرو ذخیره شد.'):L('Reservation released.','رزرو آزاد شد.'));
  }catch(e){if(owned())await load(failure(e));}
  finally{busy=false;draw();}
 }
 filter.addEventListener('change',()=>{page=0;draw();});number.addEventListener('input',()=>{page=0;draw();});
 if(canEdit){
  const form=E('form',{class:'fp-toolbar','data-core-reserve-form':''},E('label',{class:'field'},L('First core','کور اول'),start),E('label',{class:'field'},L('Last core','کور آخر'),end),E('label',{class:'field'},L('Purpose','علت'),purpose),save);
  form.addEventListener('submit',e=>{e.preventDefault();void mutate('POST','',{first:Number(start.value),last:Number(end.value),purpose:purpose.value});});
  root.insertBefore(form,status);
 }
 return {root,load,select:n=>{start.value=end.value=String(n);}};
}
