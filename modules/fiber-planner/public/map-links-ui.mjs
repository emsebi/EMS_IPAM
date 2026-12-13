// Saved navigation between explicit placements. This never edits optical edges.
export function mapLinksUi({root,E,btn,L,request,canEdit,map,point,owns,navigate}){
 const section=E('section',{class:'fp-map-links',id:'fpMapLinks'}),rows=E('div'),status=E('p',{role:'status',class:'fp-muted'});
 const api='/api/fiber-planner/maps/',live=()=>owns()&&section.isConnected;
 let ticket=0;
 section.append(E('h4',{text:L('Linked maps','نقشه‌های پیوندشده')}),E('p',{class:'fp-muted',text:L('Navigation between saved entry/exit points; this does not connect fibers.','جابه‌جایی بین ورودی/خروجی‌های ثبت‌شده؛ این پیوند، اتصال فیبر نیست.')}),rows,status);
 async function load(){const n=++ticket;status.textContent=L('Loading links…','در حال دریافت پیوندها…');
  try{const data=await request(api+map.id+'/links');if(n!==ticket||!live())return;rows.replaceChildren();
   for(const link of data.items){const forward=link.sourceMapId===map.id&&link.sourcePointId===point.pointId,backward=link.targetMapId===map.id&&link.targetPointId===point.pointId;if(!forward&&!backward)continue;
    const target=forward?'target':'source',entry=E('div',{class:'fp-toolbar'});
    entry.append(btn(link.name+' · '+link[target+'MapCode']+' · '+link[target+'MapName']+' → '+link[target+'PointCode'],()=>{if(live())navigate(link[target+'MapId'],link[target+'PointId']);},{'data-open-map-link':link.id}));
    if(canEdit)entry.append(btn(L('Remove link','حذف پیوند'),async()=>{
     if(!live()||!window.confirm(L('Remove this map navigation link? Points, maps and cables are retained.','این پیوند بین نقشه‌ها حذف شود؟ نقاط، نقشه‌ها و کابل‌ها حفظ می‌شوند.')))return;
     const buttons=[...entry.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
     try{await request(api+link.sourceMapId+'/links/'+link.id,{method:'DELETE',body:JSON.stringify({revision:link.revision})});if(live())await load();}
     catch(e){if(live())status.textContent=e.message;}finally{if(live())buttons.forEach(b=>b.disabled=false);}
    },{'data-remove-map-link':link.id}));
    rows.append(entry);
   }
   status.textContent=data.hasMore?L('First 200 map links shown. Some links may not be listed.','۲۰۰ پیوند اول نقشه نمایش داده می‌شود؛ ممکن است برخی پیوندها در فهرست نباشند.'):!rows.childElementCount?L('No linked map for this point.','برای این نقطه نقشهٔ پیوندشده‌ای ثبت نشده است.'):'';
  }catch(e){if(n===ticket&&live())status.textContent=e.message;}
 }
 function editor(){
  if(!live()||!canEdit)return;
  const dialog=E('dialog',{class:'fp-dialog'}),form=E('form'),error=E('p',{role:'alert',class:'fp-error'});
  const name=E('input',{id:'fpMapLinkName',type:'text',required:'',maxLength:120}),search=E('input',{id:'fpMapLinkSearch',type:'search',maxLength:120}),maps=E('select',{id:'fpMapLinkTarget',required:''}),anchors=E('select',{id:'fpMapLinkAnchor',required:''}),notice=E('p',{role:'status'}),save=E('button',{type:'submit',class:'btn primary',text:L('Save map link','ذخیرهٔ پیوند نقشه'),disabled:true});
  let destination=null,lookup=0,selection=0,busy=false;
  const current=()=>live()&&dialog.isConnected,clear=()=>{destination=null;anchors.replaceChildren();save.disabled=true;};
  const label=(title,el)=>E('label',{class:'field'},E('span',{text:title}),el);
  async function select(){const n=++selection,id=maps.value;clear();error.textContent='';if(!id)return;
   try{const data=await request(api+id);if(n!==selection||!current())return;destination=data.item;
    anchors.append(...destination.placements.map(p=>E('option',{value:p.pointId,text:p.code+' · '+p.name})));
    save.disabled=!anchors.value;notice.textContent=anchors.value?'':L('Place and save an entry point on the destination map first.','ابتدا نقطهٔ ورودی را روی نقشهٔ مقصد جای‌گذاری و ذخیره کنید.');
   }catch(e){if(n===selection&&current())error.textContent=e.message;}
  }
  async function find(){if(busy)return;const n=++lookup;++selection;clear();maps.replaceChildren();error.textContent='';
   try{const data=await request(api.slice(0,-1)+'?'+new URLSearchParams({companyId:map.companyId,q:search.value}));if(n!==lookup||!current())return;
    maps.append(E('option',{value:'',text:L('Choose destination map','انتخاب نقشهٔ مقصد')}),...data.items.filter(m=>m.id!==map.id).map(m=>E('option',{value:m.id,text:m.code+' · '+m.name})));
    notice.textContent=data.hasMore?L('First 200 maps; narrow the search.','۲۰۰ نقشهٔ اول؛ جست‌وجو را محدودتر کنید.'):maps.options.length===1?L('No other matching map.','نقشهٔ دیگری با این مشخصات نیست.'):'';
   }catch(e){if(n===lookup&&current())error.textContent=e.message;}
  }
  maps.addEventListener('change',select);
  form.append(E('h3',{text:L('Link to a detail map','پیوند به نقشهٔ جزئیات')}),E('p',{text:map.code+' · '+point.code}),label(L('Link name','نام پیوند'),name),label(L('Map code or name','کد یا نام نقشه'),search),btn(L('Find maps','جست‌وجوی نقشه‌ها'),find,{id:'fpMapLinkFind'}),label(L('Destination map','نقشهٔ مقصد'),maps),label(L('Entry / exit point','نقطهٔ ورودی / خروجی'),anchors),notice,error,E('div',{class:'fp-toolbar'},save,btn(L('Cancel','انصراف'),()=>dialog.close())));
  dialog.append(form);root.append(dialog);dialog.addEventListener('close',()=>{++lookup;++selection;dialog.remove();});
  form.addEventListener('submit',async e=>{e.preventDefault();if(busy||save.disabled||!current()||!destination)return;busy=true;save.disabled=true;maps.disabled=anchors.disabled=true;error.textContent='';
   try{await request(api+map.id+'/links',{method:'POST',body:JSON.stringify({name:name.value,sourcePointId:point.pointId,targetMapId:destination.id,targetPointId:anchors.value,sourceRevision:map.revision,targetRevision:destination.revision})});dialog.close();if(live())await load();}
   catch(e){if(current())error.textContent=e.message;}finally{busy=false;if(current()){save.disabled=!destination||!anchors.value;maps.disabled=anchors.disabled=false;}}
  });
  dialog.showModal();find();
 }
 section.append(E('div',{class:'fp-toolbar'},btn(L('Refresh links','بازخوانی پیوندها'),load,{id:'fpMapLinksRefresh'}),...(canEdit?[btn(L('Link to a detail map','پیوند به نقشهٔ جزئیات'),editor,{id:'fpMapLinkNew'})]:[])));
 // The caller attaches the section before this read can render its result.
 load();return section;
}
