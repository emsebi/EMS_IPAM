import {socketFaces} from '../public/panel-sockets.mjs';

const cableKey=e=>JSON.stringify([e.cableId,e.endSide,e.core]);
const cutKey=e=>JSON.stringify([e.cutId,e.cutSide]);
const endKey=e=>JSON.stringify([e.cableId,e.endSide]);
const socketKey=e=>JSON.stringify([e.panelId,e.port,e.face]);
export const panelHop=(p,port,face='unknown')=>({kind:'panel',face,panelId:p.id,pointId:p.pointId,code:p.code,name:p.name,port,adapter:p.duplex?Math.ceil(port/2):port,position:p.duplex?(port%2?'upper':'lower'):'single'});

// Every step follows an explicit external attachment, complete cable, or
// recorded adapter edge. Co-location and neighbouring duplex positions never join.
export function opticalWalker({ends,panels,links,adapters,current,cableHop,handoffAt=()=>null,midspanSplices=[],currentCut=()=>false}){
 const byCore=new Map(),bySocket=new Map(),byPanel=new Map(panels.map(p=>[p.id,p]));
 const midByCut=new Map(),midByEnd=new Map(),midBySocket=new Map();
 for(const l of midspanSplices)for(const e of [l.a,l.b]){if(e.cutId)midByCut.set(cutKey(e),l);else if(e.panelId)midBySocket.set(socketKey({...e,face:e.panelFace}),l);else midByEnd.set(cableKey(e),l);}
 const continuity=new Map(adapters.map(a=>[JSON.stringify([a.panelId,a.port]),a]));
 for(const link of links)for(const e of [link.a,link.b]){
  if(e.cableId)byCore.set(cableKey(e),link);
  else for(const face of socketFaces(e.panelFace??link.panelFace))bySocket.set(socketKey({...e,face}),link);
 }
 const panelLink=e=>e.face==='unknown'?bySocket.get(socketKey({...e,face:'front'}))||bySocket.get(socketKey({...e,face:'rear'})):bySocket.get(socketKey(e));
 return async(initial,edge,initialHops=[])=>{
  let e={...initial};const visited=new Set(),hops=[...initialHops];
  const stop=reason=>({hops,reason});
  for(let i=0;i<200;i++){
   const key=e.cutId?'m'+cutKey(e):e.cableId?'c'+cableKey(e):'p'+socketKey(e);
   if(visited.has(key))return stop('loop');visited.add(key);
   if(e.cableId&&edge==='cable'){
    const side=e.cutId?(e.cutSide==='after'?'start':'end'):e.endSide;
    const from=ends.get(endKey({...e,endSide:side})),to=ends.get(endKey({...e,endSide:side==='start'?'end':'start'}));
    if(!from||!to)return stop('route-unavailable');
    const {arrival,...hop}=await cableHop(from,e.core,e.cutId?e:null);
    if(hop.stopReason==='midspan-stale')return stop(hop.stopReason);
    if(arrival&&midByCut.has(cutKey(arrival))){delete hop.stopReason;hops.push(hop);e=arrival;edge='external';continue;}
    hops.push(hop);if(hop.stopReason)return stop(hop.stopReason);
    e={...to,core:e.core};edge='external';continue;
   }
   if(e.panelId&&edge==='internal'){
    if(!['front','rear'].includes(e.face))return stop('panel');
    const a=continuity.get(JSON.stringify([e.panelId,e.port]));if(!a)return stop('panel');
    if(!a.connected)return stop('adapter-disconnected');
    const p=byPanel.get(e.panelId);if(!p)return stop('panel-unavailable');
    const toFace=e.face==='front'?'rear':'front';
    hops.push({...panelHop(p,e.port,e.face),kind:'adapter',fromFace:e.face,toFace,revision:a.revision});
    e={panelId:e.panelId,port:e.port,face:toFace};hops.push(panelHop(p,e.port,toFace));edge='external';continue;
   }
   const mid=e.cutId?midByCut.get(cutKey(e)):e.cableId?midByEnd.get(cableKey(e)):midBySocket.get(socketKey(e));
   if(mid){
    if(![mid.a,mid.b].every(x=>x.cutId?currentCut(x):x.panelId?byPanel.has(x.panelId):current(x)))return stop('midspan-stale');
    const other=e.cutId&&cutKey(e)===cutKey(mid.a)?mid.b:mid.a;
    if(other.panelId){
     const p=byPanel.get(other.panelId);if(!p)return stop('panel-unavailable');
     e={panelId:other.panelId,port:other.port,face:other.panelFace};
     hops.push(panelHop(p,e.port,e.face));edge='internal';continue;
    }
    if(!e.panelId)hops.push({kind:'splice',pointId:mid.pointId,fromCore:e.core,toCore:other.core,midspan:true,...(mid.cassette?{cassette:mid.cassette}:{})});
    e={...other};edge='cable';continue;
   }
   if(e.cutId)return stop('midspan-cut');
   const link=e.cableId?byCore.get(cableKey(e)):panelLink(e);
   if(!link){
    const boundary=handoffAt(e);
    if(!boundary)return stop('unconnected');
    // Neutral boundary only: never attach peer metadata to the denied hop.
    hops.push({kind:'handoff',code:boundary.code,continued:!!boundary.peer});
    if(!boundary.peer)return stop('handoff-boundary');
    const peer=boundary.peer,p=byPanel.get(peer.panelId);
    if(!p)return stop('panel-unavailable');
    e={panelId:peer.panelId,port:peer.port,face:peer.face};hops.push(panelHop(p,e.port,e.face));edge='internal';continue;
   }
   if(!current(link.a)||!current(link.b))return stop('route-changed');
   const local=e.cableId?([link.a,link.b].find(x=>x.cableId&&cableKey(x)===cableKey(e))):([link.a,link.b].find(x=>x.panelId===e.panelId&&x.port===e.port&&(e.face==='unknown'||socketFaces(x.panelFace??link.panelFace).includes(e.face))));
   if(!local)return stop('unconnected');
   // A legacy unknown face cannot be used to cross an adapter from its other side.
   if(e.panelId&&e.face!=='unknown'&&(local.panelFace??link.panelFace)==='unknown')return stop('face-unknown');
   const other=local===link.a?link.b:link.a;
   if(link.kind==='patch-cord'){
    const forward=local===link.a;
    hops.push({kind:'patch-cord',...link.patchCord,fromConnector:forward?link.patchCord.connectorA:link.patchCord.connectorB,toConnector:forward?link.patchCord.connectorB:link.patchCord.connectorA,...(link.patchCord.duplex?{fromLane:forward?link.patchCord.duplex.laneA:link.patchCord.duplex.laneB,toLane:forward?link.patchCord.duplex.laneB:link.patchCord.duplex.laneA}:{})});
   }else if(e.cableId&&other.cableId)hops.push({kind:'splice',pointId:link.pointId,fromCore:e.core,toCore:other.core,...(link.cassette?{cassette:link.cassette}:{})});
   if(other.panelId){
    const p=byPanel.get(other.panelId);if(!p)return stop('panel-unavailable');
    e={panelId:other.panelId,port:other.port,face:other.panelFace??link.panelFace};hops.push(panelHop(p,e.port,e.face));edge='internal';
   }else{e={...other};edge='cable';}
  }
  return stop('limit');
 };
}
