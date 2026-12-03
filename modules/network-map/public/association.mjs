// Saved serial evidence only: never infer hardware identity from an IP or name.
export function savedSerial(node) {
  const value=node?.serial;
  if(typeof value!=='string'||value.length>160||/[\x00-\x1f\x7f]/.test(value))return '';
  const serial=value.trim();
  return /^(?:unknown|n\/?a|none|null|not available|not specified|-+|—+|0+)$/i.test(serial)?'':serial;
}

export function associationReview(manual,topology) {
  const discoveredId=manual?.discoveredNodeId||'';
  const targets=(topology.nodes||[]).filter(n=>n.id===discoveredId&&n.origin!=='manual'&&!n.id.startsWith('peer:')&&Number.isFinite(Date.parse(n.collectedAt)));
  const reviewedSerial=savedSerial({serial:manual?.associationSerial});
  const observedSerial=targets.length===1?savedSerial(targets[0]):'';
  let status='reviewed';
  if(!targets.length)status='absent';
  else if(targets.length!==1||(topology.manualNodes||[]).some(n=>n.id!==manual.id&&n.discoveredNodeId===discoveredId))status='ambiguous';
  else if(!observedSerial)status='serial-unavailable';
  else if(!reviewedSerial)status='unreviewed';
  else if(reviewedSerial!==observedSerial)status='serial-changed';
  return {manualId:manual.id,discoveredId,status,reviewedSerial,observedSerial};
}
