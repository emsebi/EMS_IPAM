export const panelFaces=Object.freeze(['unknown','front','rear']);
export function socketFaces(face='unknown'){
 if(!panelFaces.includes(face))throw new Error('face');
 return face==='unknown'?['front','rear']:[face];
}
export function endpointKeys(e,face=e.panelFace){
 return e.panelId?socketFaces(face).map(f=>JSON.stringify(['panel',e.panelId,e.port,f])):[JSON.stringify(['cable',e.cableId,e.endSide,e.core])];
}


// Read-only projection of the scoped API snapshot. Unknown or stale records
// reserve sockets too; filtering never changes a physical port's numbering.
export function panelSocketView(panel,links,face,filter='all'){
 if(!['front','rear'].includes(face))throw new Error('face');
 if(!['all','free','occupied','review'].includes(filter))throw new Error('filter');
 const count=panel.adapters*(panel.duplex?2:1),connections=new Map();
 for(const link of links)for(const e of [link.a,link.b]){
  const recordedFace=e.panelFace??link.panelFace;
  if(e.panelId===panel.id&&socketFaces(recordedFace).includes(face))connections.set(e.port,{connection:link,panelFace:recordedFace});
 }
 const counts={free:0,connected:0,unknown:0,stale:0};
 const sockets=Array.from({length:count},(_,i)=>{
  const port=i+1,{connection,panelFace}=connections.get(port)||{};
  const state=!connection?'free':connection.stale?'stale':panelFace===undefined||panelFace==='unknown'?'unknown':'connected';
  counts[state]++;
  return{port,face,panelFace,adapter:panel.duplex?Math.ceil(port/2):port,position:panel.duplex?(port%2?'upper':'lower'):'single',state,connection};
 });
 const visible=sockets.filter(s=>filter==='all'||(filter==='free'?s.state==='free':filter==='occupied'?s.state!=='free':['unknown','stale'].includes(s.state)));
 return{total:count,counts,sockets:visible};
}
