// An optimistic snapshot, not an authorization token. The server still scopes
// and locks the point/company and checks every endpoint before any write.
export function connectionVersion(link) {
 const end=e=>['cableId','endSide','core','routeId','routeRevision','stepId','panelId','port'].map(k=>e?.[k]??null);
 const version=[link.id,link.groupId,link.pointId,link.kind,link.panelFace??'unknown',link.faceRevision??0,end(link.a),end(link.b)];
 if(link.kind==='patch-cord'){
  const c=link.patchCord,d=c?.duplex;
  version.push(link.a.panelFace,link.b.panelFace,['code','name','fiberType','lengthM','connectorA','connectorB'].map(k=>c?.[k]??null),d?['id','code','laneA','laneB','connectedLanes'].map(k=>d[k]):null);
 }
 return JSON.stringify(version);
}

// A complete duplex is edited as one physical cord, never as individual lanes.
// Partial cords must be disconnected/reviewed explicitly before re-registering.
export function savedEditLinks(links,link){
 if(!link||!['splice','termination','patch-cord'].includes(link.kind))return [];
 if(!link.patchCord?.duplex)return [link];
 const d=link.patchCord.duplex,peers=links.filter(l=>l.patchCord?.duplex?.id===d.id).sort((a,b)=>a.patchCord.duplex.laneA.localeCompare(b.patchCord.duplex.laneA));
 if(peers.length!==2||peers[0].patchCord.duplex.laneA!=='A'||peers[1].patchCord.duplex.laneA!=='B'||peers.some(l=>l.pointId!==link.pointId||l.patchCord.duplex.connectedLanes!==2))return [];
 return peers;
}
export function replacementReference(links,link){
 const pair=savedEditLinks(links,link);
 if(!pair.length)throw new Error('saved-duplex');
 const ref=l=>({id:l.id,expected:connectionVersion(l)});
 return {...ref(pair[0]),...(pair.length===2?{peer:ref(pair[1])}:{})};
}
export function replacementIds(r){return r?[r.id,...(r.peer?[r.peer.id]:[])]:[];}

export function reviewSavedReplacements(links, mappings) {
 const replaced=new Map();
 const valid=(r,keys)=>r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).every(k=>keys.includes(k))&&typeof r.id==='string'&&typeof r.expected==='string'&&r.expected.length<=4096;
 for(const [index,mapping] of mappings.entries()){
  if(mapping.replace===undefined)continue;
  try{
   const r=mapping.replace;
   if(!valid(r,['id','expected','peer','changeKind'])||(r.peer!==undefined&&!valid(r.peer,['id','expected'])))throw new Error('saved-invalid');
   const link=links.find(l=>l.id===r.id);
   if(!link||connectionVersion(link)!==r.expected)throw new Error('saved-changed');
   const kind=mapping.patchCord!==undefined?'patch-cord':mapping.b?.panelId?'termination':'splice';
   if(!['splice','termination','patch-cord'].includes(link.kind))throw new Error('saved-kind');
   // A type conversion is never inferred from a changed destination or TSV.
   // It must be separately requested, and cannot convert physical patch cords.
   const converting=link.kind!==kind,explicit=r.changeKind===true;
   if(converting!==explicit||(r.changeKind!==undefined&&!explicit)||
      (converting&&(!['splice','termination'].includes(link.kind)||!['splice','termination'].includes(kind)||link.stale||
       (kind==='termination'&&!['front','rear'].includes(mapping.b?.panelFace))||
       (link.kind==='termination'&&!['front','rear'].includes(link.panelFace)))))throw new Error('saved-kind');
   if(!mapping.a||!mapping.b||mapping.a.first!==mapping.a.last||mapping.b.first!==mapping.b.last)throw new Error('saved-range');
   const pair=savedEditLinks(links,link);
   if(!pair.length)throw new Error('saved-duplex');
   if(kind==='patch-cord'){
    if(!!link.patchCord?.duplex!==!!mapping.patchCord?.mapping)throw new Error('saved-duplex');
    if(pair.length===2){
     if(pair[0].id!==r.id||!r.peer||pair[1].id!==r.peer.id||connectionVersion(pair[1])!==r.peer.expected)throw new Error('saved-changed');
    }else if(r.peer)throw new Error('saved-invalid');
   }else if(r.peer)throw new Error('saved-invalid');
   for(const l of pair){if(replaced.has(l.id))throw new Error('saved-duplicate');replaced.set(l.id,l);}
  }catch(e){e.row=index+1;throw e;}
 }
 return replaced;
}
