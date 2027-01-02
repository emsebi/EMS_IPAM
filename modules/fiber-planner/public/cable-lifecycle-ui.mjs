import {isNetworkCable} from './cable.mjs';
export function cableOperation({item,copy,root,E,btn,L,request,current,complete}){
 const path='/api/fiber-planner/cables/'+encodeURIComponent(item.id),dialog=E('dialog',{class:'fp-dialog',id:'fpCableOperation'}),form=E('form');
 const error=E('p',{role:'alert',class:'fp-error'}),status=E('p',{role:'status'}),references=E('ul',{id:'fpDeleteReferences'});
 const confirm=E('input',{id:'fpOperationConfirm',type:'checkbox',required:'',disabled:!copy});
 const submit=E('button',{type:'submit',class:'btn '+(copy?'primary':'danger'),text:copy?L('Create copy','ساخت کپی'):L('Delete cable','حذف کابل'),disabled:true});
 let busy=false,ready=copy;
 const owned=()=>dialog.isConnected&&current();
 const update=()=>{submit.disabled=busy||!ready||!confirm.checked;};
 const close=()=>{if(!busy)dialog.close();};
 const failure=e=>{
  const translations={
   'Cable code already exists in this company':'کد کابل در این شرکت تکراری است.',
   'Cable changed. Reload before trying again.':'کابل تغییر کرده است. پنجره را ببندید و فهرست را بازخوانی کنید.',
   'Cable not found':'کابل موجود نیست یا دسترسی به آن ندارید.',
   'Release core reservations before deleting the cable.':'پیش از حذف کابل، رزرو کورها را آزاد کنید.',
   'Cable is still in use. Remove whole-route and section assignments before deleting.':'کابل هنوز استفاده می‌شود. ابتدا تخصیص‌های کل مسیر و قطعات را بردارید.',
   'Cable is still in use. Remove its references before deleting.':'کابل هنوز استفاده می‌شود. ابتدا ارجاع‌های آن را بردارید.'
  };
  error.textContent=L(e.message,translations[e.message]||e.message);
 };
 const code=E('input',{id:'fpCopyCode',required:'',maxLength:64,value:''}),name=E('input',{id:'fpCopyName',required:'',maxLength:120,value:item.name});
 form.append(E('h3',{id:'fpOperationTitle',text:copy?L('Copy cable','کپی کابل'):L('Delete cable','حذف کابل')}),
  E('strong',{text:item.code+' · '+item.name}),
  E('p',{text:isNetworkCable(item.fiberType)?item.fiberType:item.fiberType+' · '+item.profile.total+' '+L('cores','کور')+' · '+(item.profile.construction==='direct'?L('No tube','بدون تیوب'):item.profile.tubes.length+' '+L('tubes','تیوب'))}));
 dialog.setAttribute('aria-labelledby','fpOperationTitle');
 if(copy)form.append(E('p',{text:L('The new cable keeps this profile, manufacturer markings, fiber type, drawing color and notes. It gets new cable/core IDs in the same company. Routes, sections, connections and reservations are not copied.',
  'کابل جدید پروفایل، نشانه‌های سازنده، نوع فیبر، رنگ ترسیم و یادداشت‌ها را حفظ می‌کند. شناسه‌های کابل و کورها در همین شرکت مستقل‌اند. مسیرها، قطعات، اتصال‌ها و رزروها کپی نمی‌شوند.')}),
  E('label',{class:'field'},E('span',{text:L('New unique code','کد یکتای جدید')}),code),E('label',{class:'field'},E('span',{text:L('Name','نام')}),name));
 else form.append(E('p',{text:L('This removes the cable and its core identities from the library. It does not remove routes, points or maps. Referenced cables cannot be deleted.',
  'این کار کابل و شناسه‌های کورهای آن را از فهرست حذف می‌کند. مسیرها، نقاط و نقشه‌ها حذف نمی‌شوند. کابل دارای ارجاع قابل حذف نیست.')}),status,references);
 form.append(E('label',{class:'fp-confirm'},confirm,E('span',{text:copy?L('Create an independent cable with these details.','یک کابل مستقل با همین مشخصات ساخته شود.'):L('I confirm deletion of this cable.','حذف این کابل را تأیید می‌کنم.')})),error,
  E('div',{class:'fp-toolbar'},submit,btn(L('Cancel','انصراف'),close)));
 confirm.addEventListener('change',update);dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});dialog.addEventListener('close',()=>dialog.remove());
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(!owned()||submit.disabled)return;busy=true;update();error.textContent='';
  try{const result=await request(path+(copy?'/copy':''),{method:copy?'POST':'DELETE',body:JSON.stringify(copy?{revision:item.revision,code:code.value,name:name.value}:{revision:item.revision})});
   if(!owned())return;dialog.close();await complete(copy?result.item:null);
  }catch(e){if(owned())failure(e);}finally{busy=false;update();}
 });
 dialog.append(form);root.append(dialog);dialog.showModal();(copy?code:dialog.querySelector('button[type=button]')).focus();
 if(!copy){
  status.textContent=L('Checking saved references…','در حال بررسی ارجاع‌های ثبت‌شده…');
  request(path+'/delete-preview').then(data=>{
   if(!owned())return;
   if(data.item.revision!==item.revision)throw Error('Cable changed. Reload before trying again.');
   ready=data.canDelete;confirm.disabled=!ready;
   status.textContent=ready?L('No saved route references or reservations. References are checked again when deleting.','ارجاع مسیر یا رزروی ثبت نشده است؛ هنگام حذف دوباره بررسی می‌شود.'):
    L('Deletion blocked. Resolve these references and reservations first:','حذف مجاز نیست. ابتدا این ارجاع‌ها و رزروها را برطرف کنید:');
   for(const ref of data.references)references.append(E('li',{text:ref.code+' · '+ref.name+' · '+(ref.kind==='whole'?L('Whole route','کل مسیر'):L('Route sections (including unreviewed)','قطعات مسیر (شامل بازبینی‌نشده‌ها)'))}));
   if(data.reservedCount)references.append(E('li',{text:L('Release reserved cores in the cable details: ','رزرو کورها را در مشخصات کابل آزاد کنید: ')+data.reservedCount}));
   if(data.hasMore)references.append(E('li',{text:L('More references exist. Only the first 100 are listed.','ارجاع‌های بیشتری وجود دارد؛ فقط ۱۰۰ مورد اول نمایش داده شده است.')}));
   update();
  }).catch(e=>{if(owned()){status.textContent=L('Reference check failed. Close and reopen to retry.','بررسی ارجاع‌ها ناموفق بود. برای تلاش دوباره پنجره را ببندید و باز کنید.');failure(e);}});
 }
}
