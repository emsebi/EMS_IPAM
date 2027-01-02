import {buildLayout} from './engine.mjs';
import {endpointKeys} from './panel-sockets.mjs';
import {previewOpticalConnection} from './optical-review.mjs';
import {reviewSavedReplacements,replacementIds,replacementReference} from './connection-replacement.mjs';
import {reviewPatchMapping} from './patch-cord.mjs';

const endpointKey = e => endpointKeys(e)[0];
const marked = (color, marker) => color + (marker ? '(' + marker + ')' : '');
export const draftLanes=d=>d.lanes||[{a:d.a,b:d.b}];
export const draftCount=rows=>rows.reduce((n,d)=>n+draftLanes(d).length,0);

// Labels are a projection of this point's scoped snapshot, never identifiers
// parsed into writes. Route/step/revision and physical IDs come from the snapshot.
export function connectionCatalog(data) {
 const entries = [];
 for (const end of data.ends) {
  for (const tube of buildLayout({cableId:end.cableId,...end.profile})) for (const core of tube.cores) {
   const endpoint = {cableId:end.cableId,endSide:end.endSide,core:core.number};
   const label = `${end.name} [${end.code}] · f${end.profile.total}${tube.number===null?'':`-t${tube.number}:${marked(tube.color,tube.marker)}`}-c${core.local}:${marked(core.color,core.marker)}-${core.number} · ${end.endSide}`;
   entries.push({endpoint,label,short:`${end.code}/${end.endSide}/${core.number}`,spec:{cableId:end.cableId,endSide:end.endSide,routeId:end.routeId,routeRevision:end.routeRevision,stepId:end.stepId,first:core.number,last:core.number}});
  }
 }
 for (const panel of data.panels) for (const face of ['front','rear']) for (let port=1;port<=panel.adapters*(panel.duplex?2:1);port++) {
  const endpoint = {panelId:panel.id,panelFace:face,port};
  entries.push({endpoint,label:`${panel.name} [${panel.code}] · port${port} · ${face}`,short:`${panel.code}/${face}/${port}`,spec:{panelId:panel.id,panelFace:face,panelRevision:panel.revision,first:port,last:port}});
 }
 const aliases = new Map(), byKey = new Map();
 const add = (alias,entry) => {const matches=aliases.get(alias)||[];if(!matches.includes(entry))matches.push(entry);aliases.set(alias,matches);};
 for (const entry of entries) {
  entry.id = 'id:'+endpointKey(entry.endpoint);
  if(byKey.has(endpointKey(entry.endpoint)))throw new Error('duplicate-endpoint');
  byKey.set(endpointKey(entry.endpoint),entry);
  for(const alias of [entry.label,entry.short,entry.id])add(alias,entry);
 }
 for(const entry of entries){entry.value=aliases.get(entry.label).length===1?entry.label:entry.label+' · '+entry.id;add(entry.value,entry);}
 return {entries,byKey,aliases};
}

export function resolveConnectionEnd(catalog, text, source=false) {
 const matches=catalog.aliases.get(String(text).trim())||[];
 if(!matches.length)throw new Error('text-endpoint');
 if(matches.length!==1)throw new Error('ambiguous-endpoint');
 const entry=matches[0];
 if(source&&!entry.endpoint.cableId)throw new Error('source-cable');
 return structuredClone(entry.spec);
}

export function parseConnectionRows(catalog, text) {
 const lines=String(text).split(/\r?\n/), payloads=[];
 for(const [index,line] of lines.entries()){
  if(!line.trim())continue;
  try{
   const cells=line.split('\t');if(cells.length!==2||cells.some(c=>!c.trim()))throw new Error('two-columns');
   if(payloads.length>=288)throw new Error('limit');
   payloads.push({a:resolveConnectionEnd(catalog,cells[0],true),b:resolveConnectionEnd(catalog,cells[1])});
  }catch(e){e.line=index+1;throw e;}
 }
 if(!payloads.length)throw new Error('two-columns');
 return payloads;
}

// A bulk edit is prepared from explicit saved rows. The first TSV column
// holds the immutable link ID; the captured version is NOT rebuilt on refresh.
// This deliberately excludes patch cords (their distinct physical metadata
// requires the cord editor) and unknown/missing endpoints.
export function savedBulkEligible(catalog,link) {
 if(!catalog||!link||link.stale||!['splice','termination'].includes(link.kind))return false;
 return [link.a,link.b].every(e=>{const face=e.panelFace??link.panelFace;return (!e.panelId||['front','rear'].includes(face))&&catalog.byKey.has(endpointKey({...e,panelFace:face}));});
}
export function prepareSavedConnectionRows(catalog,links,ids) {
 const references=new Map(),lines=[];
 if(!Array.isArray(ids)||!ids.length||ids.length>288)throw new Error('saved-selection');
 for(const id of ids){
  const link=links.find(l=>l.id===id);
  if(!savedBulkEligible(catalog,link)||references.has(id))throw new Error('saved-selection');
  const cell=e=>{
   const entry=catalog.byKey.get(endpointKey({...e,panelFace:e.panelFace??link.panelFace}));
   return catalog.aliases.get(entry.short)?.length===1&&!/[\t\r\n]/.test(entry.short)?entry.short:entry.id;
  };
  references.set(id,replacementReference(links,link));
  lines.push([id,cell(link.a),cell(link.b)].join('\t'));
 }
 return {references,text:lines.join('\n')};
}
export function parseSavedConnectionRows(catalog,references,text) {
 const payloads=[],seen=new Set();
 if(!references?.size)throw new Error('saved-selection');
 for(const [index,line] of String(text).split(/\r?\n/).entries()){
  if(!line.trim())continue;
  try{
   const cells=line.split('\t');if(cells.length!==3||cells.some(c=>!c.trim()))throw new Error('three-columns');
   const id=cells[0].trim(),ref=references.get(id);
   if(!ref)throw new Error('saved-selection');
   if(seen.has(id))throw new Error('saved-duplicate');
   seen.add(id);
   payloads.push({replace:structuredClone(ref),a:resolveConnectionEnd(catalog,cells[1],true),b:resolveConnectionEnd(catalog,cells[2])});
  }catch(e){e.line=index+1;throw e;}
 }
 if(seen.size!==references.size)throw new Error('saved-selection');
 return payloads;
}

// The graphic, typed row and TSV paste share this all-or-nothing LOCAL queue.
// The existing batch API remains the authority for atomic persistence and scope.
export function queueConnectionDrafts(data, previous, payloads, replace=null) {
 if(replace&&!previous.includes(replace))throw new Error('draft-missing');
 const kept=previous.filter(d=>d!==replace), replacements=reviewSavedReplacements(data.links,[...kept.map(d=>d.payload),...payloads]);
 const links=data.links.filter(l=>!replacements.has(l.id)), added=[];
 const review=payload=>{
  for(const spec of [payload.a,payload.b])if(spec?.panelId&&data.panels.find(p=>p.id===spec.panelId)?.revision!==spec.panelRevision)throw new Error('panel-changed');
  return payload.patchCord!==undefined?reviewPatchMapping({...data,links},payload):previewOpticalConnection({...data,links},payload);
 };
 const remember=d=>{for(const row of draftLanes(d))links.push({...row,patchCord:d.payload.patchCord?{...d.payload.patchCord,...(d.lanes?{code:d.payload.patchCord.code.trim()+'/'+row.laneA,duplex:{code:d.payload.patchCord.code.trim()}}:{})}:undefined});};
 for(const d of kept){review(d.payload);remember(d);}
 for(const [index,payload] of payloads.entries()){
  try{
   const reviewed=review(payload);
   if(draftCount(kept)+draftCount(added)+reviewed.rows.length>288)throw new Error('limit');
   if(payload.patchCord?.mapping){
    const panel=e=>({panelId:e.panelId,panelFace:e.panelFace,port:e.first});
    const d={a:panel(payload.a),b:panel(payload.b),payload:structuredClone(payload),lanes:reviewed.rows.map(r=>({a:{panelId:r.a.panelId,panelFace:r.a.panelFace,port:r.a.port},b:{panelId:r.b.panelId,panelFace:r.b.panelFace,port:r.b.port},laneA:r.laneA,laneB:r.laneB}))};
    if(payload.replace)d.before=structuredClone(replacementIds(payload.replace).map(id=>replacements.get(id)));
    added.push(d);remember(d);continue;
   }
   for(const row of reviewed.rows){
    const a=row.a.cableId?{cableId:row.a.cableId,endSide:row.a.endSide,core:row.a.core}:{panelId:row.a.panelId,panelFace:row.a.panelFace,port:row.a.port};
    const b=row.b.cableId?{cableId:row.b.cableId,endSide:row.b.endSide,core:row.b.core}:{panelId:row.b.panelId,panelFace:row.b.panelFace,port:row.b.port};
    const d={a,b,payload:{a:{...payload.a,first:a.core??a.port,last:a.core??a.port},b:{...payload.b,first:b.core??b.port,last:b.core??b.port}}};
    if(payload.patchCord!==undefined)d.payload.patchCord=structuredClone(payload.patchCord);
    if(payload.replace){d.payload.replace=structuredClone(payload.replace);d.before=structuredClone(replacements.get(payload.replace.id));}
    added.push(d);remember(d);
   }
  }catch(e){e.row=index+1;throw e;}
 }
 if(replace){const next=[...previous];next.splice(previous.indexOf(replace),1,...added);return next;}
 return [...kept,...added];
}
