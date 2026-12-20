export const panelFaces=Object.freeze(['unknown','front','rear']);
export function socketFaces(face='unknown'){
 if(!panelFaces.includes(face))throw new Error('face');
 return face==='unknown'?['front','rear']:[face];
}
export function endpointKeys(e,face=e.panelFace){
 return e.panelId?socketFaces(face).map(f=>JSON.stringify(['panel',e.panelId,e.port,f])):[JSON.stringify(['cable',e.cableId,e.endSide,e.core])];
}
