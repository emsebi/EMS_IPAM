import {readTerrainReport,terrainPathKey,MAX_TERRAIN_REPORT_BYTES} from './terrain-report.mjs?v=0.2.5-lab.1';
import {normalizeInput,radioBudget,assessTerrain,profileBounds,terrainElevationSummary,requiredOppositeTower} from './model.mjs?v=0.2.4-lab.1';
import {RADIO_PROFILES,RADIO_BRANDS,radioById,protocolOverlap,modulationOptions,estimateRadioCapacity} from './radio-profiles.mjs?v=0.2.2-lab.2';

import {buildPrintableReport} from './print-report.mjs?v=0.2.5-lab.1';
import {rfReferenceChoices,rfReferenceSelection,applyRfReference,appliedRfReference} from './rf-reference.mjs?v=0.2.4-lab.1';

const INITIAL=()=>({
 a:{latitude:'',longitude:''},b:{latitude:'',longitude:''},
 siteA:{building:0,tower:12,mount:0},siteB:{building:0,tower:12,mount:0},
 frequencyGHz:5.8,txDbm:20,gainA:27,gainB:27,lossA:1,lossB:1,otherLoss:0,
 sensitivityDbm:-80,txBDbm:null,sensitivityADbm:null,kFactor:4/3,fresnelClearance:0.6,deviceA:'',deviceB:'',
 radioA:'custom',radioB:'custom',protocol:'802.11ac',channelWidthMHz:40,spatialStreams:2,modulation:''
});
const DEM_NOTE='SRTM90m · approx. 90 m DEM, not a survey; no trees/buildings captured';
export function createUi(ctx){
 const {state,page,request,toast}=ctx;
 const L=(english,persian)=>state.language==='fa'?persian:english;
 let input=INITIAL(),active='a',profile=null,profileKey='',scenarioName='',scenarios=[],busy=false,notice='',profileError='',referenceChoice='',terrainSequence=0;
 let scenarioSequence=0,scenarioPending=false,scenarioError='';
 let planRevision=0,listSequence=0,savePending=false,saveState='idle',saveName='',saveError='';
 let importSequence=0,terrainPreview=null,importError='',importPending=false;
 const ID='link-planner';
 const current=()=>state.view==='module'&&state.currentModuleId===ID;
 const doc=()=>document;
 const txt=value=>String(value??'');
 const E=(tag,attrs={},...children)=>{
  const n=['svg','path','line','text','rect','g','circle','polyline'].includes(tag)
    ?doc().createElementNS('http://www.w3.org/2000/svg',tag):doc().createElement(tag);
  for(const [key,value] of Object.entries(attrs)){
   if(value===undefined||value===null)continue;
   if(key==='text')n.textContent=txt(value);
   else if(key==='class')n.className=txt(value);
   else if(key==='value')n.value=txt(value);
   else if(key==='checked')n.checked=Boolean(value);
   else if(key==='onClick')n.addEventListener('click',value);
   else if(key==='onChange')n.addEventListener('change',value);
   else if(key==='onInput')n.addEventListener('input',value);
   else n.setAttribute(key,txt(value));
  }
  for(const child of children.flat())if(child!==null&&child!==undefined)n.append(child instanceof Node?child:doc().createTextNode(txt(child)));
  return n;
 };
 const button=(label,action,cls='')=>E('button',{type:'button',class:'btn '+cls,text:label,onClick:action});
 const text=(value,cls='')=>E('p',{class:cls,text:value});
 const row=(...children)=>E('div',{class:'lp-row'},...children);
 const card=(heading,...content)=>E('section',{class:'lp-card'},E('h3',{text:heading}),...content);
 const get=path=>path.split('.').reduce((v,k)=>v?.[k],input);
 const clearReference=()=>{input.rfReferenceMode='';input.rfReferenceRevision='';referenceChoice='';};
 const set=(path,value)=>{if(/^[ab]\.(latitude|longitude)$/.test(path)&&String(get(path))!==String(value))invalidateTerrainRequest();
   const keys=path.split('.');if(keys.length===2)input[keys[0]][keys[1]]=value;else input[path]=value;
   if(['txDbm','txBDbm','sensitivityDbm','sensitivityADbm','frequencyGHz','channelWidthMHz','spatialStreams'].includes(path))clearReference();sync();};
 const coordKey=terrainPathKey;
 const validPlan=()=>{try{return {value:normalizeInput(input),error:''};}catch(e){return {value:null,error:e.message};}};
 const number=(n,digits=1)=>Number.isFinite(n)?Number(n).toLocaleString('en-US',{maximumFractionDigits:digits,minimumFractionDigits:digits}):'—';
 const metric=(label,value,small='')=>E('div',{class:'lp-metric'},E('small',{text:label}),E('strong',{text:value}),E('span',{text:small}));
 const siteRow=(label,path,min,max,step='1')=>E('label',{class:'lp-field'},E('span',{text:label}),E('input',{
   type:'number',step,min,max,'data-path':path,value:get(path),
   onInput:event=>set(path,event.target.value)
 }));
 const stringRow=(label,path,placeholder='')=>E('label',{class:'lp-field'},E('span',{text:label}),E('input',{
   type:'text',maxlength:90,placeholder,value:get(path),onInput:event=>set(path,event.target.value)
 }));
 function deviceChoices(which){
   const code='radio'+which.toUpperCase(),current=radioById(input[code]),label=which.toUpperCase();
   const brand=E('select',{id:'lpBrand'+label,onChange:event=>{
     const first=RADIO_PROFILES.find(p=>p.brand===event.target.value);
     if(!first)return;
     input[code]=first.id;
     clearReference();
     if(first.antennaGainDbi!==null){
       const gainKey=which==='a'?'gainA':'gainB';
       input[gainKey]=first.antennaGainDbi;
       const field=page.querySelector('[data-path="'+gainKey+'"]');
       if(field)field.value=String(input[gainKey]);
     }
     rebuildRadioControls();sync();
   }},RADIO_BRANDS.map(b=>E('option',{value:b,text:b,selected:b===current.brand?true:null})));
   const model=E('select',{id:'lpModel'+label,onChange:event=>{
     input[code]=event.target.value;
     clearReference();
     const profile=radioById(event.target.value);
     const gainKey=which==='a'?'gainA':'gainB';
     if(profile.antennaGainDbi!==null){
       input[gainKey]=profile.antennaGainDbi;
       const gainField=page.querySelector('[data-path="'+gainKey+'"]');
       if(gainField)gainField.value=String(input[gainKey]);
     }
     rebuildRadioControls();sync();
   }});
   const details=E('div',{class:'lp-profile-info',id:'lpProfileInfo'+label});
   return E('div',{class:'lp-device-group'},
     E('h4',{text:L('Site ','سایت ')+label}),
     E('div',{class:'lp-field-grid'},
       E('label',{class:'lp-field'},E('span',{text:L('Manufacturer','سازنده')}),brand),
       E('label',{class:'lp-field'},E('span',{text:L('Model / family','مدل / خانواده')}),model)),
     details);
 }
 function rebuildRadioControls(){
   for(const which of ['a','b']){
     const letter=which.toUpperCase(),profile=radioById(input['radio'+letter]);
     const model=doc().getElementById('lpModel'+letter),brand=doc().getElementById('lpBrand'+letter);
     if(!model||!brand)continue;
     brand.value=profile.brand;
     model.replaceChildren(...RADIO_PROFILES.filter(p=>p.brand===profile.brand).map(p=>E('option',{value:p.id,text:p.model})));
     model.value=profile.id;
     const details=doc().getElementById('lpProfileInfo'+letter);
     if(details){
       details.replaceChildren();
       if(profile.notes)details.append(text(profile.notes,'lp-muted'));
       if(profile.source)details.append(E('a',{href:profile.source,target:'_blank',rel:'noopener noreferrer',text:L('Manufacturer datasheet','مشخصات سازنده')}));
       if(profile.antennaGainDbi!==null)details.append(text(L('Integrated antenna gain: ','گین آنتن داخلی: ')+profile.antennaGainDbi+' dBi','lp-muted'));
     }
   }
   const select=doc().getElementById('lpProtocol');
   if(select){
     const protocols=protocolOverlap(input.radioA,input.radioB);
     if(!protocols.includes(input.protocol))input.protocol=protocols[0]||'';
     select.replaceChildren(...(protocols.length?protocols:[null]).map(p=>E('option',{value:p||'',text:p||L('No compatible PHY','پروتکل مشترک وجود ندارد')})));
     select.value=input.protocol;
   }
   const mod=doc().getElementById('lpModulation');
   if(mod){
     const modes=modulationOptions(input.radioA,input.radioB);
     if(!modes.includes(input.modulation))input.modulation='';
     mod.replaceChildren(E('option',{value:'',text:L('Auto / not verified','خودکار / تأییدنشده')}),
       ...modes.map(x=>E('option',{value:x,text:x})));
     mod.value=input.modulation;
     mod.disabled=input.protocol!=='Digital microwave ACM'||modes.length===0;
   }
 }
 function renderRfReference(){
   const host=doc().getElementById('lpRfReference');if(!host)return;
   const choices=rfReferenceChoices(input);
   if(!choices.some(row=>row.id===referenceChoice))referenceChoice='';
   const preview=rfReferenceSelection(input,referenceChoice),applied=appliedRfReference(input);
   host.replaceChildren();
   host.append(text(L('Copy published TX/RX values into both sites only after checking their conditions. No radio is contacted.','پس از بررسی شرایط، مقادیر TX/RX منتشرشده را به ورودی هر دو سایت منتقل کنید. هیچ اتصالی به رادیو انجام نمی‌شود.'),'lp-muted'));
   if(!choices.length){host.append(text(L('No common RF table for the selected models, frequency and protocol. Manual RF inputs remain available.','برای مدل‌ها، فرکانس و پروتکل انتخاب‌شده جدول RF مشترک نداریم. ورود دستی مقادیر همچنان فعال است.'),'lp-muted'));return;}
   host.append(E('label',{class:'lp-field'},E('span',{text:L('Published mode — reference only','مد منتشرشده — فقط مرجع')}),
     E('select',{id:'lpRfMode',value:referenceChoice,onChange:event=>{referenceChoice=event.target.value;renderRfReference();}},
       E('option',{value:'',text:L('Select a reference row','انتخاب ردیف مرجع')}),choices.map(r=>E('option',{value:r.id,text:r.label,selected:r.id===referenceChoice?true:null})))));
   if(preview){
     for(const side of ['a','b']){const p=preview[side];host.append(E('div',{class:'lp-profile-info'},
       E('b',{text:side.toUpperCase()+' · '+p.model}),
       E('p',{dir:'ltr',text:'TX '+p.txDbm+' dBm · RX sensitivity '+p.rxDbm+' dBm'}),
       E('a',{href:p.source,target:'_blank',rel:'noopener noreferrer',text:L('Manufacturer source','منبع سازنده')})));}
     host.append(text(L('Checked: ','بررسی منبع: ')+preview.revision,'lp-muted'));
   }
   host.append(text(L('The published table does not specify channel width, spatial streams or BER. These are provisional assumptions, not a validated MCS/throughput prediction. Verify firmware, regional variant and EIRP limits.','جدول سازنده پهنای کانال، تعداد استریم و BER را مشخص نکرده است. این مقادیر فرض موقت‌اند، نه پیش‌بینی تأییدشده MCS یا throughput. نسخه نرم‌افزار، مدل منطقه‌ای و محدودیت EIRP بررسی شود.'),'lp-notice'),
     E('button',{id:'lpApplyRfReference',type:'button',class:'btn',disabled:preview?null:true,text:L('Copy reference to both sites','انتقال مقادیر مرجع به هر دو سایت'),onClick:()=>{
       try{planIntent();invalidateScenarioLoad();input=applyRfReference(input,referenceChoice);
         for(const key of ['txDbm','txBDbm','sensitivityADbm','sensitivityDbm']){const field=page.querySelector('[data-path="'+key+'"]');if(field)field.value=String(input[key]);}
         sync();
       }catch(error){toast(error.message);}
     }}),E('p',{id:'lpRfApplied',class:'lp-muted',text:applied?L('Inputs match published reference: ','ورودی‌ها مطابق مرجع منتشرشده: ')+applied.label:L('No RF reference applied; current values are manual.','مرجع RF اعمال نشده؛ مقادیر فعلی دستی‌اند.')}));
 }
 function activeButton(which){
   active=which;
   for(const b of page.querySelectorAll('.lp-pick'))b.classList.toggle('selected',b.dataset.site===which);
   sendMap();
 }
 function sendMap(fit=false){
   const frame=doc().getElementById('lpMap');
   if(!frame)return;
   const a=input.a,b=input.b;
   const valid=p=>p&&p.latitude!==''&&p.longitude!==''&&Number.isFinite(Number(p.latitude))&&Number.isFinite(Number(p.longitude))&&Math.abs(Number(p.latitude))<=90&&Math.abs(Number(p.longitude))<=180;
   const plan=profile ? validPlan().value : null;
   const heights=plan&&profileKey===coordKey(plan)&&Array.isArray(profile.elevations)&&
     profile.elevations.length>=3&&profile.elevations.every(n=>typeof n==='number'&&Number.isFinite(n))
     ?profile.elevations:null;
   frame.contentWindow?.postMessage({type:'ems:planner:data',
     a:valid(a)?{latitude:Number(a.latitude),longitude:Number(a.longitude)}:null,
     b:valid(b)?{latitude:Number(b.latitude),longitude:Number(b.longitude)}:null,
     terrainHeights:heights,active,fit},location.origin);
 }
 function focusSite(which){
   const p=input[which];
   if(!p||p.latitude===''||p.longitude===''||!Number.isFinite(Number(p.latitude))||!Number.isFinite(Number(p.longitude)))
     return toast(L('Enter the coordinates for this site first.','ابتدا مختصات این سایت را وارد کنید.'));
   sendMap();
   doc().getElementById('lpMap')?.contentWindow?.postMessage({type:'ems:planner:focus',which},location.origin);
 }
 function chart(analysis){
   const box=E('div',{class:'lp-chart'});
   if(!analysis||!Array.isArray(analysis.samples)){
     box.append(text(L('Terrain profile unavailable. Load valid SRTM elevation data to assess clearance.','پروفایل زمین در دسترس نیست. ابتدا ارتفاعات معتبر SRTM را دریافت کنید.'),'lp-muted'));
     return box;
   }
   const p=analysis.samples,bounds=profileBounds(p);
   const elevation=terrainElevationSummary(p);
   const x=i=>52+i/(p.length-1)*850;
   const y=m=>285-(m-bounds.min)/(bounds.max-bounds.min)*238;
   const svg=E('svg',{viewBox:'0 0 960 320',role:'img','aria-label':L('Terrain, line of sight and Fresnel clearance profile','پروفایل ارتفاع زمین، دید مستقیم و فرنل')});
   const pathValues=key=>p.map((s,i)=>(i===0?'M':'L')+x(i).toFixed(2)+' '+y(s[key]).toFixed(2)).join(' ');
   const ground=pathValues('groundM')+' L '+x(p.length-1)+' 292 L '+x(0)+' 292 Z';
   const add=(tag,attrs)=>svg.append(E(tag,attrs));
   for(const [pos,label] of [[0,'0'],[.5,number(bounds.min+(bounds.max-bounds.min)*.5,0)],[1,number(bounds.max,0)]]){
     const yy=285-pos*238;
     add('line',{x1:50,y1:yy,x2:907,y2:yy,stroke:'var(--lp-grid,#dbe5ee)','stroke-width':1});
     add('text',{x:4,y:yy+4,fill:'var(--lp-muted,#677b8e)','font-size':12,text:label});
   }
   add('path',{d:ground,fill:'rgba(101,137,108,.25)',stroke:'none'});
   add('path',{d:pathValues('groundM'),fill:'none',stroke:'#498e66','stroke-width':2.5,'data-line':'ground'});
   add('path',{d:pathValues('requiredM'),fill:'none',stroke:'#ef9a43','stroke-width':2,'stroke-dasharray':'6 5','data-line':'fresnel'});
   add('path',{d:pathValues('lineM'),fill:'none',stroke:'#2469bb','stroke-width':2.5,'data-line':'los'});
   add('text',{x:50,y:312,fill:'var(--lp-muted,#677b8e)','font-size':12,text:'0 km'});
   add('text',{x:838,y:312,fill:'var(--lp-muted,#677b8e)','font-size':12,text:number(p.at(-1).distanceKm,2)+' km'});
   // Hover/focus reads the nearest SRTM sample; no interpolated obstacles are invented.
   const detail=E('div',{class:'lp-terrain-probe',role:'status','aria-live':'off',text:L('Move over the graph to inspect sampled elevation and clearance.','برای دیدن ارتفاع و وضعیت دید در نقاط نمونه‌برداری‌شده، نشانگر را روی نمودار ببرید.')});
   const probeAt=index=>{
     const point=p[Math.max(0,Math.min(p.length-1,index))];
     detail.textContent=L('Distance ','فاصله ')+number(point.distanceKm,2)+' km · '+L('Ground ','ارتفاع زمین ')+number(point.groundM,1)+' m · LOS '+number(point.lineM,1)+' m · '+L('Clearance ','فاصله آزاد ')+number(point.clearanceM,1)+' m';
   };
   svg.addEventListener('pointermove',event=>{
     const rect=svg.getBoundingClientRect();
     const coord=(event.clientX-rect.left)*960/Math.max(rect.width,1);
     probeAt(Math.round((coord-52)/850*(p.length-1)));
   });
   svg.setAttribute('tabindex','0');
   let focused=0;
   svg.addEventListener('focus',()=>probeAt(focused));
   svg.addEventListener('keydown',event=>{
     if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
     event.preventDefault();
     focused=Math.max(0,Math.min(p.length-1,focused+(event.key==='ArrowRight'?1:-1)));
     probeAt(focused);
   });
   box.append(E('div',{class:'lp-terrain-profile-header'},
     E('h4',{text:L('Terrain elevation profile — A to B','پروفایل ارتفاع زمین — از A تا B')}),
     E('small',{text:profile?.loadedFrom==='report-file'?L('Offline report samples · meters above sea level · source not verified','نمونه‌های گزارش آفلاین · متر از سطح دریا · منبع تأیید نشده'):L('SRTM90 sampled ground elevations · meters above sea level','ارتفاع زمین از نمونه‌های SRTM90 · متر از سطح دریا')})),
     E('div',{class:'lp-terrain-metrics'},
       metric(L('Site A ground','ارتفاع زمین A'),number(elevation.startM,1)+' m'),
       metric(L('Site B ground','ارتفاع زمین B'),number(elevation.endM,1)+' m'),
       metric(L('B − A ground','اختلاف ارتفاع B و A'),(elevation.deltaM>0?'+':'')+number(elevation.deltaM,1)+' m'),
       metric(L('Terrain low / high','کمترین / بیشترین ارتفاع'),number(elevation.minM,1)+' / '+number(elevation.maxM,1)+' m'),
       metric(L('Terrain relief','دامنه تغییر ارتفاع'),number(elevation.reliefM,1)+' m'),
       metric(L('Highest point at','بلندترین نقطه در'),number(elevation.highestAtKm,2)+' km')),
     svg,detail,E('div',{class:'lp-chart-legend'},
     E('span',{},E('b',{class:'lp-dot terrain'}),L('Ground','زمین')),
     E('span',{},E('b',{class:'lp-dot los'}),'LOS'),
     E('span',{},E('b',{class:'lp-dot fresnel'}),L('Terrain + curvature + Fresnel clearance','زمین + انحنای زمین + فرنل'))),
     text(L('Sampled DEM only: ridges between samples, buildings and trees may be missing.','فقط نمونه‌های مدل ارتفاعی: پستی‌وبلندی بین نقاط، ساختمان‌ها و درختان ممکن است ثبت نشده باشند.'),'lp-muted'));
   return box;
 }
 function results(){
   const host=doc().getElementById('lpResults');if(!host)return;
   host.replaceChildren();
   const outcome=validPlan();
   if(!outcome.value){host.append(text(L('Choose two distinct points and valid radio parameters.','دو نقطه متفاوت و پارامترهای معتبر انتخاب کنید.'),'lp-notice'));return;}
   const v=outcome.value,b=radioBudget(v);
   const hasProfile=profile&&profileKey===coordKey(v);
   const assessment=hasProfile?assessTerrain(v,profile.elevations):null;
   const minB=hasProfile?requiredOppositeTower(v,profile.elevations,'a'):null;
   const minA=hasProfile?requiredOppositeTower(v,profile.elevations,'b'):null;
   const capacity=estimateRadioCapacity(v,b);
   const status=assessment?.status==='clear'?L('Sampled path clear','مسیر نمونه‌برداری‌شده باز است'):
     assessment?.status==='obstructed'?L('Sampled path obstructed','مسیر نمونه‌برداری‌شده دارای مانع است'):
     L('Terrain not verified','ارتفاع مسیر تأیید نشده');
   const header=E('div',{class:'lp-results-head'},E('h3',{text:L('Path results','نتایج مسیر')}),
      E('span',{class:'lp-state '+(assessment?.status||'unknown'),text:status}));
   host.append(header,E('div',{class:'lp-metrics'},
     metric(L('Distance','فاصله'),number(b.distanceKm,2)+' km',L('Great-circle GPS','مستقیم جغرافیایی')),
     metric('FSPL',number(b.fsplDb)+' dB',L('Free-space estimate','مدل فضای آزاد')),
     metric(L('Min Fresnel clearance','کمترین فاصله آزاد فرنل'),
       assessment?.worst?number(assessment.worst.clearanceM,1)+' m':'—',
       assessment?.worst?L('At ','در ')+number(assessment.worst.distanceKm,2)+' km':L('Requires terrain data','نیازمند پروفایل زمین')),
     metric(L('Raise both antennas by','افزایش ارتفاع هر دو آنتن'),
       assessment?.status==='obstructed'?number(assessment.recommendedRaiseBothM,1)+' m':assessment?.status==='clear'?'0 m':'—',
       L('Uniform estimated increase','افزایش یکسان و تقریبی'))
   ));
   const direction=(id,label,eirp,rx,margin,transmitter,receiver)=>E('section',{id},
     E('h4',{dir:'ltr',text:label}),E('div',{class:'lp-metrics'},
       metric('EIRP '+transmitter,number(eirp)+' dBm',L('Check legal limits','محدودیت قانونی بررسی شود')),
       metric('RX '+receiver,number(rx)+' dBm',L('Theoretical received power','توان دریافتی نظری')),
       metric(L('Margin at ','حاشیه در ')+receiver,number(margin)+' dB',L('Vs entered sensitivity','براساس حساسیت ورودی'))));
   const limiting=b.limitingDirection==='equal'?L('Equal margins','حاشیه برابر'):b.limitingDirection==='a-to-b'?'A → B':'B → A';
   host.append(E('section',{class:'lp-rf-directions'},
     E('h3',{text:L('Two-direction RF budget','بودجه RF در دو جهت')}),
     direction('lpForwardBudget','A → B',b.eirpDbm,b.rxDbm,b.marginDb,'A','B'),
     direction('lpReverseBudget','B → A',b.reverse.eirpDbm,b.reverse.rxDbm,b.reverse.marginDb,'B','A'),
     E('p',{id:'lpBidirectionalMargin',class:b.minimumMarginDb!==null&&b.minimumMarginDb<0?'lp-error':'lp-muted',
       text:b.minimumMarginDb===null?L('Reverse margin unknown: enter Site B TX power and Site A RX sensitivity.','حاشیه برگشت نامشخص: توان TX سایت B و حساسیت RX سایت A را وارد کنید.'):
       L('Limiting direction: ','جهت محدودکننده: ')+limiting+' · '+L('Minimum margin: ','کمترین حاشیه: ')+number(b.minimumMarginDb)+' dB'}),
     text(L('Same frequency and reciprocal antenna/cable/path losses are assumed. Use mode-specific TX power and RX sensitivity at each site. Positive margins do not verify throughput or availability.','فرکانس و تلفات مسیر در دو جهت یکسان فرض شده‌اند؛ گین هر آنتن و تلفات هر کابل در ارسال و دریافت ثابت‌اند. توان TX و حساسیت RX متناسب با مدولاسیون هر سایت را وارد کنید. حاشیه مثبت، توان عملیاتی یا دسترس‌پذیری را تأیید نمی‌کند.'),'lp-muted')));
   // Each candidate fixes one site's current tower/building/offset and solves the opposite side.
   // Do not invent a tower height without complete SRTM samples.
   host.append(E('section',{class:'lp-height-solver'},
     E('h4',{text:L('Minimum opposite tower — hold one side fixed','حداقل ارتفاع دکل مقابل — با ثابت بودن یک طرف')}),
     E('div',{class:'lp-metrics'},
       metric(L('Required B tower (A fixed)','حداقل دکل B (A ثابت)'),
         minB?.status==='ok'?number(minB.requiredTowerM,1)+' m':'—',
         L('Current A tower: ','ارتفاع فعلی دکل A: ')+number(v.siteA.tower,1)+' m'),
       metric(L('Required A tower (B fixed)','حداقل دکل A (B ثابت)'),
         minA?.status==='ok'?number(minA.requiredTowerM,1)+' m':'—',
         L('Current B tower: ','ارتفاع فعلی دکل B: ')+number(v.siteB.tower,1)+' m')
     ),
     E('div',{class:'lp-row'},
       button(L('Set B to minimum (A fixed)','ثبت ارتفاع حداقل B (A ثابت)'),()=>{
         if(minB?.status!=='ok')return;
         const value=Math.ceil(minB.requiredTowerM*10)/10;
         input.siteB.tower=value;
         const field=page.querySelector('[data-path="siteB.tower"]');if(field)field.value=String(value);
         sync();
       },'lp-apply-height'),
       button(L('Set A to minimum (B fixed)','ثبت ارتفاع حداقل A (B ثابت)'),()=>{
         if(minA?.status!=='ok')return;
         const value=Math.ceil(minA.requiredTowerM*10)/10;
         input.siteA.tower=value;
         const field=page.querySelector('[data-path="siteA.tower"]');if(field)field.value=String(value);
         sync();
       },'lp-apply-height')),
     text(L('A = ground + building + tower + antenna mount. Opposite-site tower is computed after subtracting its building and antenna mount. Site coverage depends on SRTM samples and configured Fresnel percentage.','ارتفاع آنتن = ارتفاع زمین + ساختمان + دکل + پایه آنتن. ارتفاع دکل سمت مقابل پس از کسر ارتفاع ساختمان و پایه آنتن محاسبه می‌شود. نتیجه تقریبی و وابسته به نمونه‌های SRTM و درصد فرنل است.'),'lp-muted')
   ));
   host.append(E('section',{class:'lp-capacity-reference'},
     E('h4',{text:L('Radio modulation and capacity reference','مازولیشن و ظرفیت مرجع تجهیزات')}),
     E('div',{class:'lp-metrics'},
       metric(L('Protocol','پروتکل'),capacity.protocol||'—',capacity.status),
       metric(L('Modulation / PHY reference','مازولیشن / PHY مرجع'),capacity.modulation||'—',L('Not a measured MCS','MCS اندازه‌گیری‌شده نیست')),
       metric(L('Maximum theoretical PHY','حداکثر PHY نظری'),capacity.phyCeilingMbps!==null?number(capacity.phyCeilingMbps,1)+' Mbps':'—',L('Not payload throughput','توان عملیاتی واقعی نیست')),
       metric(L('Actual throughput','توان عملیاتی واقعی'),'—',L('Needs vendor SNR/MCS + interference','نیازمند جدول MCS و تداخل')),
       metric(L('Ideal uncoded symbol rate','نرخ نماد بدون کدینگ'),capacity.idealRawUpperMbps!=null?number(capacity.idealRawUpperMbps,1)+' Mb/s':'—',L('Microwave upper bound only','فقط سقف نظری مایکروویو')),
       metric(L('Both-model brochure ceiling','حداکثر کاتالوگی دو مدل'),capacity.advertisedCeilingMbps!=null?number(capacity.advertisedCeilingMbps,0)+' Mbps':'—',L('Not predicted performance','عملکرد پیش‌بینی‌شده نیست'))
     ),
     text(capacity.note,'lp-muted')
   ));
   host.append(chart(assessment));
   host.append(text(assessment?.status==='unavailable'?assessment.message:
    assessment?L('Estimated geometric clearance at sampled terrain points only. Buildings, trees and fine obstacles are excluded.','فقط برآورد هندسی در نقاط نمونه‌برداری‌شده است؛ ساختمان‌ها، درختان و موانع ریز لحاظ نشده‌اند.'):
    L('No verified terrain profile. FSPL and link margin above are mathematical estimates, not a clearance or availability guarantee.','بدون پروفایل زمین معتبر؛ FSPL و حاشیه لینک صرفاً محاسبه ریاضی هستند و تأیید دید یا دسترس‌پذیری نیستند.'),'lp-muted'));
   host.append(text(L('Actual throughput, adaptive MCS and rain Availability remain unknown without measured noise, licensed device specifications and climate data.','توان عملیاتی واقعی، MCS تطبیقی و Availability باران بدون داده معتبر تداخل، مشخصات لایسنس تجهیزات و اطلاعات اقلیم همچنان نامشخص‌اند.'),'lp-muted'));
 }
 // A response belongs to one explicit request and rendered planner, not merely
 // to coordinates (which may change away and back while it is in flight).
 function invalidateTerrainRequest(){
   terrainSequence++;busy=false;profileError='';
 }
 function terrainStatus(){
   const button=doc().getElementById('lpTerrainButton');if(button)button.disabled=busy;
   const tag=doc().getElementById('lpTerrainStatus');if(!tag)return;
   const plan=validPlan().value;
   tag.textContent=busy?L('Loading 81 SRTM90 points…','در حال دریافت ۸۱ نقطه ارتفاعی SRTM90…'):
     profileError?L('Terrain unavailable: ','پروفایل در دسترس نیست: ')+profileError:
     profile&&!plan?L('Planner inputs are invalid; terrain results are unavailable.','ورودی‌های طراحی نامعتبرند؛ نتایج ارتفاع زمین در دسترس نیستند.'):
     profile&&profileKey!==coordKey(plan)?L('Coordinates changed; reload terrain.','مختصات تغییر کرد؛ پروفایل را دوباره دریافت کنید.'):
     profile?profile.missing?L('Some elevation samples are missing: clearance is unknown.','برخی نقاط ارتفاعی موجود نیستند؛ نتیجه نامشخص است.'):profile.loadedFrom==='report-file'?L('Offline terrain applied; source and age are not verified.','ارتفاع آفلاین اعمال شد؛ منبع و تازگی آن تأیید نشده است.'):L('SRTM90 profile loaded.','پروفایل SRTM90 دریافت شد.'):
     L('Terrain not loaded','پروفایل زمین دریافت نشده');
 }
 function sync(){
   const v=validPlan();
   const footer=doc().getElementById('lpValidation');
   if(footer)footer.textContent=v.error||'';
   results();sendMap();renderRfReference();terrainStatus();renderTerrainImport();
 }
 function renderTerrainImport(){
   const host=doc().getElementById('lpTerrainImportPreview');if(!host)return;
   host.replaceChildren();
   host.dataset.state=importPending?'reading':importError?'error':terrainPreview?'preview':'idle';
   if(importPending){host.append(text(L('Reading local report…','در حال خواندن گزارش محلی…')));return;}
   if(importError){host.append(text(importError,'lp-error'));return;}
   if(!terrainPreview)return;
   const p=terrainPreview.profile,plan=validPlan().value,matching=plan&&coordKey(plan)===terrainPreview.key;
   host.append(text(L('Source declared in file: ','منبع اعلام‌شده در فایل: ')+p.source),
     text(p.dataset+' · '+p.retrievedAt,'lp-muted'),
     text('A: '+terrainPreview.a.latitude+', '+terrainPreview.a.longitude+' → B: '+terrainPreview.b.latitude+', '+terrainPreview.b.longitude,'lp-muted'),
     text(L('Samples / missing: ','تعداد نمونه / ناموجود: ')+p.sampleCount+' / '+p.missing),
     text(L('This file is not authenticated or refreshed. Samples use the report’s A→B order, equal spacing and metres above sea level. Buildings/trees may be missing. Saved plans contain inputs only; keep this report for offline reuse.','اصالت و تازگی فایل تأیید نشده است. نمونه‌ها با ترتیب A→B گزارش، فاصله‌های برابر و واحد متر از سطح دریا تفسیر می‌شوند. ساختمان و درخت ممکن است ثبت نشده باشند. سناریوی ذخیره‌شده فقط ورودی‌ها را نگه می‌دارد؛ این گزارش را برای استفادهٔ آفلاین حفظ کنید.'),'lp-muted'),
     text(matching?L('Endpoints match the current plan.','مختصات با طرح فعلی یکسان است.'):L('Endpoints differ. Nothing will be applied; use a report for the current A→B path.','مختصات متفاوت است. چیزی اعمال نمی‌شود؛ گزارش مسیر A→B فعلی را انتخاب کنید.'),matching?'lp-muted':'lp-error'),
     E('button',{id:'lpApplyTerrainReport',type:'button',class:'btn',disabled:matching?null:true,text:L('Apply these elevation samples','اعمال این نمونه‌های ارتفاع'),onClick:()=>{
       const latest=validPlan().value;
       if(!terrainPreview||!latest||coordKey(latest)!==terrainPreview.key)return;
       invalidateScenarioLoad();invalidateTerrainRequest();
       profile={...terrainPreview.profile,elevations:[...terrainPreview.profile.elevations],importedAt:new Date().toISOString()};
       profileKey=terrainPreview.key;terrainPreview=null;sync();
     }}),button(L('Cancel import','لغو ورود'),()=>{importSequence++;terrainPreview=null;importError='';renderTerrainImport();}));
 }
 async function importTerrainReport(event){
   const file=event.target.files?.[0];event.target.value='';if(!file)return;
   const sequence=++importSequence,host=doc().getElementById('lpTerrainImportPreview');
   const owns=()=>sequence===importSequence&&current()&&doc().getElementById('lpTerrainImportPreview')===host;
   terrainPreview=null;importError='';importPending=true;renderTerrainImport();
   try{
     if(file.size>MAX_TERRAIN_REPORT_BYTES)throw Object.assign(new Error('size'),{code:'size'});
     const text=await file.text();if(!owns())return;
     terrainPreview=readTerrainReport(text);
   }catch(error){
     if(!owns())return;
     const messages={
       size:L('Report exceeds 128 KiB.','حجم گزارش بیش از ۱۲۸ کیلوبایت است.'),
       json:L('Report is not valid JSON.','گزارش JSON معتبر نیست.'),
       format:L('Select an EMS-IPAM calculation report, version 2.','گزارش محاسبات EMS-IPAM با قالب نسخهٔ ۲ انتخاب کنید.'),
       coordinates:L('Report path or inputs are invalid.','مسیر یا ورودی‌های گزارش نامعتبرند.'),
       samples:L('Report needs 3–100 numeric elevation samples; null means missing.','گزارش باید ۳ تا ۱۰۰ نمونهٔ عددی ارتفاع داشته باشد؛ null یعنی ناموجود.'),
       source:L('Report source and dataset are required.','منبع و مجموعه‌دادهٔ گزارش الزامی‌اند.'),
       date:L('Report needs its original UTC retrieval time.','زمان اصلی دریافت داده به UTC در گزارش لازم است.')};
     importError=messages[error.code]||L('Could not read the file.','خواندن فایل ممکن نشد.');
   }finally{if(owns()){importPending=false;renderTerrainImport();}}
 }
 async function terrain(){
   invalidateScenarioLoad();
   const v=validPlan();if(!v.value)return toast(v.error);
   const button=doc().getElementById('lpTerrainButton');
   if(busy)return;
   const sequence=++terrainSequence,plan=v.value,key=coordKey(plan);
   const status=doc().getElementById('lpTerrainStatus');
   const ownsRequest=()=>sequence===terrainSequence&&current()&&
     doc().getElementById('lpTerrainStatus')===status&&coordKey(input)===key;
   busy=true;button.disabled=true;profileError='';terrainStatus();
   try{
     const qs=new URLSearchParams({latA:String(plan.a.latitude),lonA:String(plan.a.longitude),latB:String(plan.b.latitude),lonB:String(plan.b.longitude)});
     const response=await request('/api/link-planner/terrain?'+qs.toString());
     if(!ownsRequest())return;
     if(!response?.ok||!Array.isArray(response.elevations))throw new Error('Invalid terrain response');
     profile=response;profileKey=coordKey(plan);
     results();sendMap();
   }catch(error){
     if(!ownsRequest())return;
     profile=null;profileKey='';
     profileError=error.message;
     results();sendMap();
   }finally{if(sequence===terrainSequence){busy=false;if(ownsRequest())terrainStatus();}}
 }
 async function refreshScenarios(){
   const sequence=++listSequence,select=doc().getElementById('lpScenarioSelect');
   const ownsRequest=()=>sequence===listSequence&&current()&&doc().getElementById('lpScenarioSelect')===select;
   try{
     const data=await request('/api/link-planner/scenarios');
     if(!ownsRequest())return;
     if(!Array.isArray(data?.items))throw new Error('Invalid scenario list response');
     scenarios=data.items;updateScenarioSelect();
   }catch(e){if(ownsRequest())toast(e.message);}
 }
 function updateScenarioSelect(){
   const input=doc().getElementById('lpScenarioSelect');if(!input)return;
   const selected=input.value;
   input.replaceChildren(E('option',{value:'',text:L('Saved scenarios','سناریوهای ثبت‌شده')}));
   for(const s of scenarios)input.append(E('option',{value:s.id,text:s.name}));
   input.value=scenarios.some(s=>s.id===selected)?selected:'';
 }
 // A submitted snapshot remains in flight across edits and page re-entry.
 // New intent may revoke selection ownership, but must never permit a second POST.
 function planIntent(){
   planRevision++;
   if(!savePending){saveState='idle';saveError='';saveStatus();}
 }
 function saveStatus(){
   const button=doc().getElementById('lpSaveScenario');if(button)button.disabled=savePending;
   const el=doc().getElementById('lpScenarioSaveStatus');if(!el)return;
   el.dataset.state=savePending?'saving':saveState;
   el.textContent=savePending?L('Saving submitted plan: ','در حال ذخیرهٔ نسخهٔ ارسال‌شده: ')+saveName:
     saveState==='saved'?L('Scenario saved: ','سناریو ذخیره شد: ')+saveName:
     saveState==='snapshot'?L('Submitted version saved: ','نسخهٔ ارسال‌شده ذخیره شد: ')+saveName+L('. Your current plan was not changed; later edits are not included.','؛ طرح فعلی تغییر نکرد و ویرایش‌های بعدی در این ذخیره نیستند.'):
     saveState==='error'?L('Save not confirmed. Check saved scenarios before trying again: ','ذخیره تأیید نشد. پیش از تلاش دوباره، سناریوهای ذخیره‌شده را بررسی کنید: ')+saveError:'';
 }
 async function save(){
   if(savePending)return;
   invalidateScenarioLoad();
   const result=validPlan();if(!result.value)return toast(result.error);
   const name=doc().getElementById('lpScenarioName')?.value.trim()||'';
   if(!name)return toast(L('Enter a scenario name.','برای سناریو نام وارد کنید.'));
   const revision=planRevision,select=doc().getElementById('lpScenarioSelect'),selected=select?.value;
   const ownsSelection=()=>revision===planRevision&&current()&&
     doc().getElementById('lpScenarioSelect')===select&&select.value===selected;
   savePending=true;saveName=name;saveError='';saveStatus();
   try{
     const saved=await request('/api/link-planner/scenarios',{method:'POST',body:{name,config:result.value}});
     if(!saved?.ok||typeof saved.item?.id!=='string'||!saved.item.id||typeof saved.item.name!=='string')throw new Error('Invalid save response');
     normalizeInput(saved.item.config);
     // The POST returns the committed record. Do not let an older list GET hide it.
     listSequence++;
     scenarios=[saved.item,...scenarios.filter(item=>item.id!==saved.item.id)].slice(0,100);
     const owns=ownsSelection();
     if(current())updateScenarioSelect();
     if(owns){scenarioName=saved.item.name;select.value=saved.item.id;}
     saveState=owns?'saved':'snapshot';
   }catch(e){saveState='error';saveError=e.message;}
   finally{savePending=false;if(current())saveStatus();}
 }
 function scenarioLoadStatus(){
   const el=doc().getElementById('lpScenarioLoadStatus');if(!el)return;
   el.dataset.state=scenarioPending?'loading':scenarioError?'error':'idle';
   el.textContent=scenarioPending?L('Loading scenario; the current plan is kept until it succeeds…','در حال بازکردن سناریو؛ طرح فعلی تا موفقیت بارگذاری حفظ می‌شود…'):
     scenarioError?L('Scenario could not be loaded: ','سناریو باز نشد: ')+scenarioError:'';
 }
 function invalidateScenarioLoad(){
   scenarioSequence++;scenarioPending=false;scenarioError='';scenarioLoadStatus();
 }
 async function load(){
   const select=doc().getElementById('lpScenarioSelect'),id=select?.value;if(!id)return;
   planIntent();
   const sequence=++scenarioSequence;
   const ownsRequest=()=>sequence===scenarioSequence&&current()&&
     doc().getElementById('lpScenarioSelect')===select&&select.value===id;
   scenarioPending=true;scenarioError='';scenarioLoadStatus();
   invalidateTerrainRequest();sync();
   try{
     const data=await request('/api/link-planner/scenarios/'+encodeURIComponent(id));
     if(!ownsRequest())return;
     if(data?.item?.id!==id||typeof data.item.name!=='string')throw new Error('Invalid scenario response');
     const next=normalizeInput(data.item.config);
     input=next;referenceChoice=appliedRfReference(input)?.mode||'';scenarioName=data.item.name;profile=null;profileKey='';render();sync();
     doc().getElementById('lpScenarioSelect').value=id;
     toast(L('Scenario loaded. Re-fetch SRTM data to verify terrain.','سناریو بارگذاری شد؛ پروفایل SRTM را دوباره دریافت کنید.'));
   }catch(e){if(ownsRequest()){scenarioError=e.message;toast(e.message);}}
   finally{if(ownsRequest()){scenarioPending=false;scenarioLoadStatus();}}
 }
 async function remove(){
   planIntent();invalidateScenarioLoad();
   const id=doc().getElementById('lpScenarioSelect')?.value;if(!id)return;
   try{await request('/api/link-planner/scenarios/'+encodeURIComponent(id),{method:'DELETE'});await refreshScenarios();toast(L('Scenario deleted.','سناریو حذف شد.'));}catch(e){toast(e.message);}
 }
 function exportReport(printable=false){
   const v=validPlan();if(!v.value)return toast(v.error);
   const budget=radioBudget(v.value);
   const complete=profile&&profileKey===coordKey(v.value);
   const clearance=complete?assessTerrain(v.value,profile.elevations):null;
   const capacity=estimateRadioCapacity(v.value,budget);
   const oppositeTower=complete?{bWithAFixed:requiredOppositeTower(v.value,profile.elevations,'a'),aWithBFixed:requiredOppositeTower(v.value,profile.elevations,'b')}:null;
   const report={format:'EMS-IPAM-Link-Planner-Report/2',generatedAt:new Date().toISOString(),
     name:doc().getElementById('lpScenarioName')?.value.trim()||scenarioName||'Untitled',config:v.value,budget,capacityReference:capacity,rfReference:appliedRfReference(v.value),oppositeTower,terrain:complete?{source:profile.source,dataset:profile.dataset,retrievedAt:profile.retrievedAt,...(profile.loadedFrom?{loadedFrom:profile.loadedFrom,importedAt:profile.importedAt}:{}),samples:profile.elevations,clearance}:null,
     limitations:['Approximate terrain; buildings/trees absent','No verified throughput, rain availability or regulatory EIRP check','No real radio or network measurements']};
   const blob=printable?new Blob([buildPrintableReport(report,state.language)],{type:'text/html;charset=utf-8'}):new Blob([JSON.stringify(report,null,2)],{type:'application/json'});
   const address=URL.createObjectURL(blob),link=E('a',{href:address,download:printable?'ems-link-plan.html':'ems-link-plan.json'});
   doc().body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(address),1000);
 }
 function fieldset(title,fields){
   return E('fieldset',{class:'lp-fieldset'},E('legend',{text:title}),E('div',{class:'lp-field-grid'},fields));
 }
 function render(){
   if(!current())return;
   planIntent();
   invalidateScenarioLoad();
   invalidateTerrainRequest();
   importSequence++;terrainPreview=null;importError='';importPending=false;
   page.replaceChildren();
   const shell=E('div',{class:'lp-shell'});
   // Any edit (including selecting away and back) supersedes a pending load.
   // Capture before field handlers replace controls; listeners die with this render.
   shell.addEventListener('input',invalidateScenarioLoad,true);
   shell.addEventListener('change',invalidateScenarioLoad,true);
   shell.addEventListener('input',planIntent,true);
   shell.addEventListener('change',planIntent,true);
   shell.append(E('header',{class:'lp-header'},
     E('div',{},E('span',{class:'lp-eyebrow',text:'EMS_IPAM / NETWORK PLANNING'}),
       E('h1',{text:L('Link Planner','طراحی لینک رادیویی')}),
       text(L('Two-site path analysis · no connection to your radio devices','بررسی مسیر بین دو سایت · بدون اتصال به تجهیزات رادیویی'),'lp-muted')),
     E('span',{class:'lp-version',text:'MVP 0.2.5'})));
   const main=E('div',{class:'lp-main'});
   const left=E('section',{class:'lp-map-card'},
     row(E('h2',{text:L('Path location','موقعیت مسیر')}),
       button(L('Fit A + B','نمایش هر دو نقطه'),()=>sendMap(true),'lp-fit'),
       button(L('Pick A','انتخاب A'),()=>activeButton('a'),'lp-pick'+(active==='a'?' selected':'')),
       button(L('Pick B','انتخاب B'),()=>activeButton('b'),'lp-pick'+(active==='b'?' selected':''))),
     E('iframe',{id:'lpMap',src:'/api/link-planner/map',title:L('OpenStreetMap two-site map','نقشه انتخاب دو سایت'),loading:'eager'}),
     text(L('Choose A or B and click the map, or type coordinates. OpenStreetMap tiles require internet.','نقطه A یا B را انتخاب و روی نقشه کلیک کنید، یا مختصات را دستی وارد کنید. نقشه آنلاین به اینترنت نیاز دارد.'),'lp-muted'),
     E('div',{class:'lp-terrain-controls'},
       button(L('Load SRTM90 terrain','دریافت ارتفاع زمین SRTM90'),terrain,'primary'),
       E('span',{id:'lpTerrainStatus',text:profile?.missing?L('Some elevation samples are missing','برخی نقاط ارتفاعی ناموجودند'):profile?L('Terrain profile loaded','پروفایل دریافت شد'):L('Terrain not loaded','پروفایل زمین دریافت نشده')})),
     E('small',{class:'lp-source',text:DEM_NOTE}),
     E('details',{id:'lpTerrainImport'},E('summary',{text:L('Use elevation from an offline report','استفاده از ارتفاع گزارش آفلاین')}),
       text(L('Choose a previously downloaded calculation JSON with terrain. Preview first; applying does not change your coordinates or radio inputs.','گزارش JSON محاسبات قبلی با دادهٔ ارتفاع را انتخاب کنید. ابتدا پیش‌نمایش؛ اعمال آن مختصات یا ورودی‌های رادیویی را تغییر نمی‌دهد.'),'lp-muted'),
       E('label',{class:'lp-field'},E('span',{text:L('Calculation report JSON (up to 128 KiB)','گزارش JSON محاسبات (حداکثر ۱۲۸ کیلوبایت)')}),
         E('input',{id:'lpTerrainReportFile',type:'file',accept:'.json,application/json',onChange:importTerrainReport})),
       E('div',{id:'lpTerrainImportPreview',role:'status','aria-live':'polite'})));
   left.querySelectorAll('.lp-pick')[0]?.setAttribute('data-site','a');
   left.querySelectorAll('.lp-pick')[1]?.setAttribute('data-site','b');
   left.querySelector('.lp-terrain-controls button')?.setAttribute('id','lpTerrainButton');
   left.querySelector('iframe')?.addEventListener('load',()=>sendMap(true));
   const side=E('aside',{class:'lp-side'});
   const locationFields=E('div',{class:'lp-site-inputs'});
   for(const [prefix,letter] of [['a','A'],['b','B']]){
     locationFields.append(E('div',{class:'lp-site'},E('h4',{text:L('Site ','سایت ')+letter}),
       row(siteRow('Latitude',prefix+'.latitude',-90,90,'0.000001'),siteRow('Longitude',prefix+'.longitude',-180,180,'0.000001')),
       button(L('Go to site ','برو به سایت ')+letter,()=>focusSite(prefix),'lp-focus-site')));
   }
   side.append(card(L('Endpoints','نقاط ابتدا و انتها'),locationFields),
     card(L('Heights above terrain (m)','ارتفاع‌ها از سطح زمین (متر)'),
       fieldset(L('Site A','سایت A'),[
         siteRow(L('Building','ساختمان'),'siteA.building',0,1000),
         siteRow(L('Tower','دکل'),'siteA.tower',0,1000),
         siteRow(L('Antenna offset','ارتفاع پایه آنتن'),'siteA.mount',0,100)]),
       fieldset(L('Site B','سایت B'),[
         siteRow(L('Building','ساختمان'),'siteB.building',0,1000),
         siteRow(L('Tower','دکل'),'siteB.tower',0,1000),
         siteRow(L('Antenna offset','ارتفاع پایه آنتن'),'siteB.mount',0,100)])),
     card(L('Radio equipment & waveform','تجهیزات و پروتکل ارتباطی'),
       deviceChoices('a'),deviceChoices('b'),
       E('div',{class:'lp-field-grid'},[
         E('label',{class:'lp-field'},E('span',{text:L('Common protocol / PHY','پروتکل مشترک / استاندارد')}),
           E('select',{id:'lpProtocol',onChange:event=>{input.protocol=event.target.value;clearReference();rebuildRadioControls();sync();}})),
         E('label',{class:'lp-field'},E('span',{text:L('Microwave QAM (manual)','مازولیشن مایکروویو (دستی)')}),
           E('select',{id:'lpModulation',onChange:event=>{input.modulation=event.target.value;sync();}}))]),
       text(L('A/n/ac are Wi-Fi PHY standards, not frequency bands. Proprietary modes require compatible equipment at both ends.','a/n/ac استانداردهای وای‌فای هستند، نه باند فرکانسی. پروتکل اختصاصی نیازمند سازگاری دو طرف است.'),'lp-muted')),
     card(L('Manufacturer RF reference','مرجع RF سازنده'),E('div',{id:'lpRfReference'})),
     card(L('Radio assumptions','فرضیات رادیویی'),
       E('div',{class:'lp-field-grid'},[
         siteRow(L('Channel width (MHz)','پهنای کانال (MHz)'),'channelWidthMHz',3.5,112,'.5'),
         siteRow(L('Spatial streams','تعداد استریم فضایی'),'spatialStreams',1,8,'1'),
         siteRow('Frequency (GHz)','frequencyGHz',.1,100,'.1'),
         siteRow(L('Site A TX power (dBm)','توان TX سایت A (dBm)'),'txDbm',-50,60,'.1'),
         siteRow(L('Site B TX power (dBm) — optional','توان TX سایت B (dBm) — اختیاری'),'txBDbm',-50,60,'.1'),
         siteRow('A gain (dBi)','gainA',-10,65,'.1'),
         siteRow('B gain (dBi)','gainB',-10,65,'.1'),
         siteRow('A loss (dB)','lossA',0,40,'.1'),
         siteRow('B loss (dB)','lossB',0,40,'.1'),
         siteRow(L('Other loss (dB)','تلفات دیگر (dB)'),'otherLoss',0,100,'.1'),
         siteRow(L('Site B RX sensitivity (dBm)','حساسیت RX سایت B (dBm)'),'sensitivityDbm',-150,-20,'.1'),
         siteRow(L('Site A RX sensitivity (dBm) — optional','حساسیت RX سایت A (dBm) — اختیاری'),'sensitivityADbm',-150,-20,'.1'),
         siteRow(L('Earth k-factor','ضریب زمین k'),'kFactor',.5,3,'.01'),
         siteRow(L('Fresnel clear fraction','درصد آزادبودن فرنل'),'fresnelClearance',0,1,'.05')]),
       text(L('Actual equipment throughput requires firmware/licence-specific MCS sensitivity, interference and channel conditions.','توان عملیاتی واقعی به حساسیت MCS، نسخه نرم‌افزار، لایسنس، تداخل و شرایط کانال وابسته است.'),'lp-muted')));
   const details=E('section',{class:'lp-summary'},E('div',{id:'lpValidation',class:'lp-error'}),E('div',{id:'lpResults'}));
   const storage=card(L('Saved plans and reports','سناریوهای ذخیره‌شده و گزارش'),
     row(E('input',{id:'lpScenarioName',type:'text',maxlength:80,placeholder:L('Scenario name','نام سناریو'),value:scenarioName,onInput:event=>{scenarioName=event.target.value;}}),
       E('button',{id:'lpSaveScenario',type:'button',class:'btn primary',text:L('Save','ذخیره'),onClick:save})),
     row(E('select',{id:'lpScenarioSelect'}),button(L('Load','بازکردن'),load),button(L('Delete','حذف'),remove)),
     E('p',{id:'lpScenarioSaveStatus',class:'lp-muted',role:'status','aria-live':'polite','data-state':'idle'}),
     E('p',{id:'lpScenarioLoadStatus',class:'lp-muted',role:'status','aria-live':'polite','data-state':'idle'}),
     row(button(L('Download calculation report (JSON)','دریافت گزارش محاسبات (JSON)'),()=>exportReport()),
       button(L('Printable report / Save as PDF','گزارش چاپی / ذخیره PDF'),()=>exportReport(true))));
   main.append(left,side);
   shell.append(main,details,storage);
   page.append(shell);
   rebuildRadioControls();
   updateScenarioSelect();results();sync();saveStatus();
   const frame=doc().getElementById('lpMap');
   window.linkPlannerMessageHandler=event=>{
     if(!current()||event.origin!==location.origin||event.source!==frame.contentWindow)return;
     const d=event.data||{};
     if(d.type==='ems:planner:ready')sendMap(true);
     if(d.type==='ems:planner:select')activeButton(d.which);
     if(d.type==='ems:planner:pick'){
       if(!['a','b'].includes(d.which)||!Number.isFinite(d.latitude)||!Number.isFinite(d.longitude)||Math.abs(d.latitude)>90||Math.abs(d.longitude)>180)return;
       planIntent();invalidateScenarioLoad();
       if(input[d.which].latitude!==d.latitude||input[d.which].longitude!==d.longitude)invalidateTerrainRequest();
       input[d.which]={latitude:d.latitude,longitude:d.longitude};
       const fields=page.querySelectorAll('input[data-path]');
       for(const f of fields)if(f.dataset.path===d.which+'.latitude')f.value=d.latitude;
       else if(f.dataset.path===d.which+'.longitude')f.value=d.longitude;
       sync();
     }
   };
   sendMap();
 }
 window.addEventListener('message',event=>window.linkPlannerMessageHandler?.(event));
 async function openPage(){
   state.view='module';state.currentModuleId=ID;
   render();await refreshScenarios();
 }
 return {openPage};
}
