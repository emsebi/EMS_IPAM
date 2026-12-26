import {buildLayout} from './engine.mjs';

import {socketFaces,endpointKeys} from './panel-sockets.mjs';

// Review the saved snapshot for display. The API still checks revisions and
// endpoint occupancy atomically when the reviewed request is submitted.
export function previewOpticalConnection(data, payload) {
  const reject = code => { throw new Error(code); };
  const expand = spec => {
    let asset, maximum, cores;
    if (spec.panelId) {
      asset = data.panels.find(p => p.id === spec.panelId);
      if (!asset || spec.cableId) reject('endpoint');
      socketFaces(spec.panelFace);
      maximum = asset.adapters * (asset.duplex ? 2 : 1);
    } else {
      if(spec.panelFace!==undefined)reject('endpoint');
      asset = data.ends.find(e => e.cableId === spec.cableId && e.endSide === spec.endSide);
      if (!asset || ['routeId','routeRevision','stepId'].some(k => asset[k] !== spec[k])) reject('endpoint');
      maximum = asset.profile.total;
      cores = buildLayout({cableId:asset.cableId,...asset.profile}).flatMap(t => t.cores.map(c => ({
        core:c.number,local:c.local,coreColor:c.color,coreMarker:c.marker,
        tube:t.number,tubeColor:t.color,tubeMarker:t.marker
      })));
    }
    const {first,last} = spec, count = Math.abs(last-first)+1;
    if (![first,last].every(n => Number.isSafeInteger(n) && n >= 1 && n <= maximum) || count > 288) reject('range');
    return Array.from({length:count}, (_,i) => {
      const n = first+i*(last >= first ? 1 : -1);
      return spec.panelId
        ? {panelId:asset.id,panelFace:spec.panelFace===undefined?'unknown':spec.panelFace,code:asset.code,name:asset.name,port:n,adapter:asset.duplex?Math.ceil(n/2):n,position:asset.duplex?(n%2?'upper':'lower'):'single'}
        : {cableId:asset.cableId,endSide:asset.endSide,code:asset.code,name:asset.name,...cores[n-1]};
    });
  };
  if (!payload?.a?.cableId || !payload?.b) reject('endpoint');
  const a = expand(payload.a), b = expand(payload.b);
  if (a.length !== b.length) reject('cardinality');
  if (payload.a.cableId === payload.b.cableId) reject('same-cable');
  const occupied = new Set(data.links.flatMap(l => [...endpointKeys(l.a,l.a.panelFace??l.panelFace),...endpointKeys(l.b,l.b.panelFace??l.panelFace)]));
  if ([...a,...b].some(e => endpointKeys(e).some(key=>occupied.has(key)))) reject('occupied');
  return {payload:structuredClone(payload),rows:a.map((from,i) => ({a:from,b:b[i]}))};
}
