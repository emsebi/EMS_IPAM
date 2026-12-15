import {buildLayout,colors} from './engine.mjs';
const palette=['#1677e8','#ef8518','#239f53','#874c2a','#77838f','#ffffff','#e43838','#161616','#f2d53c','#9256cc','#ee8faf','#4fd6d6'];
export function opticalUi({E,btn,L,request,pointId,owns,canEdit}){
 const root=E('section',{class:'fp-core-info'}),body=E('div'),status=E('p',{role:'status'}),base='/api/fiber-planner/optical/'+encodeURIComponent(pointId);
 root.append(E('h4',{text:L('Optical connections','اتصال کورها و پچ پنل')}),btn(L('Open connections','باز کردن اتصالات'),load),status,body);
 let ticket=0,busy=false;
 const active=()=>root.isConnected&&owns();
 const msg=v=>{if(active())status.textContent=v;};
 const field=(title,el)=>E('label',{class:'field'},E('span',{text:title}),el);
 const swatch=c=>E('span',{class:'fp-swatch',style:'background:'+palette[colors.indexOf(c)],'aria-hidden':'true'});
 async function mutate(path,method,payload){if(busy||!active())return;busy=true;try{await request(base+path,{method,...(payload?{body:JSON.stringify(payload)}:{})});if(active())await load();}catch(e){msg(e.message);}finally{busy=false;}}
 async function load(){
  const n=++ticket;msg(L('Loading connections…','در حال دریافت اتصالات…'));
  try{const data=await request(base);if(!active()||n!==ticket)return;body.replaceChildren();msg('');
   const label=e=>e.code+' · '+e.name+' · '+L(e.endSide,e.endSide==='start'?'ابتدا':'انتها');
   const endLabel=e=>{if(e.panelId){const p=data.panels.find(p=>p.id===e.panelId);return (p?.code||'Panel')+' / '+e.port;}const x=data.ends.find(x=>x.cableId===e.cableId&&x.endSide===e.endSide);return (x?label(x):e.cableId)+' / '+e.core;};
   body.append(E('p',{class:'fp-muted',text:L('Only cable ends on one complete route are connectable here. Mid-span cuts and partial routes are not supported yet.','در این نسخه فقط ابتدا یا انتهای کابل دارای یک مسیر کامل قابل اتصال است؛ برش میانی و قطعات مسیر هنوز پشتیبانی نمی‌شوند.')}));
   if(data.links.length){const table=E('table',{},E('thead',{},E('tr',{},...['From','To','Status'].map((x,i)=>E('th',{text:L(x,['مبدأ','مقصد','وضعیت'][i])})))),E('tbody',{},...data.links.map(l=>E('tr',{},E('td',{text:endLabel(l.a)}),E('td',{text:endLabel(l.b)}),E('td',{text:l.stale?L('Route changed','مسیر تغییر کرده'):L('Recorded','ثبت‌شده')})))));body.append(E('div',{style:'overflow:auto'},table));}
   if(canEdit&&data.canEdit){
    const groups=new Map();for(const l of data.links)groups.set(l.groupId,(groups.get(l.groupId)||0)+1);
    for(const [id,count] of groups)body.append(btn(L('Disconnect group ','قطع گروه ')+count,()=>{if(confirm(L('Disconnect this recorded group?','این گروه اتصال قطع شود؟')))mutate('/links/'+id,'DELETE');}));
    const code=E('input',{placeholder:L('Panel code','شماره پچ پنل'),maxLength:64}),name=E('input',{placeholder:L('Panel name','نام پچ پنل'),maxLength:120}),adapters=E('input',{type:'number',min:1,max:288,value:12}),duplex=E('input',{type:'checkbox',checked:true});
    body.append(E('details',{},E('summary',{text:L('New patch panel','پچ پنل جدید')}),field(L('Code','کد'),code),field(L('Name','نام'),name),field(L('Adapters','تعداد آداپتور'),adapters),E('label',{},duplex,' ',L('Duplex (two ports per adapter)','دوبل (دو کور در هر آداپتور)')),btn(L('Save panel','ثبت پچ پنل'),()=>mutate('/panels','POST',{code:code.value,name:name.value,adapters:Number(adapters.value),duplex:duplex.checked}))));
   }
   if(data.panels.length){body.append(E('h5',{text:L('Patch panels','پچ پنل‌ها')}));for(const p of data.panels){const d=E('details',{},E('summary',{text:p.code+' · '+p.name+' · '+p.adapters+' '+L('adapters','آداپتور')}));const occupied=new Set(data.links.flatMap(l=>[l.a,l.b]).filter(x=>x.panelId===p.id).map(x=>x.port));const ports=E('div',{class:'fp-cores'},...Array.from({length:p.adapters*(p.duplex?2:1)},(_,i)=>E('span',{class:'fp-core',text:(i+1)+' · '+(occupied.has(i+1)?L('Connected','متصل'):L('Free','آزاد'))})));d.append(ports);body.append(d);}}
   if(!data.ends.length){body.append(E('p',{text:L('No eligible optical cable ends at this point. Assign a complete route first.','ابتدا یک مسیر کامل برای کابل ثبت کنید؛ این نقطه هنوز سر کابل قابل اتصال ندارد.')}));return;}
   const source=E('select',{'aria-label':L('Source cable','کابل مبدأ')},...data.ends.map((e,i)=>E('option',{value:String(i),text:label(e)})));
   const from=E('input',{type:'number',min:1,value:1}),to=E('input',{type:'number',min:1,value:1}),tube=E('select',{'aria-label':L('Tube or whole cable','تیوب یا کل کابل')});
   const endpoint=(e,first,last)=>({cableId:e.cableId,endSide:e.endSide,routeId:e.routeId,routeRevision:e.routeRevision,stepId:e.stepId,first,last});
   const rowRange=(selection,group,a,b)=>{const e=data.ends[Number(selection.value)];if(!e)return;const layout=buildLayout({cableId:e.cableId,...e.profile});group.replaceChildren(E('option',{value:'custom',text:L('Core range','بازه کور')}),E('option',{value:'all',text:L('Whole cable','کل کابل')}),...layout.map(t=>E('option',{value:String(t.number),text:L('Tube ','تیوب ')+t.number+' · '+t.color+' · '+t.cores[0].number+'–'+t.cores.at(-1).number})));a.max=b.max=e.profile.total;a.value=b.value=1;};
   const applyGroup=(selection,group,a,b)=>{const e=data.ends[Number(selection.value)];if(group.value==='all'){a.value=1;b.value=e.profile.total;}else if(group.value!=='custom'){const t=buildLayout({cableId:e.cableId,...e.profile}).find(t=>String(t.number)===group.value);a.value=t.cores[0].number;b.value=t.cores.at(-1).number;}};
   source.onchange=()=>rowRange(source,tube,from,to);tube.onchange=()=>applyGroup(source,tube,from,to);rowRange(source,tube,from,to);
   body.append(field(L('Cable end','سر کابل'),source),field(L('Select tube','انتخاب تیوب'),tube),field(L('First core','کور ابتدا'),from),field(L('Last core','کور انتها'),to));
   const traceOut=E('div'),trace=btn(L('Trace selected core','ردیابی کور انتخابی'),async()=>{const t=++ticket;try{const e=data.ends[Number(source.value)],r=await request(base+'/trace?'+new URLSearchParams({cableId:e.cableId,endSide:e.endSide,core:from.value}));if(!active()||ticket!==t)return;traceOut.replaceChildren(...r.directions.map((d,i)=>E('div',{},E('h5',{text:L('Direction ','جهت ')+(i+1)}),...d.hops.map(h=>E('p',{text:h.kind==='cable'?h.code+' · '+L('Tube ','تیوب ')+h.tube+' '+h.tubeColor+' · '+L('Core ','کور ')+h.core+' '+h.coreColor+' · '+h.steps.map(s=>s.code).join(' → '):h.kind==='panel'?h.code+' · '+L('Adapter ','آداپتور ')+h.adapter+' · '+L('Port ','کور ')+h.port+' · '+L(h.position,{'upper':'بالا','lower':'پایین','single':'تکی'}[h.position]):L('Splice ','فیوژن ')+h.fromCore+' → '+h.toCore})),E('p',{text:L('End: ','پایان: ')+L(d.reason,{'panel':'پچ پنل','unconnected':'بدون اتصال','route-changed':'مسیر تغییر کرده','route-unavailable':'مسیر نامشخص','loop':'حلقه','limit':'محدودیت'}[d.reason]||d.reason)}))));}catch(e){msg(e.message);}});body.append(trace,traceOut);
   if(!canEdit||!data.canEdit)return;
   const dest=E('select',{},...data.ends.map((e,i)=>E('option',{value:'c'+i,text:label(e)})),...data.panels.map((p,i)=>E('option',{value:'p'+i,text:p.code+' · '+p.name}))),df=E('input',{type:'number',min:1,value:1}),dt=E('input',{type:'number',min:1,value:1});
   const preview=E('div'),show=()=>{preview.replaceChildren();const a=data.ends[Number(source.value)],b=data.ends[Number(dest.value.slice(1))],first=Number(from.value),last=Number(to.value),f=Number(df.value),l=Number(dt.value),count=Math.abs(first-last)+1;if(![first,last,f,l].every(Number.isSafeInteger)||count>288||count!==Math.abs(f-l)+1){preview.textContent=L('Select equal ranges, at most 288.','دو بازه مساوی حداکثر ۲۸۸تایی انتخاب کنید.');return;}
    const al=buildLayout({cableId:a.cableId,...a.profile}).flatMap(t=>t.cores),bl=dest.value.startsWith('c')?buildLayout({cableId:b.cableId,...b.profile}).flatMap(t=>t.cores):null;
    const table=E('table',{},E('tbody',{},...Array.from({length:count},(_,i)=>{const x=first+i*(last>=first?1:-1),y=f+i*(l>=f?1:-1);return E('tr',{},E('td',{},al[x-1]?swatch(al[x-1].color):null,String(x)),E('td',{text:'↔'}),E('td',{},bl?.[y-1]?swatch(bl[y-1].color):null,String(y)));})));preview.append(table);};
   body.append(field(L('Destination cable / panel','کابل مقصد / پچ پنل'),dest),field(L('First destination core/port','کور/پورت ابتدا'),df),field(L('Last destination core/port','کور/پورت انتها'),dt),btn(L('Preview rows','پیش‌نمایش ردیف‌ها'),show),preview,btn(L('Save connections','ثبت اتصالات'),()=>{const a=data.ends[Number(source.value)],i=Number(dest.value.slice(1)),b=dest.value.startsWith('c')?endpoint(data.ends[i],Number(df.value),Number(dt.value)):{panelId:data.panels[i].id,first:Number(df.value),last:Number(dt.value)};mutate('/links','POST',{a:endpoint(a,Number(from.value),Number(to.value)),b});}));
  }catch(e){msg(e.message);}
 }
 return root;
}
