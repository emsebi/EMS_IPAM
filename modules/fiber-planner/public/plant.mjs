export const pointKinds=['manhole','closure','odc','odf','rack','building','waypoint','pole','duct','slack','endpoint','splitter','other'];
export const pointStatuses=['planned','as-built','unknown'];
const fail=message=>{throw Object.assign(new Error(message),{status:400});};
export const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
function text(value,name,max,required=true){
 if(typeof value!=='string'||value.trim().length>max||(required&&!value.trim())||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))fail('Invalid '+name);
 return value.trim();
}
function common(body,keys){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))fail('Unsupported field; company identity cannot be changed');
 return {code:text(body.code,'code',64),name:text(body.name,'name',120),notes:text(body.notes??'','notes',4000,false)};
}
export function pointInput(body){
 const data=common(body,['code','name','notes','kind','status','location','revision']);
 if(!pointKinds.includes(body.kind)||!pointStatuses.includes(body.status))fail('Invalid point kind or status');
 return {...data,kind:body.kind,status:body.status,location:text(body.location??'','location',500,false)};
}
export function routeInput(body){
 const data=common(body,['code','name','notes','steps','cableIds','allowRepeatedPoints','revision']);
 if(!Array.isArray(body.steps)||body.steps.length<2||body.steps.length>500)fail('A route needs 2 to 500 ordered points');
 const steps=body.steps.map(s=>{
  if(!s||typeof s!=='object'||Object.keys(s).some(k=>!['id','pointId'].includes(k))||!uuid(s.pointId)||(s.id!==undefined&&!uuid(s.id)))fail('Invalid route point');
  return {pointId:s.pointId.toLowerCase(),...(s.id?{id:s.id.toLowerCase()}:{})};
 });
 const ids=steps.filter(s=>s.id).map(s=>s.id);
 if(new Set(ids).size!==ids.length)fail('Duplicate route step identity');
 if(typeof body.allowRepeatedPoints!=='boolean')fail('Confirm whether repeated points are intentional');
 if(new Set(steps.map(s=>s.pointId)).size!==steps.length&&!body.allowRepeatedPoints)fail('Confirm intentional repeated points');
 if(!Array.isArray(body.cableIds)||body.cableIds.length>200||body.cableIds.some(id=>!uuid(id)))fail('Invalid cable selection');
 const cableIds=body.cableIds.map(id=>id.toLowerCase());
 if(new Set(cableIds).size!==cableIds.length)fail('Duplicate cable selection');
 return {...data,steps,cableIds,allowRepeatedPoints:body.allowRepeatedPoints};
}
