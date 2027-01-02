import {buildLayout,colors} from './engine.mjs';
const palette=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#dc72b1','#42cbd4'];
const endKey=e=>e.cableId+':'+e.endSide;
const coreKey=e=>endKey(e)+':'+e.core;
const exactFields=['cableId','endSide','routeId','routeRevision','stepId'];
export function openSplitters({E,btn,L,request,base,data,editable,mount,owns,refresh,trace}){
 const dialog=E('dialog',{class:'fp-dialog fp-visual-dialog','data-splitter-dialog':''}),body=E('section'),status=E('p',{role:'status','data-splitter-status':''});
 let records=data.splitterData,selected=records.splitters[0]?.id,port=null,endId='',drafts=[],busy=false,uncertain=false,changed=false;
 const active=()=>dialog.isConnected&&dialog.open&&owns();
 const portName=p=>p===0?L('IN','ورودی'):'OUT '+p;
 const endLabel=e=>e.code+' · '+e.name+' · '+L(e.endSide,e.endSide==='start'?'ابتدا':'انتها');
 const label=a=>{const e=data.ends.find(e=>endKey(e)===endKey(a));return (e?endLabel(e):a.cableId)+' / '+L('Core ','کور ')+a.core;};
 const saved=()=>records.attachments.filter(a=>a.splitterId===selected);
 const occupied=e=>records.attachments.some(a=>coreKey(a)===coreKey(e))||data.links.some(l=>[l.a,l.b].some(a=>a.cableId&&coreKey(a)===coreKey(e)))||data.midspanSplices.splices.some(l=>l.b.cableId&&!l.b.cutId&&coreKey(l.b)===coreKey(e))||drafts.some(a=>coreKey(a)===coreKey(e));
 const close=()=>{if(!busy&&(!drafts.length||confirm(L('Discard unsaved splitter attachments?','اتصال‌های ذخیره‌نشده اسپلیتر کنار گذاشته شوند؟'))))dialog.close();};
 async function reload(){records=await request(base+'/splitters');if(!active())return;if(!records.splitters.some(s=>s.id===selected))selected=records.splitters[0]?.id;render();}
 async function write(path,method,payload,onSuccess){
  if(busy||!editable||!active()||uncertain)return;
  busy=true;render();
  try{const response=await request(base+path,{method,...(payload?{body:JSON.stringify(payload)}:{})});if(!active())return;changed=true;onSuccess?.(response);await reload();status.textContent=L('Saved and read back.','ذخیره و بازخوانی شد.');}
  catch(e){if(active()){uncertain=true;status.textContent=L('Not confirmed. Refresh and review before any retry: ','تأیید نشده؛ پیش از تلاش دوباره بازخوانی و بررسی کنید: ')+e.message;}}
  finally{busy=false;if(active())render();}
 }
 function render(){
  if(!active())return;const s=records.splitters.find(x=>x.id===selected),lock=busy||!editable||uncertain;
  body.replaceChildren();
  const choice=E('select',{'aria-label':L('Recorded splitter','اسپلیتر ثبت‌شده'),'data-splitter-select':'',disabled:busy||!!drafts.length},...records.splitters.map(x=>E('option',{value:x.id,text:x.code+' · '+x.name+' · 1:'+x.outputs})));choice.value=selected||'';
  choice.onchange=()=>{selected=choice.value;port=null;render();};
  body.append(choice);
  if(editable&&!drafts.length){
   const code=E('input',{'data-splitter-code':'',placeholder:L('Code','کد'),maxLength:64,disabled:lock}),name=E('input',{'data-splitter-name':'',placeholder:L('Name','نام'),maxLength:120,disabled:lock}),ratio=E('select',{'data-splitter-ratio':'',disabled:lock},...[2,4,8,16,32].map(n=>E('option',{value:n,text:'1:'+n})));
   ratio.value='4';
   body.append(E('details',{},E('summary',{text:L('Add a physical splitter','افزودن اسپلیتر فیزیکی')}),E('div',{class:'fp-toolbar'},code,name,ratio,btn(L('Register','ثبت'),()=>write('/splitters','POST',{code:code.value,name:name.value,outputs:Number(ratio.value)},r=>{selected=r.id;port=null;}),{'data-splitter-create':'',disabled:lock}))));
  }
  if(!s){body.append(E('p',{text:L('No recorded splitter at this point.','اسپلیتر ثبت‌شده‌ای در این نقطه وجود ندارد.')}));return;}
  const states=Array.from({length:s.outputs+1},(_,p)=>({p,a:saved().find(a=>a.port===p),d:drafts.find(a=>a.port===p)}));
  const portNode=({p,a,d})=>btn(portName(p),()=>{if(!a&&!d&&!lock){port=p;render();}},{class:'fp-splitter-port','data-splitter-port':p,'data-socket-state':a?'connected':d?'draft':'free','aria-pressed':String(port===p),'aria-label':portName(p)+' · '+(a?label(a):d?label(d):L('Open','باز')),disabled:lock||!!a||!!d});
  const device=E('div',{class:'fp-splitter-device'},E('div',{class:'fp-splitter-in'},portNode(states[0])),E('div',{class:'fp-splitter-body'},E('strong',{text:s.code+' · 1:'+s.outputs}),E('span',{text:s.name})),E('div',{class:'fp-splitter-outs'},...states.slice(1).map(portNode)));
  body.append(device,E('p',{class:'fp-muted',text:L('A passive input branches to each numbered output; open ports stop the trace. Select a port then a real cable core.','ورودی غیرفعال به خروجی‌های شماره‌دار شاخه می‌شود؛ ردیابی در پورت باز متوقف می‌شود. پورت و سپس کور واقعی را انتخاب کنید.')})); 
  if(editable&&data.ends.length){
   const end=E('select',{'data-splitter-cable':'','aria-label':L('Cable end','سر کابل'),disabled:lock},E('option',{value:'',text:L('Select cable end','انتخاب سر کابل')}),...data.ends.map(e=>E('option',{value:endKey(e),text:endLabel(e)})));end.value=endId;
   end.onchange=()=>{endId=end.value;render();};body.append(end);
   const cable=data.ends.find(e=>endKey(e)===endId);
   if(cable)for(const tube of buildLayout({cableId:cable.cableId,...cable.profile})){
    const row=E('div',{class:'fp-splitter-cores'});
    for(const c of tube.cores){const a={...Object.fromEntries(exactFields.map(k=>[k,cable[k]])),core:c.number,port};
     row.append(btn(String(c.number),()=>{if(lock||port===null||occupied(a))return;drafts.push(a);port=null;render();},{'data-splitter-core':c.number,'data-connected':String(occupied(a)),style:'--core-color:'+palette[colors.indexOf(c.color)],'aria-label':label(a)+' · '+c.color,disabled:lock||port===null||occupied(a)}));}
    body.append(E('div',{class:'fp-splitter-tube'},E('span',{text:tube.number==null?L('Direct numbered cores','کورهای مستقیم شماره‌دار'):L('Tube ','تیوب ')+tube.number}),row));
   }
  }else if(!data.ends.length)body.append(E('p',{text:L('Register a cable route ending at this point first. Passing cable geometry alone is not an endpoint.','ابتدا مسیر کابلی با سر واقعی در این نقطه ثبت کنید؛ عبور هندسی کابل سر اتصال نیست.')}));
  const table=E('table',{'data-splitter-table':''},E('thead',{},E('tr',{},...['Port','Cable/core','Status','Action'].map((en,i)=>E('th',{text:L(en,['پورت','کابل/کور','وضعیت','عملیات'][i])})))),E('tbody',{},...states.map(({p,a,d})=>E('tr',{'data-splitter-row':p},E('td',{text:portName(p)}),E('td',{text:a?label(a):d?label(d):'—'}),E('td',{text:a?(a.stale?L('Route review required','نیازمند بازبینی مسیر'):L('Saved','ذخیره‌شده')):d?L('Draft','پیش‌نویس'):L('Open','باز')}),E('td',{},...(a?[btn(L('Trace','ردیابی'),()=>{if(!busy&&!drafts.length){changed=false;dialog.close();trace(a);}},{'data-splitter-trace':p,disabled:busy||!!drafts.length||a.stale}),...(editable?[btn(L('Disconnect','قطع اتصال'),()=>{if(confirm(L('Disconnect this registered port?','همین پورت ثبت‌شده قطع شود؟')))write('/splitter-attachments/'+a.id,'DELETE');},{'data-splitter-detach':p,disabled:lock||!!drafts.length})]:[])]:d?[btn(L('Undo','لغو'),()=>{drafts=drafts.filter(x=>x.port!==p);render();},{disabled:lock})]:[]))))));
  body.append(E('div',{style:'overflow:auto'},table));
  if(editable)body.append(E('div',{class:'fp-visual-savebar'},E('strong',{'data-splitter-count':'',text:L('Ready to save: ','آماده ذخیره: ')+drafts.length}),btn(L('Save all splitter connections','ذخیره همه اتصال‌های اسپلیتر'),()=>write('/splitter-attachments','POST',{splitterId:s.id,revision:s.revision,connections:drafts},r=>{if(r.atomic!==true||r.count!==drafts.length)throw Error('Incomplete response');drafts=[];port=null;}),{'data-splitter-save':'',disabled:lock||!drafts.length}),btn(L('Remove empty splitter','حذف اسپلیتر خالی'),()=>{if(confirm(L('Remove this empty splitter?','این اسپلیتر خالی حذف شود؟')))write('/splitters/'+s.id+'?revision='+s.revision,'DELETE',null,()=>{selected=null;});},{disabled:lock||!!drafts.length||!!saved().length})));
 }
 dialog.append(E('header',{class:'fp-toolbar'},E('h3',{text:L('Physical splitters','اسپلیترهای فیزیکی')}),btn(L('Close','بستن'),close,{'data-splitter-close':''}),btn(L('Refresh','بازخوانی'),async()=>{if(busy)return;if(drafts.length&&!confirm(L('Discard drafts and review server records?','پیش‌نویس‌ها حذف و ثبت سرور بازخوانی شود؟')))return;drafts=[];port=null;try{await reload();uncertain=false;changed=true;render();status.textContent=L('Read back.','بازخوانی شد.');}catch(e){status.textContent=e.message;}},{'data-splitter-refresh':''})),status,body);
 dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
 dialog.addEventListener('close',()=>{dialog.remove();if(changed&&owns())refresh();});
 mount.append(dialog);dialog.showModal();render();return dialog;
}
