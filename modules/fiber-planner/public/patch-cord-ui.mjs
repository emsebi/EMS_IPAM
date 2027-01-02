import {patchConnectors,previewPatchCord} from './patch-cord.mjs';

export function patchCordForm({E,btn,L,data,active,mutate,isBusy,onChange}){
 const root=E('details',{'data-patch-cord-form':''},E('summary',{text:L('New patch cord','پچ‌کورد جدید')}));
 const field=(title,el)=>E('label',{class:'field'},E('span',{text:title}),el);
 const input=(key,attrs={})=>E('input',{'data-cord-field':key,...attrs});
 const select=(key,choices)=>E('select',{'data-cord-field':key},...choices.map(([value,text])=>E('option',{value,text})));
 const faceName=f=>L(f==='front'?'Front':'Rear',f==='front'?'جلو':'پشت');
 const positionName=p=>L(p,{upper:'بالا',lower:'پایین',single:'تکی'}[p]);
 const code=input('code',{maxLength:64}),name=input('name',{maxLength:120}),length=input('lengthM',{type:'number',min:0.01,max:100000,step:0.01,placeholder:L('Not recorded','ثبت نشده')}),type=select('fiberType',[['SM','SM'],['MM','MM']]);
 const connectorA=select('connectorA',patchConnectors.map(c=>[c,c])),connectorB=select('connectorB',patchConnectors.map(c=>[c,c]));
 const endpoint=(side,title)=>{
  const panel=select(side+'Panel',data.panels.map(p=>[p.id,p.code+' · '+p.name])),face=select(side+'Face',['front','rear'].map(f=>[f,faceName(f)])),port=input(side+'Port',{type:'number',min:1,value:1});
  if(side==='b'&&data.panels.length>1)panel.value=data.panels[1].id;
  const limit=()=>{const p=data.panels.find(p=>p.id===panel.value);port.max=p.adapters*(p.duplex?2:1);};panel.addEventListener('change',limit);limit();
  return{controls:[panel,face,port],value:()=>({panelId:panel.value,panelFace:face.value,port:Number(port.value),panelRevision:data.panels.find(p=>p.id===panel.value).revision}),element:E('fieldset',{},E('legend',{text:title}),field(L('Panel','پنل'),panel),field(L('Face','سمت'),face),field(L('Port','پورت'),port))};
 };
 const a=endpoint('a',L('From socket','سوکت مبدأ')),b=endpoint('b',L('To socket','سوکت مقصد'));
 const inputs=[code,name,type,length,connectorA,connectorB,...a.controls,...b.controls];
 const payload=()=>({code:code.value,name:name.value,fiberType:type.value,lengthM:length.value===''?null:Number(length.value),connectorA:connectorA.value,connectorB:connectorB.value,a:a.value(),b:b.value()});
 const status=E('p',{role:'status','data-cord-status':''}),preview=E('div',{'data-cord-preview':''}),confirm=E('input',{type:'checkbox',disabled:true,'data-cord-confirm':''});
 let reviewed=null,saving=false;
 const messages={fields:L('Invalid fields.','فیلدهای نامعتبر.'),details:L('Enter a code and name.','کد و نام را وارد کنید.'),connector:L('Choose a fiber type and both connectors.','نوع فیبر و کانکتور دو سر را انتخاب کنید.'),length:L('Enter a positive length in metres, up to two decimals, or leave it blank.','طول مثبت بر حسب متر با حداکثر دو رقم اعشار وارد کنید یا خالی بگذارید.'),endpoint:L('Panel unavailable. Reload connections.','پنل در دسترس نیست؛ اتصالات را بازخوانی کنید.'),revision:L('Panel changed. Reload connections.','پنل تغییر کرده؛ اتصالات را بازخوانی کنید.'),face:L('Choose front or rear for both ends.','سمت جلو یا پشت هر دو سر را انتخاب کنید.'),port:L('Choose valid port numbers.','شماره پورت معتبر انتخاب کنید.'),point:L('Both panels must be at this point.','هر دو پنل باید در همین نقطه باشند.'),'same-socket':L('Choose two different sockets.','دو سوکت متفاوت انتخاب کنید.'),occupied:L('A socket is already connected. Reload and review its connection.','یک سوکت اتصال دارد؛ اتصالات را بازخوانی و بررسی کنید.'),duplicate:L('This patch cord code already exists.','این کد پچ‌کورد قبلاً ثبت شده است.')};
 const invalidate=()=>{reviewed=null;confirm.checked=false;confirm.disabled=true;save.disabled=true;preview.replaceChildren();status.textContent=L('Preview and confirm before saving.','پیش از ذخیره، پیش‌نمایش را بررسی و تأیید کنید.');};
 const describe=e=>e.code+' · '+e.name+' · '+faceName(e.panelFace)+' · '+L('Adapter ','آداپتور ')+e.adapter+' · '+L('Port ','پورت ')+e.port+' · '+positionName(e.position);
 const show=btn(L('Preview patch cord','پیش‌نمایش پچ‌کورد'),()=>{
  if(saving||isBusy()||!active())return;invalidate();
  try{reviewed=previewPatchCord(data,payload());const p=reviewed.payload;
   preview.replaceChildren(E('p',{text:p.code.trim()+' · '+p.name.trim()+' · '+p.fiberType+' · '+p.connectorA+' → '+p.connectorB+' · '+(p.lengthM===null?L('Length not recorded','طول ثبت نشده'):p.lengthM+' m')}),E('p',{text:describe(reviewed.a)}),E('p',{text:'↔ '+describe(reviewed.b)}));
   confirm.disabled=false;status.textContent=L('Review these exact sockets. Availability is checked again on save.','همین دو سوکت را بررسی کنید؛ آزاد بودن آن‌ها هنگام ذخیره دوباره کنترل می‌شود.');
  }catch(e){status.textContent=messages[e.message]||e.message;}
 },{'data-cord-show':''});
 const save=btn(L('Save patch cord','ثبت پچ‌کورد'),async()=>{
  if(saving||isBusy()||!active()||!reviewed||!confirm.checked)return;
  if(JSON.stringify(payload())!==JSON.stringify(reviewed.payload)){invalidate();return;}
  saving=true;for(const e of [...inputs,confirm,show,save])e.disabled=true;
  const ok=await mutate('/patch-cords','POST',reviewed.payload);
  if(!ok&&active()&&root.isConnected){for(const e of [...inputs,show])e.disabled=false;invalidate();}
  saving=false;
 },{'data-cord-save':'',disabled:true});
 confirm.onchange=()=>{save.disabled=saving||!reviewed||!confirm.checked;};
 for(const el of inputs)for(const event of ['input','change'])el.addEventListener(event,()=>{invalidate();onChange();});
 root.append(E('p',{class:'fp-muted',text:L('One strand between two panel sockets at this point. Connector compatibility and internal adapter continuity are not verified; equipment ports and duplex cords are not supported yet.','یک رشته بین دو سوکت پنل در همین نقطه. سازگاری کانکتور و پیوستگی داخلی آداپتور تأیید نشده است؛ پورت تجهیزات و پچ‌کورد دوبل هنوز پشتیبانی نمی‌شوند.')}),E('div',{class:'fp-cord-fields'},field(L('Patch cord code','کد پچ‌کورد'),code),field(L('Patch cord name','نام پچ‌کورد'),name),field(L('Fiber type','نوع فیبر'),type),field(L('Length (m, optional)','طول (متر، اختیاری)'),length),field(L('From connector','کانکتور مبدأ'),connectorA),field(L('To connector','کانکتور مقصد'),connectorB),a.element,b.element),show,status,preview,E('label',{},confirm,' ',L('I reviewed these sockets and details','این سوکت‌ها و مشخصات را بررسی کردم')),save);
 invalidate();return root;
}
