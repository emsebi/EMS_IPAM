import {buildLayout,directColors} from './engine.mjs';
export const MAX_CORES=10000;
export const NETWORK_TYPES=['Cat5e','Cat6','Cat6A','Cat7','Cat8','Copper (other)'];
export const isNetworkCable=type=>NETWORK_TYPES.includes(type);
const fail=message=>{throw Object.assign(new Error(message),{status:400});};
function text(value,name,max,required=true){
 if(typeof value!=='string'||value.trim().length>max||(required&&!value.trim())||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))fail('Invalid '+name);
 return value.trim();
}
export function metadata(body){
 if(!body||typeof body!=='object'||Array.isArray(body))fail('Invalid cable');
 const code=text(body.code,'code',64),name=text(body.name,'name',120),notes=text(body.notes??'','notes',4000,false);
 if(!['SM','MM',...NETWORK_TYPES].includes(body.fiberType))fail('Invalid fiber type');
 if(typeof body.routeColor!=='string'||!/^#[0-9a-f]{6}$/i.test(body.routeColor))fail('Invalid route color');
 return {code,name,notes,fiberType:body.fiberType,routeColor:body.routeColor.toLowerCase()};
}
function markers(value,groups){
 if(!Array.isArray(value)||value.length!==groups)fail('Confirm each repeated color group marking');
 return value.map(v=>({default:text(v?.default,'group marking',80),black:text(v?.black,'black fiber marking',80)}));
}
export function cableProfile(body){
 if(isNetworkCable(body?.fiberType)){
  if(['tubes','tubeMarkers','coreMarkers','profile','construction','total','coreColors'].some(k=>Object.hasOwn(body,k)))fail('Network cables do not have a fiber core profile');
  return {media:'copper'};
 }
 if(body?.construction==='direct'){
  if (['tubes','tubeMarkers','coreMarkers'].some(k=>Object.hasOwn(body,k)&&(!Array.isArray(body[k])||body[k].length)))fail('Direct cable has no tubes or repeat markers');
  let coreColors;try{coreColors=directColors(body.total,body.coreColors);}catch(e){fail(e.message);}
  return {construction:'direct',total:body.total,tubes:[],tubeMarkers:[],coreMarkers:[],coreColors};
 }
 if(body?.construction!==undefined&&body.construction!=='tubed'||Object.hasOwn(body??{},'coreColors')||Object.hasOwn(body??{},'total'))fail('Invalid cable construction');
 const tubes=body?.tubes;
 if(!Array.isArray(tubes)||!tubes.length||tubes.length>MAX_CORES||tubes.some(n=>!Number.isSafeInteger(n)||n<1||n>MAX_CORES))fail('Invalid tube counts');
 const total=tubes.reduce((a,b)=>a+b,0);
 if(total>MAX_CORES)fail('Cable exceeds 10000 cores');
 const tubeMarkers=markers(body.tubeMarkers??[],Math.floor((tubes.length-1)/12));
 const coreMarkers=markers(body.coreMarkers??[],Math.floor((Math.max(...tubes)-1)/12));
 buildLayout({cableId:'validate',total,tubes,tubeMarkers,coreMarkers});
 return {total,tubes:[...tubes],tubeMarkers,coreMarkers};
}
export function parseTubes(value){
 if(typeof value!=='string'||!/^\s*\d+(?:\s*,\s*\d+)*\s*$/.test(value))fail('Enter explicit comma-separated tube counts');
 const tubes=value.split(',').map(Number);
 if(tubes.length>MAX_CORES||tubes.some(n=>!Number.isSafeInteger(n)||n<1||n>MAX_CORES)||tubes.reduce((a,b)=>a+b,0)>MAX_CORES)fail('Invalid tube counts');
 return tubes;
}
