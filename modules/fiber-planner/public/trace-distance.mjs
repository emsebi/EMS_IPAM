// Lengths are reported in metres but accumulated in integer millimetres.
// null means unknown, not zero. Neither drawing geometry nor map scale is used.
const invalid=message=>{throw Object.assign(new Error(message),{status:400});};
export function mm(value,{zero=true}={}){
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||(!zero&&value===0)||value>1000000||Math.abs(value*1000-Math.round(value*1000))>0.000001)invalid('Enter recorded metres (up to 3 decimal places)');
 return Math.round(value*1000);
}
export const spanKey=(a,b)=>a+':'+b;
export function distanceInput(body,steps){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['revision','routeRevision','spans'].includes(k))||!Number.isSafeInteger(body.revision)||body.revision<0||!Number.isSafeInteger(body.routeRevision)||body.routeRevision<1||!Array.isArray(body.spans)||body.spans.length!==steps.length-1||steps.length<2||steps.length>500)invalid('Invalid distance document');
 const spans=steps.slice(1).map((b,i)=>{
  const a=steps[i],s=body.spans[i];
  if(!s||typeof s!=='object'||Object.keys(s).some(k=>!['fromStepId','toStepId','lengthM','startSlackM','endSlackM'].includes(k))||s.fromStepId!==a.id||s.toStepId!==b.id)invalid('Choose every ordered adjacent route occurrence');
  for(const field of ['lengthM','startSlackM','endSlackM'])if(s[field]!==null)mm(s[field],{zero:field!=='lengthM'});
  return {fromStepId:a.id,toStepId:b.id,lengthM:s.lengthM,startSlackM:s.startSlackM,endSlackM:s.endSlackM};
 });
 return {...body,spans};
}
// A reverse trace reverses the order AND the end-specific slack; repeated visits
// are resolved via occurrence IDs, never the point name or map coordinates.
export function directionalSpans(steps,doc,routeRevision,reverse=false){
 if(!doc||doc.routeRevision!==routeRevision)return {status:doc?'stale':'missing',spans:[]};
 const index=new Map(doc.spans.map(s=>[spanKey(s.fromStepId,s.toStepId),s]));
 const spans=steps.slice(1).map((b,i)=>{
  const a=steps[i],s=reverse?index.get(spanKey(b.stepId,a.stepId)):index.get(spanKey(a.stepId,b.stepId));
  return s?{fromStepId:a.stepId,toStepId:b.stepId,lengthM:s.lengthM,startSlackM:reverse?s.endSlackM:s.startSlackM,endSlackM:reverse?s.startSlackM:s.endSlackM}:null;
 });
 if(spans.some(s=>!s))return {status:'stale',spans:[]};
 return {status:'recorded',spans};
}
export function locateDistance(direction,{origin='link',distanceM,launchM=null}){
 if(!['link','instrument'].includes(origin))invalid('Choose a distance reference');
 const raw=mm(distanceM);
 const lead=origin==='instrument'?(launchM===null?null:mm(launchM)):0;
 if(lead===null)return {status:'unknown-launch',distanceM,origin};
 const target=raw-lead,base={distanceM,origin,linkDistanceM:target/1000,launchM:origin==='instrument'?launchM:null};
 if(target<0)return {...base,status:'before-link'};
 let known=0;
 const result=(status,details={})=>({...base,status,knownM:known/1000,...details});
 // Distances are valid along only this explicitly walked direction. Other
 // directions are never summed; absent lengths block all later localization.
 const part=(value,details)=>{
  if(value===null||value===undefined)return result('unknown-length',details);
  const length=mm(value);
  if(target<=known+length){
   return result('located',{...details,offsetM:(target-known)/1000,partLengthM:length/1000,atStart:target===known,atEnd:target===known+length});
  }
  known+=length;return null;
 };
 for(const h of direction.hops){
  if(h.kind==='handoff')return result('unknown-length',{kind:'handoff',code:h.code});
  if(h.kind==='patch-cord'){
   const found=part(h.lengthM,{kind:'patch-cord',code:h.code});if(found)return found;
  }else if(h.kind==='cable'){
   const m=h.measurements;
   if(m?.status!=='recorded'||m.spans.length!==h.steps.length-1)return result('unknown-length',{kind:'cable',code:h.code,measurementStatus:m?.status||'missing'});
   for(const [i,s] of m.spans.entries()){
    const from=h.steps[i],to=h.steps[i+1],details={code:h.code,core:h.core,from,to};
    const a=part(s.startSlackM,{...details,kind:'slack',point:from});if(a)return a;
    const b=part(s.lengthM,{...details,kind:'span'});if(b)return b;
    const c=part(s.endSlackM,{...details,kind:'slack',point:to});if(c)return c;
   }
  }
 }
 return result('beyond-trace',{reason:direction.reason});
}

