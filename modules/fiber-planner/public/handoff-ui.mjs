// A boundary reserves two explicit physical sockets, but does not confer access.
export function handoffUi({E,btn,L,request,pointId,data,owns,onChange,canEdit}){
 const base='/api/fiber-planner',path=base+'/optical/'+encodeURIComponent(pointId)+'/handoffs';
 const root=E('section',{class:'fp-core-info','data-fiber-handoffs':''},E('h5',{text:L('Company handoffs','مرز اتصال بین شرکت‌ها')}));
 const status=E('p',{role:'status'});let pending=false,seq=0;
 const active=()=>root.isConnected&&owns();
 const field=(title,el)=>E('label',{class:'field'},E('span',{text:title}),el);
 const face=v=>L(v==='front'?'Front':'Rear',v==='front'?'جلو':'پشت');
 const localLabel=h=>{const panel=data.panels.find(p=>p.id===h.panelId);return (panel?.code||'')+' / '+h.port+' · '+face(h.face);};
 const mutate=async(url,method,payload)=>{
  if(pending||!active())return;pending=true;
  try{await request(url,{method,...(payload?{body:JSON.stringify(payload)}:{})});if(active())onChange();}
  catch(e){if(active())status.textContent=e.message;}finally{pending=false;}
 };
 for(const h of data.handoffs||[]){
  const row=E('div',{class:'fp-core-info','data-handoff-code':h.code},
   E('strong',{text:h.code+' · '+localLabel(h)}),
   E('p',{text:h.canContinue?L('Recorded continuation permitted','ادامه ثبت‌شده و مجاز'):L('Continuation in another company — boundary only','ادامه در شرکت دیگر — فقط مرز مجاز')}));
  if(canEdit){
   const a=E('input',{type:'checkbox',checked:h.allowLocal,'data-handoff-allow-local':h.id}),b=E('input',{type:'checkbox',checked:h.allowPeer,'data-handoff-allow-peer':h.id});
   row.append(E('label',{},a,' ',L('Local company approves trace','مجوز ردیابی سمت این شرکت')),
    E('label',{},b,' ',L('Other company approves trace','مجوز ردیابی سمت شرکت مقابل')),
    btn(L('Save approvals','ذخیره مجوزها'),()=>mutate(path+'/'+h.id,'PUT',{allowLocal:a.checked,allowPeer:b.checked,revision:h.revision}),{'data-handoff-approve':h.id}),
    btn(L('Unlink handoff','حذف اتصال مرزی'),()=>{if(confirm(L('Remove only this boundary connection? Local panels and cables stay.','فقط اتصال مرزی حذف شود؟ پنل‌ها و کابل‌های محلی باقی می‌مانند.')))mutate(path+'/'+h.id+'?revision='+h.revision,'DELETE');},{'data-handoff-unlink':h.id}));
  }
  root.append(row);
 }
 if(!(data.handoffs||[]).length)root.append(E('p',{text:L('No boundary recorded here.','اتصال مرزی ثبت نشده است.')}));
 root.append(status);
 if(!canEdit||!data.panels.length)return root;
 const form=E('details',{},E('summary',{text:L('Register handoff','ثبت اتصال مرزی')}));
 const picker=(attr)=>E('select',{[attr]:''},E('option',{value:'',text:L('Choose','انتخاب کنید')}));
 const labelPanel=p=>p.code+' · '+p.name;
 const setOptions=(select,items,label)=>{select.replaceChildren(E('option',{value:'',text:L('Choose','انتخاب کنید')}),...items.map(p=>E('option',{value:p.id,text:label(p)})));};
 const code=E('input',{placeholder:'H-01/P01',maxLength:22,'data-handoff-code-input':''});
 const local=picker('data-handoff-local-panel'),peer=picker('data-handoff-peer-panel'),company=picker('data-handoff-company'),point=picker('data-handoff-point');
 const portA=E('input',{type:'number',min:1,value:1,'data-handoff-local-port':''}),portB=E('input',{type:'number',min:1,value:1,'data-handoff-peer-port':''});
 const facePicker=attr=>E('select',{[attr]:''},...['front','rear'].map(value=>E('option',{value,text:face(value)})));
 const faceA=facePicker('data-handoff-local-face'),faceB=facePicker('data-handoff-peer-face');let peerPanels=[];
 setOptions(local,data.panels,labelPanel);
 const save=btn(L('Save boundary (no access granted)','ذخیره مرز (بدون مجوز ردیابی)'),()=>{
  const a=data.panels.find(p=>p.id===local.value),b=peerPanels.find(p=>p.id===peer.value);
  if(!a||!b||!point.value)return;
  mutate(path,'POST',{code:code.value.trim(),peerPointId:point.value,local:{panelId:a.id,port:Number(portA.value),face:faceA.value,panelRevision:a.revision},peer:{panelId:b.id,port:Number(portB.value),face:faceB.value,panelRevision:b.revision}});
 },{'data-handoff-save':'',disabled:true});
 const validate=()=>{const a=data.panels.find(p=>p.id===local.value),b=peerPanels.find(p=>p.id===peer.value);
  save.disabled=!(a&&b&&/^H-[0-9]{1,6}\/P[0-9]{1,6}$/.test(code.value.trim())&&[portA,portB].every((el,i)=>Number.isInteger(Number(el.value))&&Number(el.value)>=1&&Number(el.value)<=[a,b][i].adapters*([a,b][i].duplex?2:1)));};
 for(const el of [code,local,portA,portB,peer]){el.oninput=validate;el.onchange=validate;}
 let loaded=false;
 form.ontoggle=async()=>{if(!form.open||loaded)return;const t=++seq;try{const r=await request(base+'/companies');if(active()&&t===seq){setOptions(company,r.items.filter(c=>c.id!==data.companyId),c=>c.name);loaded=true;}}catch(e){if(active())status.textContent=e.message;}};
 company.onchange=async()=>{const t=++seq;setOptions(point,[],p=>p.name);setOptions(peer,[],labelPanel);peerPanels=[];validate();if(!company.value)return;
  try{const r=await request(base+'/points?'+new URLSearchParams({companyId:company.value}));if(active()&&t===seq){setOptions(point,r.items,p=>p.code+' · '+p.name);if(r.hasMore)status.textContent=L('First 200 points shown.','۲۰۰ نقطه اول نمایش داده شد.');}}
  catch(e){if(active()&&t===seq)status.textContent=e.message;}
 };
 point.onchange=async()=>{const t=++seq;peerPanels=[];setOptions(peer,[],labelPanel);validate();if(!point.value)return;
  try{const r=await request(base+'/optical/'+point.value);if(active()&&t===seq&&r.companyId===company.value){peerPanels=r.panels;setOptions(peer,peerPanels,labelPanel);validate();}}
  catch(e){if(active()&&t===seq)status.textContent=e.message;}
 };
 form.append(field(L('Neutral boundary / port code','شناسه خنثی مرز / پورت'),code),field(L('Local panel','پنل این شرکت'),local),field(L('Local port','شماره پورت محلی'),portA),field(L('Local face','سمت محلی'),faceA),
  field(L('Other company','شرکت مقابل'),company),field(L('Other point','نقطه مقابل'),point),field(L('Other panel','پنل مقابل'),peer),field(L('Other port','شماره پورت مقابل'),portB),field(L('Other face','سمت مقابل'),faceB),save);
 root.append(form);return root;
}
