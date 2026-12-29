// An optimistic snapshot, not an authorization token. The server still scopes
// and locks the point/company and checks every endpoint before any write.
export function connectionVersion(link) {
 const end=e=>['cableId','endSide','core','routeId','routeRevision','stepId','panelId','port'].map(k=>e?.[k]??null);
 return JSON.stringify([link.id,link.groupId,link.pointId,link.kind,link.panelFace??'unknown',link.faceRevision??0,end(link.a),end(link.b)]);
}

export function reviewSavedReplacements(links, mappings) {
 const replaced=new Map();
 for(const [index,mapping] of mappings.entries()){
  if(mapping.replace===undefined)continue;
  try{
   const r=mapping.replace;
   if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>!['id','expected'].includes(k))||typeof r.id!=='string'||typeof r.expected!=='string'||r.expected.length>4096)throw new Error('saved-invalid');
   if(replaced.has(r.id))throw new Error('saved-duplicate');
   const link=links.find(l=>l.id===r.id);
   if(!link||connectionVersion(link)!==r.expected)throw new Error('saved-changed');
   if(!['splice','termination'].includes(link.kind)||link.kind!==(mapping.b?.panelId?'termination':'splice'))throw new Error('saved-kind');
   if(!mapping.a||!mapping.b||mapping.a.first!==mapping.a.last||mapping.b.first!==mapping.b.last)throw new Error('saved-range');
   replaced.set(link.id,link);
  }catch(e){e.row=index+1;throw e;}
 }
 return replaced;
}
