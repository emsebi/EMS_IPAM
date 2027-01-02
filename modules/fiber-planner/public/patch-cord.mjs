import {endpointKeys} from './panel-sockets.mjs';

export const patchConnectors=Object.freeze(['SC/UPC','SC/APC','LC/UPC','LC/APC','FC/UPC','FC/APC','ST/UPC']);
// The shared connection queue uses first/last specs. A patch cord is exactly
// one physical strand with named A/B ends, never a numbered tube or a range.
export function reviewPatchMapping(data,mapping){
 const object=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
 if(!object(mapping,['a','b','patchCord','replace'])||!object(mapping.patchCord,['code','name','fiberType','lengthM','connectorA','connectorB','mapping']))throw new Error('patch-fields');
 const end=e=>{
  if(!object(e,['panelId','panelFace','panelRevision','first','last'])||e.first!==e.last)throw new Error('patch-single');
  return{panelId:e.panelId,panelFace:e.panelFace,panelRevision:e.panelRevision,port:e.first};
 };
 const {mapping:duplex,...details}=mapping.patchCord,a=end(mapping.a),b=end(mapping.b);
 if(duplex!==undefined){
  if(!['crossed','straight'].includes(duplex)||typeof details.code!=='string'||details.code.trim().length>62)throw new Error('duplex-mapping');
  for(const e of [a,b])if(!data.panels.find(p=>p.id===e.panelId)?.duplex||!Number.isSafeInteger(e.port)||e.port%2!==1)throw new Error('duplex-adapter');
  if(data.links.some(l=>[l.patchCord?.code?.trim(),l.patchCord?.duplex?.code?.trim()].includes(details.code.trim())))throw new Error('duplicate');
  const rows=[],links=[...data.links];
  for(let i=0;i<2;i++){
   const laneA=i?'B':'A',laneB=duplex==='crossed'?(i?'A':'B'):laneA;
   const r=previewPatchCord({...data,links},{...details,code:details.code.trim()+'/'+laneA,a:{...a,port:a.port+i},b:{...b,port:b.port+(laneB==='B'?1:0)}});
   rows.push({a:r.a,b:r.b,laneA,laneB});links.push({a:r.a,b:r.b,patchCord:r.payload});
  }
  return{payload:structuredClone(mapping),rows};
 }
 const reviewed=previewPatchCord(data,{...details,a,b});
 return{payload:structuredClone(mapping),rows:[{a:reviewed.a,b:reviewed.b}]};
}
// One recorded strand between two sockets at the same physical point. This
// does not infer a panel's internal adapter continuity or connector rating.
export function previewPatchCord(data,input){
 const reject=code=>{throw new Error(code);};
 const object=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>keys.includes(k));
 if(!object(input,['code','name','fiberType','lengthM','connectorA','connectorB','a','b']))reject('fields');
 const text=(value,max)=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=max;
 if(!text(input.code,64)||!text(input.name,120))reject('details');
 if(!['SM','MM'].includes(input.fiberType)||![input.connectorA,input.connectorB].every(c=>patchConnectors.includes(c)))reject('connector');
 if(input.lengthM!==null&&(!Number.isFinite(input.lengthM)||input.lengthM<=0||input.lengthM>100000||Math.round(input.lengthM*100)/100!==input.lengthM))reject('length');
 const endpoint=e=>{
  if(!object(e,['panelId','panelFace','port','panelRevision']))reject('endpoint');
  const p=data.panels.find(p=>p.id===e.panelId);
  if(!p)reject('endpoint');
  if(e.panelRevision!==p.revision)reject('revision');
  if(!['front','rear'].includes(e.panelFace))reject('face');
  if(!Number.isSafeInteger(e.port)||e.port<1||e.port>p.adapters*(p.duplex?2:1))reject('port');
  return{...e,code:p.code,name:p.name,pointId:p.pointId,adapter:p.duplex?Math.ceil(e.port/2):e.port,position:p.duplex?(e.port%2?'upper':'lower'):'single'};
 };
 const a=endpoint(input.a),b=endpoint(input.b);
 if(a.pointId!==b.pointId)reject('point');
 if(endpointKeys(a)[0]===endpointKeys(b)[0])reject('same-socket');
 const occupied=new Set(data.links.flatMap(l=>[...endpointKeys(l.a,l.a.panelFace??l.panelFace),...endpointKeys(l.b,l.b.panelFace??l.panelFace)]));
 if([a,b].some(e=>endpointKeys(e).some(key=>occupied.has(key))))reject('occupied');
 if(data.links.some(l=>[l.patchCord?.code?.trim(),l.patchCord?.duplex?.code?.trim()].includes(input.code.trim())))reject('duplicate');
 return{payload:structuredClone(input),a,b};
}
