import {buildLayout,colors} from './engine.mjs';
import {parseTubes,cableProfile,isNetworkCable,NETWORK_TYPES} from './cable.mjs';
import {createPlantUi} from './plant-ui.mjs';
import {createMapsUi} from './maps-ui.mjs';
import {createGeographicUi} from './geographic-ui.mjs';
import {cableOperation} from './cable-lifecycle-ui.mjs';
import {coreReservationsUi} from './core-reservations-ui.mjs';
import {createPageRefresh} from './page-refresh.mjs';
const HEX=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#ee8faf','#4fd6d6'];
const FA=['آبی','نارنجی','سبز','قهوه‌ای','خاکستری','سفید','قرمز','مشکی','زرد','بنفش','صورتی','فیروزه‌ای'];
export function createUi({state,page,request}){
 const L=(en,fa)=>state.language==='fa'?fa:en;
 const E=(tag,attrs={},...children)=>{
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(attrs)){
   if(key==='text')node.textContent=value;
   else if(key.startsWith('on'))node.addEventListener(key.slice(2).toLowerCase(),value);
   else if(['value','disabled','checked','open'].includes(key))node[key]=value;
   else node.setAttribute(key,value);
  }
  node.append(...children.flat().filter(x=>x!=null));return node;
 };
 const btn=(label,fn,attrs={})=>E('button',{type:'button',class:'btn',text:label,onClick:fn,...attrs});
 const colorName=c=>L(c,FA[colors.indexOf(c)]);
 const swatch=c=>E('span',{class:'fp-swatch',style:'background:'+HEX[colors.indexOf(c)],'aria-hidden':'true'});
 const marked=x=>[colorName(x.color),x.marker].filter(Boolean).join(' · ');
 const summary=p=>p.total+' '+L('cores','کور')+' · '+(p.construction==='direct'?L('No tube','بدون تیوب'):p.tubes.length+' '+L('tubes','تیوب'));
 let companies=[],companyId='',canEdit=false,items=[],selected=null,sequence=0,root,list,detail,status,search,company;
 const active=()=>state.currentModuleId==='fiber-planner'&&root?.isConnected;
 const msg=value=>{if(active())status.textContent=value;};
 const path=id=>'/api/fiber-planner/cables/'+encodeURIComponent(id);
 function operation(item,copy){
  if(!canEdit||!companyId)return;
  const owner=root,scope=companyId,ticket=sequence,current=()=>active()&&root===owner&&companyId===scope&&sequence===ticket;
  cableOperation({item,copy,root,E,btn,L,request,current,complete:async result=>{
   if(!current())return;search.value='';const refreshed=await refresh();
   if(refreshed&&active()&&root===owner&&companyId===scope){inspect(result);renderList();msg(result?L('Independent cable copy saved.','کپی مستقل کابل ذخیره شد.'):L('Cable deleted. Routes, points and maps are preserved.','کابل حذف شد؛ مسیرها، نقاط و نقشه‌ها محفوظ‌اند.'));}
  }});
 }
 function inspect(item,coreNumber=1){
  selected=item;detail.replaceChildren();if(!item)return;
  const network=isNetworkCable(item.fiberType);
  detail.append(E('div',{class:'fp-toolbar'},E('h3',{text:item.code+' · '+item.name}),canEdit?[
   btn(L('Edit details','ویرایش مشخصات'),()=>editor(item),{id:'fpEdit'}),btn(L('Copy','کپی'),()=>operation(item,true),{id:'fpCopy'}),btn(L('Delete','حذف'),()=>operation(item,false),{id:'fpDelete',class:'btn danger'})]:null),
   E('p',{class:'fp-muted',text:network?L('Network cable · physical documentation','کابل شبکه · مستندسازی فیزیکی'):L('Profile is fixed to preserve core identity.','پروفایل برای حفظ هویت کورها ثابت است.')}));
  const physical=E('section',{class:'fp-core-info',id:'fpCablePhysicalRoutes'},E('h4',{text:L('Physical routes','مسیرهای فیزیکی کابل')}));
  detail.append(physical);
  const target=physical;
  request(path(item.id)+'/delete-preview').then(data=>{
   if(!active()||selected?.id!==item.id||!target.isConnected)return;
   target.append(...data.references.map(r=>btn(r.code+' · '+r.name+' · '+(r.kind==='whole'?L('Whole route','کل مسیر'):L('Sections — review if changed','قطعات مسیر — در صورت تغییر بازبینی شود')),async()=>{if(await plant.open('routes',companyId))await plant.select(r.id);})));
   if(!data.references.length)target.append(E('p',{text:L('No route recorded yet. Assign this cable in Routes.','مسیر ثبت نشده؛ در بخش مسیرها این کابل را به مسیر اختصاص دهید.')}));
   if(data.hasMore)target.append(E('p',{text:L('First 100 references shown.','۱۰۰ ارجاع اول نمایش داده شد.')}));
  }).catch(e=>{if(target.isConnected)target.append(E('p',{text:e.message}));});
  if(network){detail.append(E('p',{text:item.fiberType}),E('p',{class:'fp-notes',text:item.notes||L('No notes','بدون یادداشت')}));return;}
  const layout=buildLayout({cableId:item.id,...item.profile});
  let reservationView;
  const addReservations=choose=>{const owner=root,scope=companyId,ticket=sequence;reservationView=coreReservationsUi({E,btn,L,request,item,layout,swatch,marked,choose,active:()=>active()&&root===owner&&companyId===scope&&sequence===ticket&&selected?.id===item.id,canEdit,path:path(item.id)});detail.append(reservationView.root);reservationView.select(coreNumber);void reservationView.load();};
  if(item.profile.construction==='direct'){
   const cores=layout[0].cores,info=E('section',{id:'fpCoreInfo',class:'fp-core-info','aria-live':'polite'}),bank=E('div',{class:'fp-cores','data-direct-cores':''});
   const find=E('input',{id:'fpCoreNumber',type:'number',min:1,max:cores.length,value:coreNumber});
   const choose=core=>{if(!core)return;reservationView?.select(core.number);find.value=core.number;info.dataset.coreId=core.id;info.replaceChildren(E('strong',{text:L('Core ','کور ')+core.number}),E('p',{},swatch(core.color),marked(core)));for(const b of bank.children)b.setAttribute('aria-pressed',String(b.dataset.coreId===core.id));};
   for(const core of cores){const b=btn(core.number+' · '+marked(core),()=>choose(core),{'data-core':core.number,'data-core-id':core.id,class:'fp-core','aria-pressed':'false'});b.prepend(swatch(core.color));bank.append(b);}
   const goto=()=>choose(cores.find(c=>c.number===Number(find.value)));
   find.addEventListener('change',goto);
   detail.append(E('h4',{text:summary(item.profile)}),E('div',{class:'fp-toolbar'},E('label',{for:'fpCoreNumber',text:L('Find core','یافتن کور')}),find,btn(L('Show','نمایش'),goto)),info,bank,E('p',{class:'fp-notes',text:item.notes||L('No notes','بدون یادداشت')}));
   addReservations(n=>choose(cores.find(c=>c.number===n)));choose(cores.find(c=>c.number===coreNumber)||cores[0]);return;
  }
  const find=E('input',{id:'fpCoreNumber',type:'number',min:1,max:item.profile.total,value:coreNumber});
  const info=E('section',{id:'fpCoreInfo',class:'fp-core-info','aria-live':'polite'}),tree=E('div',{class:'fp-tubes'});
  const tubeRows=E('tbody'),overview=E('div',{class:'fp-tube-overview'},E('table',{id:'fpTubeOverview'},
   E('caption',{text:L('Tube overview · Select a tube to inspect its first core.','جدول تیوب‌ها · برای بررسی اولین کور، تیوب را انتخاب کنید.')}),
   E('thead',{},E('tr',{},...['Tube / marking','Global core range','Count'].map((en,i)=>E('th',{scope:'col',text:L(en,['تیوب / نشانه','بازهٔ کور سراسری','تعداد'][i])})))),tubeRows));
  const choose=(tube,core)=>{
   for(const node of tree.querySelectorAll('[aria-pressed]'))node.setAttribute('aria-pressed',String(node.dataset.coreId===core.id));
   for(const node of overview.querySelectorAll('[data-tube-select]'))node.setAttribute('aria-pressed',String(Number(node.dataset.tubeSelect)===tube.number));
   find.value=core.number;reservationView?.select(core.number);
   info.replaceChildren(E('strong',{text:L('Core ','کور ')+core.number}),E('p',{text:L('Tube ','تیوب ')+tube.number+' · '+marked(tube)}),
    E('p',{text:L('Local core ','کور محلی ')+core.local+' · '+marked(core)}));
   info.dataset.coreId=core.id;
  };
  for(const tube of layout){
   const jump=btn('',()=>{find.value=tube.cores[0].number;goto();},{class:'fp-tube-select','data-tube-select':tube.number,'aria-pressed':'false'});
   jump.append(swatch(tube.color),L('Tube ','تیوب ')+tube.number+' · '+marked(tube));
   tubeRows.append(E('tr',{'data-tube-row':tube.number},E('th',{scope:'row'},jump),
    E('td',{dir:'ltr',text:tube.cores[0].number+'–'+tube.cores.at(-1).number}),E('td',{text:tube.cores.length})));
   const content=E('div',{class:'fp-cores'}),group=E('details',{'data-tube':tube.number});
   group.append(E('summary',{},swatch(tube.color),L('Tube ','تیوب ')+tube.number+' · '+marked(tube)+' · '+tube.cores[0].number+'–'+tube.cores.at(-1).number),content);
   const populate=()=>{if(content.childElementCount)return;for(const core of tube.cores)content.append(btn(core.number+' · '+marked(core),()=>choose(tube,core),{'data-core':core.number,'data-core-id':core.id,'aria-pressed':'false',class:'fp-core'},));
    for(const node of content.children)node.prepend(swatch(tube.cores[Number(node.dataset.core)-tube.cores[0].number].color));};
   group.addEventListener('toggle',()=>{if(group.open)populate();});
   group.populate=populate;tree.append(group);
  }
  const goto=()=>{const n=Number(find.value);if(!Number.isInteger(n)||n<1||n>item.profile.total)return;const tube=layout.find(t=>t.cores.some(c=>c.number===n)),core=tube.cores.find(c=>c.number===n),group=tree.querySelector(`[data-tube="${tube.number}"]`);group.open=true;group.populate();choose(tube,core);};
  find.addEventListener('change',goto);
  detail.append(E('div',{class:'fp-toolbar'},E('label',{for:'fpCoreNumber',text:L('Find core','یافتن کور')}),find,btn(L('Show','نمایش'),goto)),info,overview,tree,
   E('p',{class:'fp-notes',text:item.notes||L('No notes','بدون یادداشت')}));
  addReservations(n=>{find.value=n;goto();});goto();
 }
 function renderList(){
  list.replaceChildren();for(const item of items){
   list.append(btn('',()=>{inspect(item);renderList();},{class:'fp-cable','data-cable-id':item.id,'aria-pressed':String(selected?.id===item.id)}));
   list.lastChild.append(E('span',{class:'fp-route-color',style:'background:'+item.routeColor,'aria-hidden':'true'}),E('strong',{text:item.code}),E('span',{text:item.name}),
     E('small',{text:isNetworkCable(item.fiberType)?L('Network cable','کابل شبکه')+' · '+item.fiberType:item.fiberType+' · '+summary(item.profile)}));
  }
  if(!items.length)list.append(E('p',{text:L('No matching cables in this company.','کابلی با این مشخصات در این شرکت نیست.')}));
 }
 async function refresh(){
  const ticket=++sequence,scope=companyId;selected=null;items=[];detail.replaceChildren();list.replaceChildren();
  if(!scope){msg(L('Choose an authorized company.','یک شرکت مجاز انتخاب کنید.'));return;}
  msg(L('Loading cables…','در حال دریافت کابل‌ها…'));
  try{const data=await request('/api/fiber-planner/cables?'+new URLSearchParams({companyId:scope,q:search.value}));
   if(ticket!==sequence||!active()||companyId!==scope)return;
   items=data.items;renderList();msg(data.hasMore?L('First 200 matches; narrow the search.','۲۰۰ نتیجهٔ اول؛ جست‌وجو را محدودتر کنید.'):L('Saved cable library · no device contact','فهرست کابل‌های ثبت‌شده · بدون تماس با تجهیزات'));return true;
  }catch(e){if(ticket===sequence&&active())msg(e.message);}
 }
 function editor(item=null,network=item?isNetworkCable(item.fiberType):false){
  if(!canEdit||!companyId)return;
  const scope=companyId,owner=root,dialog=E('dialog',{class:'fp-dialog'}),form=E('form'),error=E('p',{role:'alert',class:'fp-error'});
  const fields={};
  const field=(key,label,type='text',value='')=>{const input=E(type==='textarea'?'textarea':'input',{id:'fpField-'+key,...(type==='textarea'?{}:{type}),value});fields[key]=input;return E('label',{class:'field'},E('span',{text:label}),input);};
  form.append(E('h3',{text:item?L('Edit cable details','ویرایش مشخصات کابل'):L('New cable','کابل جدید')}),
   field('code',L('Code','کد'),'text',item?.code||''),field('name',L('Name','نام'),'text',item?.name||''));
  fields.code.required=fields.name.required=true;fields.code.maxLength=64;fields.name.maxLength=120;
  fields.fiberType=E('select',{id:'fpField-fiberType'},...(network?NETWORK_TYPES:['SM','MM']).map(t=>E('option',{value:t,text:t})));fields.fiberType.value=item?.fiberType||(network?'Cat6':'SM');
  form.append(E('label',{class:'field'},E('span',{text:network?L('Network cable category','نوع کابل شبکه'):L('Fiber type','نوع فیبر')}),fields.fiberType),field('routeColor',L('Route drawing color (not core color)','رنگ ترسیم مسیر (جدا از رنگ کور)'),'color',item?.routeColor||'#3157d5'));
  const save=E('button',{type:'submit',class:'btn primary',text:L('Save','ذخیره')});
  let markersBox,markerFields={tube:[],core:[]},reviewed='',preview,confirmation,saving=false,directFields=[];
  const saveState=()=>{save.disabled=saving||(!network&&!item&&(!reviewed||!confirmation?.checked));};
  const profileInput=()=>fields.construction?.value==='direct'?{construction:'direct',total:Number(fields.directTotal.value),coreColors:directFields.map(f=>f.value)}:({tubes:parseTubes(fields.tubes.value),...Object.fromEntries(['tube','core'].map(kind=>[kind+'Markers',markerFields[kind].map(m=>({default:m.default.value,black:m.black.value}))]))});
  const invalidateReview=()=>{reviewed='';if(preview)preview.replaceChildren();if(confirmation){confirmation.checked=false;confirmation.disabled=true;}saveState();};
  if(!item&&!network){
   const preset=E('select',{id:'fpPreset'},E('option',{value:'',text:L('Choose an explicit profile','انتخاب پروفایل صریح')}),
    ...[[[2],'2F · 1×2'],[[4],'4F · 1×4'],[[6],'6F · 1×6'],[[8],'8F · 1×8'],[[12],'12F · 1×12'],[[12,12],'24F · 2×12'],[Array(3).fill(12),'36F · 3×12'],[Array(4).fill(12),'48F · 4×12'],[Array(6).fill(12),'72F · 6×12'],[Array(8).fill(12),'96F · 8×12'],[Array(4).fill(24),'96F · 4×24'],[Array(12).fill(12),'144F · 12×12'],[Array(6).fill(24),'144F · 6×24'],[Array(12).fill(24),'288F · 12×24']].map(([t,label])=>E('option',{value:t.join(','),text:label})));
   fields.construction=E('select',{id:'fpField-construction'},E('option',{value:'tubed',text:L('With tubes','دارای تیوب')}),E('option',{value:'direct',text:L('Direct cores (no tube)','کور مستقیم (بدون تیوب)')}));
   form.append(E('label',{class:'field'},E('span',{text:L('Physical construction','ساختار فیزیکی کابل')}),fields.construction));
   const tubedBox=E('div',{},E('label',{class:'field'},E('span',{text:L('Profile shortcut','الگوی پروفایل')}),preset),field('tubes',L('Cores per tube, in order (comma-separated)','تعداد کور هر تیوب به‌ترتیب، جداشده با کاما')));
   fields.directTotal=E('select',{id:'fpField-directTotal'},...[2,4,8].map(n=>E('option',{value:String(n),text:String(n)})));fields.directTotal.value='4';
   const directBox=E('div',{},E('label',{class:'field'},E('span',{text:L('Numbered cores','تعداد کور شماره‌دار')}),fields.directTotal),E('p',{text:L('Select the actual manufacturer color for each numbered core.','رنگ واقعی هر کور را طبق مشخصات سازنده انتخاب کنید.')})),directColorsBox=E('div',{class:'fp-cores'});directBox.append(directColorsBox);
   directBox.hidden=true;form.append(tubedBox,directBox);
   const drawDirect=()=>{invalidateReview();const old=directFields;directFields=[];directColorsBox.replaceChildren();for(let i=0;i<Number(fields.directTotal.value);i++){const select=E('select',{'data-direct-color':i+1},...colors.map(c=>E('option',{value:c,text:colorName(c)})));select.value=old[i]?.value||colors[i];select.addEventListener('change',invalidateReview);directFields.push(select);directColorsBox.append(E('label',{class:'field'},E('span',{text:L('Core ','کور ')+(i+1)}),select));}};
   fields.tubes.required=true;fields.tubes.maxLength=50000;
   markersBox=E('div',{class:'fp-markers'});form.append(markersBox);
   preview=E('section',{id:'fpProfilePreview',class:'fp-profile-preview','aria-label':L('Profile preview','پیش‌نمایش پروفایل')});
   confirmation=E('input',{id:'fpConfirmProfile',type:'checkbox',required:'',disabled:true});
   confirmation.addEventListener('change',saveState);
   const showPreview=()=>{
    invalidateReview();
    try{
     const profile=cableProfile(profileInput()),layout=buildLayout({cableId:'preview',...profile});
     if(profile.construction==='direct'){
      preview.append(E('strong',{id:'fpPreviewSummary',text:summary(profile)}),E('div',{class:'fp-cores'},...layout[0].cores.map(c=>E('span',{class:'fp-core','data-preview-direct-core':c.number},swatch(c.color),c.number+' · '+marked(c)))));
      reviewed=JSON.stringify(profile);confirmation.disabled=false;error.textContent='';return;
     }
     const number=E('input',{id:'fpPreviewCoreNumber',type:'number',min:1,max:profile.total,value:1});
     const coreInfo=E('p',{id:'fpPreviewCoreInfo','aria-live':'polite'});
     const showCore=()=>{
      const n=Number(number.value),tube=layout.find(t=>t.cores.some(c=>c.number===n)),core=tube?.cores.find(c=>c.number===n);
      coreInfo.replaceChildren(...(core?[swatch(core.color),L('Core ','کور ')+core.number+' · '+L('Tube ','تیوب ')+tube.number+' · '+marked(tube)+' · '+L('Local core ','کور محلی ')+core.local+' · '+marked(core)]:[L('Enter a core number from 1 to ','شمارهٔ کور را از ۱ تا ')+profile.total+L('.',' وارد کنید.')]));
     };
     number.addEventListener('input',showCore);showCore();
     const rows=E('tbody',{},...layout.map(t=>E('tr',{'data-preview-tube':t.number},E('td',{},swatch(t.color),L('Tube ','تیوب ')+t.number+' · '+marked(t)),E('td',{dir:'ltr',text:t.cores[0].number+'–'+t.cores.at(-1).number}),E('td',{text:t.cores.length}))));
     preview.append(E('strong',{id:'fpPreviewSummary',text:profile.total+' '+L('cores','کور')+' · '+profile.tubes.length+' '+L('tubes','تیوب')}),
      E('label',{class:'field'},E('span',{text:L('Inspect a core before saving','بررسی کور پیش از ذخیره')}),number),coreInfo,
      E('div',{class:'fp-preview-table'},E('table',{},E('thead',{},E('tr',{},...['Tube / marking','Global core range','Count'].map((en,i)=>E('th',{scope:'col',text:L(en,['تیوب / نشانه','بازهٔ کور سراسری','تعداد'][i])})))),rows)));
     reviewed=JSON.stringify(profile);confirmation.disabled=false;error.textContent='';
    }catch(e){error.textContent=L('Check the tube counts and all repeat markings: '+e.message,'تعداد کور تیوب‌ها و تمام نشانه‌های گروه تکراری، از جمله نشانهٔ روی مشکی، را کامل و معتبر وارد کنید.');}
   };
   form.append(btn(L('Preview profile','پیش‌نمایش پروفایل'),showPreview,{id:'fpPreviewProfile'}),preview,
    E('label',{class:'fp-confirm'},confirmation,E('span',{text:L('I confirm this tube/core grouping and manufacturer markings.','این گروه‌بندی تیوب/کور و نشانه‌های سازنده را تأیید می‌کنم.')})));
   const markers=()=>{
    invalidateReview();
    const old=markerFields;markerFields={tube:[],core:[]};markersBox.replaceChildren();
    try{const counts=parseTubes(fields.tubes.value),groups={tube:Math.floor((counts.length-1)/12),core:Math.floor((Math.max(...counts)-1)/12)};
     // Large custom profiles are accepted by the API, but the form stays bounded.
     if(groups.tube+groups.core>24)throw new Error(L('Use at most 24 repeat groups in this form.','در این فرم حداکثر ۲۴ گروه تکرار مجاز است.'));
     for(const kind of ['tube','core'])for(let i=0;i<groups[kind];i++){
      const a=E('input',{required:'',maxLength:80,value:old[kind][i]?.default.value||'','aria-label':kind+' group '+(i+2)+' marking'});
      const b=E('input',{required:'',maxLength:80,value:old[kind][i]?.black.value||'','aria-label':kind+' group '+(i+2)+' black marking'});
      markerFields[kind].push({default:a,black:b});
      a.addEventListener('input',invalidateReview);b.addEventListener('input',invalidateReview);
      markersBox.append(E('fieldset',{},E('legend',{text:(kind==='tube'?L('Tube','تیوب'):L('Core','کور'))+' '+L('group ','گروه ')+(i+2)}),
       E('label',{class:'field'},E('span',{text:L('Manufacturer marking','نشانهٔ سازنده')}),a),E('label',{class:'field'},E('span',{text:L('Marking on black (contrast)','نشانه روی مشکی (با کنتراست)')}),b)));
     }
     error.textContent='';
    }catch(e){error.textContent=e.message;}
   };
   fields.construction.addEventListener('change',()=>{const direct=fields.construction.value==='direct';tubedBox.hidden=direct;directBox.hidden=!direct;fields.tubes.disabled=direct;markersBox.hidden=direct;if(direct){markerFields={tube:[],core:[]};markersBox.replaceChildren();drawDirect();}else markers();});
   fields.directTotal.addEventListener('change',drawDirect);
   fields.tubes.addEventListener('input',()=>{preset.value='';invalidateReview();});fields.tubes.addEventListener('change',markers);preset.addEventListener('change',()=>{fields.tubes.value=preset.value;markers();});
  }else if(!network)form.append(E('p',{class:'fp-muted',text:L('Company and tube/core profile cannot be changed.','شرکت و پروفایل تیوب/کور قابل تغییر نیستند.')}));
  form.append(field('notes',L('Notes','یادداشت'),'textarea',item?.notes||''));fields.notes.maxLength=4000;
  saveState();
  form.append(error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));dialog.append(form);root.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove());
  form.addEventListener('submit',async event=>{
   event.preventDefault();if(save.disabled||saving)return;
   error.textContent='';
   try{
    const body=Object.fromEntries(['code','name','fiberType','routeColor','notes'].map(k=>[k,fields[k].value]));
    if(item)body.revision=item.revision;
    else if(!network){Object.assign(body,profileInput());if(!confirmation.checked||JSON.stringify(cableProfile(body))!==reviewed){invalidateReview();throw new Error(L('Preview and confirm the current profile before saving.','پیش از ذخیره، پروفایل فعلی را پیش‌نمایش و تأیید کنید.'));}}
    saving=true;saveState();const intent=sequence;
    const result=await request(item?path(item.id):'/api/fiber-planner/cables?'+new URLSearchParams({companyId:scope}),{method:item?'PUT':'POST',body:JSON.stringify(body)});
    if(!active()||root!==owner||companyId!==scope||sequence!==intent)return;
    dialog.close();search.value='';const refreshed=await refresh();if(refreshed&&active()&&root===owner&&companyId===scope){inspect(result.item);renderList();}
   }catch(e){if(dialog.isConnected)error.textContent=e.message;}finally{saving=false;saveState();}
  });
  dialog.showModal();fields.code.focus();
 }
 async function openPage(){
  const ticket=++sequence;state.view='module';state.currentModuleId='fiber-planner';
  root=E('section',{class:'fp-shell'});page.replaceChildren(root);pageRefresh.begin(root);
  status=E('p',{id:'fpStatus',role:'status',class:'fp-muted'});company=E('select',{id:'fpCompany','aria-label':L('Company','شرکت')});
  search=E('input',{id:'fpSearch',type:'search',maxLength:120,placeholder:L('Code or name','کد یا نام')});
  list=E('nav',{class:'fp-list','aria-label':L('Cables','کابل‌ها')});detail=E('section',{id:'fpDetails',class:'fp-detail'});
  const add=btn(L('New fiber cable','کابل فیبر جدید'),()=>editor(),{id:'fpNew',disabled:true});
  const addNetwork=btn(L('New network cable','کابل شبکه جدید'),()=>editor(null,true),{id:'fpNewNetwork',disabled:true});
  root.append(E('h2',{text:L('Fiber & network cables','فیبر و کابل شبکه')}),
   E('nav',{class:'fp-toolbar','aria-label':L('Fiber sections','بخش‌های فیبر')},btn(L('Geographic map','نقشه جغرافیایی'),()=>geo.open(companyId),{'data-fp-tab':'geographic',class:'btn primary'}),btn(L('Maps','نقشه‌ها'),()=>maps.open(companyId),{'data-fp-tab':'maps'}),btn(L('Fibers','فیبرها'),openPage,{'aria-current':'page'}),
    btn(L('Points','نقاط'),()=>plant.open('points',companyId),{'data-fp-tab':'points'}),btn(L('Routes','مسیرها'),()=>plant.open('routes',companyId),{'data-fp-tab':'routes'})),
   E('p',{class:'fp-muted',text:L('Saved cables and physical routes · Image maps are available; optical connections remain under development.','کابل‌ها و مسیرهای ثبت‌شده · نقشهٔ تصویری موجود است؛ اتصال نوری هنوز در حال توسعه است.')}),
   E('form',{class:'fp-toolbar',onSubmit:e=>{e.preventDefault();refresh();}},company,search,E('button',{type:'submit',class:'btn',text:L('Search / refresh','جست‌وجو / بازخوانی')}),add,addNetwork),status,
   E('div',{class:'fp-workspace'},list,detail));
  company.addEventListener('change',()=>{companyId=company.value;search.value='';add.disabled=addNetwork.disabled=!canEdit||!companyId;refresh();});
  try{const data=await request('/api/fiber-planner/companies');if(ticket!==sequence||!active())return;
   companies=data.items;canEdit=data.canEdit;company.replaceChildren(E('option',{value:'',text:L('Choose company','انتخاب شرکت')}),...companies.map(c=>E('option',{value:c.id,text:c.name})));
   companyId=companies.some(c=>c.id===companyId)?companyId:companies.length===1?companies[0].id:'';company.value=companyId;add.disabled=addNetwork.disabled=!canEdit||!companyId;
   pageRefresh.mount({root,company,scope:()=>companyId,canEdit});
   await refresh();
  }catch(e){if(ticket===sequence&&active())msg(e.message);}
 }
 const pageRefresh=createPageRefresh({state,page,request,E,btn,L,reopen:()=>geo.open(companyId)});
 const geo=createGeographicUi({state,page,request,E,btn,L,pageRefresh,openMaps:(scope,id,anchor)=>maps.open(scope,id,anchor),openCables:scope=>{companyId=scope;return openPage();},openPlant:async(k,scope,id)=>{if(await plant.open(k,scope))if(id)await plant.select(id);}});
 const maps=createMapsUi({state,page,request,E,btn,L,pageRefresh,openGeo:scope=>geo.open(scope),openCables:scope=>{companyId=scope;return openPage();},openPlant:async(k,scope,id)=>{if(await plant.open(k,scope))if(id)await plant.select(id);}});
 const plant=createPlantUi({state,page,request,E,btn,L,pageRefresh,openGeo:scope=>geo.open(scope),openMaps:(scope,id)=>maps.open(scope,id),openCables:scope=>{companyId=scope;return openPage();}});
 return {openPage:pageRefresh.open};
}
