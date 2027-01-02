// A cassette records where an existing splice is stored, never an optical edge.
export function cassetteView({E,btn,L,request,base,active,selectLink,refresh,setBusy}){
 const root=E('section',{class:'fp-cassettes','data-visual-cassettes':''}),status=E('p',{role:'status','data-cassette-status':''});
 const selectedLabel=E('p',{'data-cassette-selection':'','aria-live':'polite'});
 const cards=E('div',{class:'fp-cassette-cards'}),form=E('form',{'data-cassette-form':'',hidden:true}),preview=E('section',{'data-cassette-preview':''});
 let data=null,selected=null,target=null,reviewed=null,editing=null,editable=false,busy=false;
 const code=E('input',{maxLength:64,required:true,'data-cassette-code':''}),name=E('input',{maxLength:120,required:true,'data-cassette-name':''}),capacity=E('input',{type:'number',min:1,max:288,value:24,required:true,'data-cassette-capacity':''});
 const fields=E('div',{class:'fp-grid'},E('label',{},L('Code','کد'),code),E('label',{},L('Name','نام'),name),E('label',{},L('Numbered positions','تعداد جایگاه'),capacity));
 const commit=E('button',{type:'submit',text:L('Save cassette','ذخیره کاست'),'data-cassette-commit':''});
 const cancel=btn(L('Cancel','انصراف'),()=>{if(!busy){form.hidden=true;editing=null;}},{'data-cassette-cancel':''});
 form.append(fields,E('p',{class:'fp-muted',text:L('Position count is fixed after creation. Label edits preserve assigned splices.','تعداد جایگاه پس از ساخت ثابت است؛ ویرایش نام، فیوژن‌های ثبت‌شده را حفظ می‌کند.')}),commit,cancel);
 const add=btn(L('Add cassette','افزودن کاست'),()=>edit(null),{'data-cassette-add':''});
 const confirm=E('input',{type:'checkbox','data-cassette-confirm':''});
 const review=btn(L('Preview position','پیش‌نمایش جایگاه'),()=>{
  if(!active()||busy||!editable||!selected||!target)return;
  const before=positionOf(selected.id),cassette=data.cassettes.find(c=>c.id===target.cassetteId);
  reviewed={linkId:selected.id,mid:isMid(selected),cassetteId:target.cassetteId,position:target.position,revision:before?.revision||0,cassetteRevision:cassette?.revision??null};
  preview.replaceChildren(E('strong',{text:linkLabel(selected)+' → '+(cassette?cassette.code+' / '+target.position:L('Unassigned','بدون جایگاه'))}),E('p',{text:L('Only the physical placement changes. The splice and optical trace remain connected.','فقط جای فیزیکی تغییر می‌کند؛ فیوژن و اتصال نوری باقی می‌مانند.')}));confirm.checked=false;controls();
 },{'data-cassette-review':''});
 const save=btn(L('Save position','ذخیره جایگاه'),async()=>{
  if(!active()||busy||!editable||!reviewed||!confirm.checked)return;
  const body={...reviewed},id=body.linkId,mid=body.mid;delete body.linkId;delete body.mid;
  await write(()=>request(base+(mid?'/midspan-cassette-positions/':'/cassette-positions/')+id,{method:'PUT',body:JSON.stringify(body)}));
 },{'data-cassette-save':''});
 const release=btn(L('Release position','آزاد کردن جایگاه'),()=>{if(!busy&&editable&&selected){reset();target={cassetteId:null,position:null};controls();}},{'data-cassette-release':''});
 confirm.onchange=controls;
 root.append(E('div',{class:'fp-toolbar'},E('h4',{text:L('Splice cassettes','کاست‌های فیوژن')}),add),E('p',{text:L('Select a saved splice on the cable drawing, then a free cassette position. Click an occupied position to inspect its splice.','فیوژن ذخیره‌شده را روی کابل انتخاب کنید، سپس یک جایگاه آزاد کاست را بزنید. کلیک جایگاه پُر، فیوژن آن را نشان می‌دهد.')}),form,status,selectedLabel,cards,E('div',{class:'fp-toolbar'},review,release),preview,E('label',{class:'fp-confirm'},confirm,L('I reviewed the placement','جایگاه را بررسی کردم')),save);
 const isMid=l=>['midspan-splice','midspan-cut-pair'].includes(l?.kind);
 const positions=()=>[...(data?.positions||[]),...(data?.midspanPositions||[])];
 const positionOf=id=>positions().find(p=>p.linkId===id);
 const linkLabel=l=>[l.a,l.b].map(e=>(e.code||data?.ends.find(c=>c.cableId===e.cableId)?.code||'?')+'/'+e.core+(e.cutSide?' · '+(e.cutSide==='before'?L('Before cut','قبل برش'):L('After cut','بعد برش')):'')).join(' ↔ ');
 const links=()=>[...(data?.links||[]),...(data?.midspanSplices?.splices||[]).filter(isMid)];
 function reset(){target=reviewed=null;confirm.checked=false;preview.replaceChildren();}
 function edit(c){if(busy||!editable)return;reset();editing=c;code.value=c?.code||'';name.value=c?.name||'';capacity.value=c?.capacity||24;form.hidden=false;controls();code.focus();}
 async function write(fn){
  setBusy(true);try{await fn();if(active()){form.hidden=true;editing=null;await refresh();status.textContent=L('Cassette saved. Optical connections were preserved.','کاست ذخیره شد؛ اتصال‌های نوری حفظ شدند.');}}
  catch(e){if(active()){form.hidden=true;editing=null;await refresh();status.textContent=L('Save not confirmed. Refresh and review again: ','ذخیره تأیید نشد؛ اطلاعات تازه را دوباره بررسی کنید: ')+e.message;}}
  finally{setBusy(false);}
 }
 form.onsubmit=async e=>{
  e.preventDefault();if(!active()||busy||!editable||!form.reportValidity())return;
  const p={code:code.value.trim(),name:name.value.trim(),...(editing?{revision:editing.revision}:{capacity:Number(capacity.value)})},id=editing?.id;
  await write(()=>request(base+'/cassettes'+(id?'/'+id:''),{method:id?'PUT':'POST',body:JSON.stringify(p)}));
 };
 function controls(){
  selectedLabel.textContent=selected?L('Selected splice: ','فیوژن انتخاب‌شده: ')+linkLabel(selected):L('Select a saved fusion to assign a position.','برای تخصیص جایگاه، یک فیوژن ذخیره‌شده را انتخاب کنید.');
  add.disabled=busy||!editable;commit.disabled=busy||!editable;cancel.disabled=busy;code.disabled=name.disabled=busy||!editable;capacity.disabled=busy||!editable||!!editing;
  review.disabled=busy||!editable||!selected||!target;confirm.disabled=busy||!editable||!reviewed;save.disabled=busy||!editable||!reviewed||!confirm.checked;
  release.disabled=busy||!editable||!selected||!positionOf(selected.id)?.cassetteId;
  for(const b of cards.querySelectorAll('button'))b.disabled=busy||(b.hasAttribute('data-cassette-edit')||b.hasAttribute('data-cassette-delete'))&&!editable;
 }
 function render(){
  cards.replaceChildren();if(!data)return;
  for(const c of data.cassettes){
   const card=E('section',{class:'fp-cassette','data-cassette-id':c.id}),slots=E('div',{class:'fp-cassette-slots'});
   card.append(E('header',{class:'fp-toolbar'},E('strong',{text:c.code+' · '+c.name}),btn(L('Edit label','ویرایش نام'),()=>edit(c),{'data-cassette-edit':c.id}),btn(L('Delete empty cassette','حذف کاست خالی'),async()=>{
    if(busy||!editable||!active()||!window.confirm(L('Delete this empty cassette?','این کاست خالی حذف شود؟')+' '+c.code))return;
    await write(()=>request(base+'/cassettes/'+c.id+'?revision='+c.revision,{method:'DELETE'}));
   },{'data-cassette-delete':c.id})));
   for(let n=1;n<=c.capacity;n++){
    const p=positions().find(p=>p.cassetteId===c.id&&p.position===n),link=p&&links().find(l=>l.id===p.linkId);
    const b=btn('',()=>{
     if(busy)return;if(link){selectLink(link);return;}
     if(!editable||!selected){status.textContent=L('Select a saved splice first.','ابتدا یک فیوژن ذخیره‌شده انتخاب کنید.');return;}
     reset();target={cassetteId:c.id,position:n};render();controls();
    },{'data-cassette-slot':n,'data-cassette-owner':c.id,'data-occupied':String(!!p),'data-cassette-splice-kind':link?.kind||'','data-selected':String(!!p&&p.linkId===selected?.id),'data-pending':String(target?.cassetteId===c.id&&target?.position===n),'aria-label':c.code+' / '+n+' · '+(link?linkLabel(link):L('Free','آزاد'))});
    b.append(E('strong',{text:n}),E('small',{text:link?linkLabel(link):L('Free','آزاد')}));slots.append(b);
   }card.append(slots);cards.append(card);
  }
  if(!data.cassettes.length)cards.append(E('p',{text:L('No cassette recorded here.','کاستی در این نقطه ثبت نشده است.')}));
 }
 return {root,update(snapshot,link,allowed,visible){
  root.hidden=!visible;editable=allowed;const changed=data!==snapshot||selected?.id!==link?.id||!visible;data=snapshot;selected=link?.kind==='splice'||isMid(link)?link:null;if(changed)reset();render();controls();
 },invalidate(){reset();controls();},setBusy(value){busy=value;controls();}};
}
