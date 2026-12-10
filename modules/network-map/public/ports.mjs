// Shared by collection parsers and the saved-evidence UI; no device access.
export const normalizePort = value => String(value ?? '').trim().slice(0,160).replace(/^(TwentyFiveGigE)/i, 'Twe').replace(/^(FortyGigabitEthernet)/i, 'Fo').replace(/^(HundredGigE)/i, 'Hu').replace(/^(GigabitEthernet)/i, 'Gi').replace(/^(TenGigabitEthernet)/i, 'Te').replace(/^(FastEthernet)/i, 'Fa').replace(/^(Ethernet)/i, 'Eth').replace(/^(Port-channel)/i, 'Po');

export function savedPortEvidence(topology, nodeId, portName) {
  const node=topology.nodes?.find(n=>n.id===nodeId),port=normalizePort(portName);
  if(!node||!port||!node.ports?.some(p=>normalizePort(p.name)===port))return {links:[],macs:[]};
  const links=(topology.links||[]).filter(l=>
    (l.source===nodeId&&normalizePort(l.sourcePort)===port)||
    (l.target===nodeId&&normalizePort(l.targetPort)===port));
  // Keep VLAN-specific rows and logical bundle observations separate. A MAC
  // learned on Po1/bond1 does not identify a member cable or attached endpoint.
  const macs=(node.macs||[]).filter(row=>normalizePort(row.port)===port).map(row=>{
    const digits=String(row.mac??'').trim().replace(/[.:-]/g,'').toLowerCase();
    return {...row,traceMac:/^[0-9a-f]{12}$/.test(digits)?digits.match(/../g).join(':'):null};
  });
  return {links,macs};
}
