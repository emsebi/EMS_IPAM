export function adapterContinuityForm({E,btn,L,panel,records,active,isBusy,mutate,onChange}){
 const field=(title,input)=>E('label',{class:'field'},E('span',{text:title}),input);
 const state=v=>v===true?L('Recorded connected','متصل ثبت‌شده'):v===false?L('Recorded disconnected','قطع ثبت‌شده'):L('Not recorded','ثبت نشده');
 const describe=port=>panel.code+' · '+L('Adapter ','آداپتور ')+(panel.duplex?Math.ceil(port/2):port)+' · '+L('Port ','پورت ')+port+' · '+(panel.duplex?(port%2?L('upper','بالا'):L('lower','پایین')):L('single','تکی'));
 const root=E('details',{'data-adapter-editor':panel.id}),port=E('select',{'data-adapter-port':panel.id},...Array.from({length:panel.adapters*(panel.duplex?2:1)},(_,i)=>E('option',{value:i+1,text:describe(i+1)})));
 const choice=E('select',{'data-adapter-state':panel.id},E('option',{value:'connected',text:state(true)}),E('option',{value:'disconnected',text:state(false)}));
 const preview=E('p',{'data-adapter-preview':panel.id}),status=E('p',{role:'status','data-adapter-status':panel.id}),confirm=E('input',{type:'checkbox',disabled:true,'data-adapter-confirm':panel.id});let reviewed=null;
 const payload=()=>({port:Number(port.value),connected:choice.value==='connected',revision:records.find(r=>r.port===Number(port.value))?.revision||0,panelRevision:panel.revision});
 const invalidate=()=>{reviewed=null;confirm.checked=false;confirm.disabled=true;save.disabled=true;preview.textContent='';status.textContent='';onChange();};
 const show=btn(L('Review continuity','بازبینی پیوستگی'),()=>{
  if(isBusy()||!active())return;invalidate();const b=payload(),before=records.find(r=>r.port===b.port);
  if(before?.connected===b.connected){status.textContent=L('Choose a different continuity state.','وضعیت پیوستگی دیگری انتخاب کنید.');return;}
  reviewed=b;preview.textContent=describe(b.port)+' · '+L('Front ↔ Rear','جلو ↔ پشت')+' · '+state(before?.connected)+' → '+state(b.connected);confirm.disabled=false;
 },{'data-adapter-review':panel.id});
 const save=btn(L('Save continuity','ذخیره پیوستگی'),async()=>{
  if(isBusy()||!active()||!reviewed||!confirm.checked)return;
  if(JSON.stringify(payload())!==JSON.stringify(reviewed)){invalidate();status.textContent=L('Inputs changed. Review again.','ورودی تغییر کرده؛ دوباره بازبینی کنید.');return;}
  const b={...reviewed};for(const input of [port,choice,show,confirm,save])input.disabled=true;
  if(!await mutate('/adapters/'+panel.id,'PUT',b)&&active()&&root.isConnected){for(const input of [port,choice,show])input.disabled=false;invalidate();status.textContent=L('Not saved. Reload connections after a conflict, then review again.','ذخیره نشد. در صورت تعارض، اتصال‌ها را بازخوانی و دوباره بازبینی کنید.');}
 },{'data-adapter-save':panel.id,disabled:true});
 confirm.onchange=()=>{save.disabled=!reviewed||!confirm.checked;};for(const el of [port,choice])for(const event of ['change','input'])el.addEventListener(event,invalidate);
 root.append(E('summary',{text:L('Record internal adapter continuity','ثبت پیوستگی داخلی آداپتور')}),E('p',{class:'fp-muted',text:L('Connect or disconnect front and rear of this numbered position only. External attachments and the other duplex position stay unchanged. This records documentation, not a physical test.','فقط جلو و پشت همین شماره پورت متصل یا قطع ثبت می‌شود. اتصال‌های خارجی و جایگاه دیگر آداپتور دوبل حفظ می‌شوند. این ثبت مستندات است، نه آزمون فیزیکی.')}),E('div',{class:'fp-adapter-fields'},field(L('Panel position','جایگاه پنل'),port),field(L('Internal continuity','پیوستگی داخلی'),choice)),show,preview,E('label',{},confirm,' ',L('I reviewed this exact position and change.','این جایگاه و تغییر دقیق را بازبینی کردم.')),save,status);
 return root;
}
