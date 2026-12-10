import net from 'node:net';
import {associationReview} from '../public/association.mjs';
import {normalizePort} from '../discovery/parsers.mjs';
import {ciscoMemberState,ciscoBundleState,inactiveMember} from '../discovery/bundle-state.mjs';

export const fail=(message,status=400)=>Object.assign(new Error(message),{status});
export const text=(v,n=160)=>String(v??'').trim().slice(0,n);
export function address(v) {
  const s=text(v,64); if(net.isIP(s)!==4)throw fail('Enter an IPv4 management address.');
  const [a,b]=s.split('.').map(Number);
  if(a===0||a===127||a>=224||(a===169&&b===254))throw fail('Management address is not allowed.');
  return s;
}
export function normalizeMac(v) {
  const s=text(v,40).replace(/[.:-]/g,'').toLowerCase();
  if(!/^[0-9a-f]{12}$/.test(s))throw fail('Invalid MAC address.');
  return s.match(/../g).join(':');
}
export const ipNumber=ip=>ip.split('.').reduce((n,v)=>n*256+Number(v),0);
const toIp=n=>[24,16,8,0].map(b=>(n>>>b)&255).join('.');
export function expandScopes(scopes) {
  if(!Array.isArray(scopes)||scopes.length>64)throw fail('At most 64 ranges are allowed.');
  const result=new Set();
  for(const raw of scopes) {
    const [ip,bits]=text(raw,80).split('/'); address(ip);
    const prefix=bits===undefined?32:Number(bits);
    if(!Number.isInteger(prefix)||prefix<20||prefix>32|| (bits!==undefined&&!/^\d{1,2}$/.test(bits)))throw fail('Use IPv4 ranges /20 through /32.');
    const count=2**(32-prefix),start=Math.floor(ipNumber(ip)/count)*count;
    for(let i=prefix<31?1:0;i<count-(prefix<31?1:0);i++) {
      result.add(address(toIp(start+i))); if(result.size>4096)throw fail('Scan limit is 4096 addresses.');
    }
  }
  return [...result];
}
export function settingsInput(body) {
  const devices=Array.isArray(body.devices)?body.devices:[];
  if(devices.length>500)throw fail('Device limit is 500.');
  const seen=new Set();
  const targets=devices.map(d=>{
    const ip=address(d.address);if(seen.has(ip))throw fail('Duplicate management address.');seen.add(ip);
    if(!['auto','cisco','mikrotik'].includes(d.platform||'auto'))throw fail('Unsupported platform.');
    return {id:ip,address:ip,name:text(d.name)||ip,platform:d.platform||'auto'};
  });
  const scopes=(body.scopes||[]).map(v=>text(v,80)); expandScopes(scopes);
  const port=Number(body.port??22),timeout=Number(body.timeout??8),concurrency=Number(body.concurrency??4);
  if(!Number.isInteger(port)||port<1||port>65535)throw fail('Invalid SSH port.');
  if(!Number.isInteger(timeout)||timeout<3||timeout>30)throw fail('Timeout must be 3–30 seconds.');
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw fail('Concurrency must be 1–8.');
  const username=text(body.username,100); if(!username||/[\x00-\x1f]/.test(username))throw fail('Username is required.');
  const rootId=text(body.rootId,64); if(rootId&&!seen.has(rootId)&&!expandScopes(scopes).includes(rootId))throw fail('Root device must be in the scan scope.');
  if(body.neighborOnly===true&&!targets.length)throw fail('Add at least one starting device.');
  return {username,port,timeout,concurrency,devices:targets,scopes,rootId,neighborOnly:body.neighborOnly===true,saveConfig:body.saveConfig!==false};
}
export const emptyTopology=()=>({nodes:[],links:[],updatedAt:null});
const freshCollection=n=>{
  const age=Date.now()-Date.parse(n?.collectedAt);
  return ['online','partial'].includes(n?.status)&&age>=0&&age<=300000&&n.collectedAt===n.checkedAt;
};
function bundleAt(n,port) {
  const knownBond=n?.ports?.find(p=>normalizePort(p.name)===port&&['bond','bonding'].includes(p.media));
  const bundle=n?.bundles?.find(b=>normalizePort(b.name)===port||b.members?.some(m=>normalizePort(m.port)===port))
    ||(knownBond?{kind:'routeros-bond',name:knownBond.name,protocol:'unknown',flags:'',state:'unknown',members:[]}:null);
  if(!bundle)return null;
  const ros=bundle.kind==='routeros-bond';
  const members=(bundle.members||[]).map(m=>({...m,state:ros?(['bundled','inactive'].includes(m.state)?m.state:'unknown'):ciscoMemberState(m.flags)}));
  return {kind:bundle.kind||'cisco-bundle',name:bundle.name,protocol:bundle.protocol,flags:bundle.flags,
    state:ros?(['up','down'].includes(bundle.state)?bundle.state:'unknown'):ciscoBundleState(bundle.flags),members,
    memberState:members.find(m=>normalizePort(m.port)===port)?.state||null,
    observedAt:n.collectedAt||null,fresh:freshCollection(n)};
}
function endpointEvidence(n,port,bundle) {
  const physical=n?.ports?.find(p=>normalizePort(p.name)===port)?.status||'unknown';
  const evidence={physicalState:physical,observedAt:n?.collectedAt||null,fresh:freshCollection(n)};
  const result=(state,reason)=>({...evidence,state,reason});
  if(!evidence.fresh)return result('unknown','not-current');
  if(['down','disabled','err-disabled'].includes(physical))return result('down','interface-'+physical);
  if(bundle){
    if(inactiveMember(bundle.memberState))return result('down','member-'+bundle.memberState);
    // Individual/default/unknown members may have carrier but are not known LAG paths.
    if(bundle.memberState&&!['bundled','delay-lacp'].includes(bundle.memberState))return result('unknown','member-'+bundle.memberState);
    if(bundle.state!=='up')return result(bundle.state,'bundle-'+bundle.state);
    return result('up',bundle.memberState?'member-'+bundle.memberState:'bundle-up');
  }
  return result(physical==='up'?'up':'unknown','interface-'+physical);
}
function linkEvidence(link,byId) {
  const l={...link},a=byId.get(l.source),b=byId.get(l.target);
  l.sourceBundle=bundleAt(a,l.sourcePort);l.targetBundle=bundleAt(b,l.targetPort);
  l.sourceEvidence=endpointEvidence(a,l.sourcePort,l.sourceBundle);
  l.targetEvidence=endpointEvidence(b,l.targetPort,l.targetBundle);
  const ends=[l.sourceEvidence,l.targetEvidence],bundled=l.sourceBundle||l.targetBundle;
  l.state=ends.some(e=>e.state==='down')?'down'
    : (bundled?ends.every(e=>e.state==='up'):ends.some(e=>e.state==='up'))?'up':'unknown';
  if(l.confidence==='stale'||[a,b].some(n=>n?.status==='unreachable'||n?.reachability==='unreachable'))l.state='unknown';
  return l;
}
// Re-evaluate saved LAG evidence without writing, refreshing timestamps or collecting.
// Old maps remain usable; no pairing is inferred from the order of bundle members.
export function withBundleEvidence(topology) {
  const discovered=topology.nodes.filter(n=>n.origin!=='manual');
  const manual=Array.isArray(topology.manualNodes)?topology.manualNodes:[];
  topology={...topology,nodes:[...discovered,...manual]};
  const byId=new Map(topology.nodes.map(n=>[n.id,n]));
  const hasBundle=n=>n?.bundles?.length||n?.ports?.some(p=>['bond','bonding'].includes(p.media));
  return withManualLinks({...topology,links:topology.links.filter(l=>l.origin!=='manual').map(l=>l.sourceBundle||l.targetBundle||hasBundle(byId.get(l.source))||hasBundle(byId.get(l.target))?linkEvidence(l,byId):l)});
}
export function buildTopology(nodes, previous=emptyTopology()) {
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const aliases=new Map();
  const alias=(key,id)=>{if(!key)return;key=key.toLowerCase();if(!aliases.has(key))aliases.set(key,new Set());aliases.get(key).add(id);};
  for(const n of nodes){alias(n.address,n.id);alias(n.name,n.id);alias(n.hostname,n.id);alias(n.hostname?.split('.')[0],n.id);}
  const lookup=key=>{const ids=aliases.get(String(key||'').toLowerCase());return ids?.size===1?[...ids][0]:null;};
  const links=new Map();
  for(const n of nodes)for(const neighbor of n.neighbors||[]) {
    const other=lookup(neighbor.address)||lookup(neighbor.deviceId)||lookup(neighbor.deviceId?.split('.')[0]);
    if(!other||other===n.id)continue;
    const local=normalizePort(neighbor.localPort),remote=normalizePort(neighbor.remotePort);
    const reverse=n.id>other,source=reverse?other:n.id,target=reverse?n.id:other;
    const sourcePort=reverse?remote:local,targetPort=reverse?local:remote;
    const id=[source,sourcePort,target,targetPort].join('|');
    const old=links.get(id);
    links.set(id,{id,source,target,sourcePort,targetPort,protocol:old?`${old.protocol}/${neighbor.protocol}`:neighbor.protocol,
      observedAt:n.collectedAt,confidence:old?'confirmed':'observed',state:'unknown'});
  }
  // Keep a previous cable visible when an endpoint fails; never invent a disconnect.
  for(const l of previous.links||[])if(l.origin!=='manual'&&!links.has(l.id)&&byId.has(l.source)&&byId.has(l.target))links.set(l.id,{...l,confidence:'stale',state:'unknown'});
  return withManualLinks({nodes,links:[...links.values()].map(l=>linkEvidence(l,byId)),updatedAt:new Date().toISOString(),
    ...(Array.isArray(previous.manualLinks)?{manualLinks:previous.manualLinks,manualRevision:previous.manualRevision||0}:{})});
}
// Manual cable records are assertions, never fresh discovery/forwarding evidence.
// Keep their stable IDs even while an endpoint is absent; render only valid pairs.
function samePortPair(a,b) {
  return (a.source===b.source&&a.target===b.target&&normalizePort(a.sourcePort)===normalizePort(b.sourcePort)&&normalizePort(a.targetPort)===normalizePort(b.targetPort))
    ||(a.source===b.target&&a.target===b.source&&normalizePort(a.sourcePort)===normalizePort(b.targetPort)&&normalizePort(a.targetPort)===normalizePort(b.sourcePort));
}
export const collectedNode=n=>n&&n.origin!=='manual'&&!n.id.startsWith('peer:')&&Number.isFinite(Date.parse(n.collectedAt));
export function manualAssociationInput(target,topology,id,previous='') {
  if(!target)return '';
  // Only an explicit saved identity in this company is eligible, never a name/IP guess.
  if(target!==previous&&!topology.nodes.some(n=>n.id===target&&collectedNode(n)))throw fail('Collected device is absent from this company map.',404);
  if((topology.manualNodes||[]).some(n=>n.id!==id&&n.discoveredNodeId===target))throw fail('Collected device already has a manual association.',409);
  return target;
}
export function withManualLinks(topology) {
  if(!Array.isArray(topology.manualLinks))return topology;
  const ids=new Set(topology.nodes.map(n=>n.id));
  const discovered=topology.links.filter(l=>l.origin!=='manual').map(({manualRecordIds,...l})=>{
    const matches=topology.manualLinks.filter(m=>samePortPair(l,m)).map(m=>m.id);
    return matches.length?{...l,manualRecordIds:matches}:l;
  });
  // Associations affect comparison only. Keep both records, drawing endpoints,
  // positions and forwarding evidence separate; no manual assertion creates a path.
  const manualNodes=topology.manualNodes||[];
  const association=id=>manualNodes.find(n=>n.id===id)?.discoveredNodeId;
  const associationChecks=manualNodes.filter(n=>n.discoveredNodeId).map(n=>associationReview(n,topology));
  const available=id=>associationChecks.filter(c=>c.discoveredId===id).length===1&&associationChecks.some(c=>c.discoveredId===id&&c.status==='reviewed');
  const missingAssociations=l=>[l.source,l.target].map(association).filter(id=>id&&!available(id));
  const resolve=l=>({...l,source:association(l.source)||l.source,target:association(l.target)||l.target});
  const comparable=l=>missingAssociations(l).length===0;
  // Compare saved endpoint identities, never IP/name aliases or inferred LAG members.
  // A mismatch is a documentation review item, not proof of a wiring fault.
  const knownPort=raw=>{const port=normalizePort(raw);return port&&!['?','unknown','—','-'].includes(port.toLowerCase())?port:null;};
  const ends=l=>[[l.source,l.sourcePort,l.target,l.targetPort],[l.target,l.targetPort,l.source,l.sourcePort]];
  const endpoints=l=>ends(l).flatMap(([node,port])=>knownPort(port)?[JSON.stringify([node,knownPort(port)])]:[]);
  const disagrees=(a,b)=>ends(a).some(([node,port,peer,peerPort])=>ends(b).some(([other,otherPort,otherPeer,otherPeerPort])=>
    node===other&&knownPort(port)&&knownPort(port)===knownPort(otherPort)
    &&(peer!==otherPeer||(knownPort(peerPort)&&knownPort(otherPeerPort)&&knownPort(peerPort)!==knownPort(otherPeerPort)))));
  const byEndpoint=new Map();
  for(const l of [...discovered,...topology.manualLinks].filter(comparable))for(const key of endpoints(resolve(l))){
    if(!byEndpoint.has(key))byEndpoint.set(key,new Set());byEndpoint.get(key).add(l);
  }
  const manualLinkChecks=topology.manualLinks.map(m=>({
    manualId:m.id,
    matchingLinkIds:comparable(m)?discovered.filter(l=>samePortPair(l,resolve(m))).map(l=>l.id):[],
    conflictingLinkIds:comparable(m)?[...new Set(endpoints(resolve(m)).flatMap(key=>[...(byEndpoint.get(key)||[])]))]
      .filter(l=>l.id!==m.id&&!samePortPair(resolve(l),resolve(m))&&disagrees(resolve(l),resolve(m))).map(l=>l.id):[],
    missingNodeIds:[m.source,m.target].filter(id=>!ids.has(id)),
    ...([m.source,m.target].some(association)?{
      associations:[m.source,m.target].filter(association).map(id=>({manualId:id,discoveredId:association(id)})),
      unavailableAssociationIds:[...new Set(missingAssociations(m))],
    }:{}),
  }));
  const visible=topology.manualLinks.filter(l=>ids.has(l.source)&&ids.has(l.target)&&!discovered.some(d=>samePortPair(d,l)));
  return {...topology,associationChecks,manualLinkChecks,links:[...discovered,...visible.map(l=>({...l,
    origin:'manual',protocol:'MANUAL',confidence:'manual',state:'unknown',observedAt:null}))]};
}
export function manualNodeInput(body) {
  if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(k=>!['revision','name','address','deviceKind','model','notes','portNames','location','discoveredNodeId','reviewedSerial'].includes(k)))throw fail('Invalid manual device fields.');
  const value=(key,max,required=false)=>{
    const v=body[key]??'';
    if(typeof v!=='string'||v.length>max||/[\x00-\x1f\x7f]/.test(v)||required&&!v.trim())throw fail('Invalid manual device '+key+'.');
    return v.trim();
  };
  const name=value('name',160,true),ip=value('address',64),deviceKind=value('deviceKind',40,true);
  if(ip&&net.isIP(ip)===0)throw fail('Enter a valid IP address or leave it empty.');
  if(!['router','firewall','switch','unmanaged-switch','ap','radio','server','pc','camera','printer','other'].includes(deviceKind))throw fail('Invalid device type.');
  const rawPorts=body.portNames??[];
  if(!Array.isArray(rawPorts)||rawPorts.length>256)throw fail('At most 256 manual ports are allowed.');
  const portNames=[],seen=new Set();
  for(const raw of rawPorts){
    if(typeof raw!=='string'||raw.length>80||/[\x00-\x1f\x7f]/.test(raw)||!raw.trim())throw fail('Invalid manual port name.');
    const port=normalizePort(raw.trim());
    if(!port||seen.has(port.toLowerCase()))throw fail('Duplicate or invalid manual port name.');
    seen.add(port.toLowerCase());portNames.push(port);
  }
  return {name,address:ip,deviceKind,model:value('model',160),notes:value('notes',500),location:value('location',160),portNames,
    ...(body.discoveredNodeId===undefined?{}:{discoveredNodeId:value('discoveredNodeId',100)}),
    ...(body.reviewedSerial===undefined?{}:{reviewedSerial:value('reviewedSerial',160,true)})};
}
export function manualLinkInput(body,topology,id='') {
  if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(k=>!['revision','source','target','sourcePort','targetPort','label'].includes(k)))throw fail('Invalid manual link fields.');
  const value=(key,max,required=true)=>{
    const v=body[key]??'';
    if(typeof v!=='string'||v.length>max||/[\x00-\x1f\x7f]/.test(v)||required&&!v.trim())throw fail('Invalid manual link '+key+'.');
    return v.trim();
  };
  const source=value('source',100),target=value('target',100);
  if(source===target)throw fail('Select two different devices.');
  if(![source,target].every(id=>topology.nodes.some(n=>n.id===id)))throw fail('A link endpoint is absent from this company map.',404);
  const sourcePort=normalizePort(value('sourcePort',80)),targetPort=normalizePort(value('targetPort',80)),label=value('label',160,false);
  const duplicate=l=>l.id!==id&&!l.manualRecordIds?.includes(id)&&samePortPair(l,{source,target,sourcePort,targetPort});
  if([...topology.links,...(topology.manualLinks||[])].some(duplicate))throw fail('This port pair is already recorded.',409);
  return {source,target,sourcePort,targetPort,label};
}
function reachable(topology,root,omitNode,omitLink) {
  if(!root||root===omitNode||!topology.nodes.some(n=>n.id===root))return new Set();
  const found=new Set([root]),queue=[root];
  while(queue.length){const id=queue.shift();for(const l of topology.links){
    if(l.origin==='manual'||l.id===omitLink||l.source===omitNode||l.target===omitNode||l.state==='down')continue;
    const other=l.source===id?l.target:l.target===id?l.source:null;
    if(other&&!found.has(other)){found.add(other);queue.push(other);}
  }}return found;
}
export function impact(topology,root,{nodeId,linkId}={}) {
  const before=reachable(topology,root),after=reachable(topology,root,nodeId,linkId);
  return {affected:[...before].filter(id=>!after.has(id)),unmapped:topology.nodes.filter(n=>!before.has(n.id)).map(n=>n.id),
    confidence:'topology-only',note:'Physical topology estimate; STP, LAG, VLANs and routing may change the actual effect.'};
}
function shortest(topology,root,target) {
  const queue=[[root,[]]],seen=new Set([root]);
  while(queue.length){const [id,path]=queue.shift();if(id===target)return path;
    for(const l of topology.links){if(l.origin==='manual'||l.state==='down')continue;const next=l.source===id?l.target:l.target===id?l.source:null;
      if(next&&!seen.has(next)){seen.add(next);queue.push([next,[...path,l.id]]);}}
  }return null;
}
export function traceMac(topology,mac,root) {
  mac=normalizeMac(mac); const observations=[];
  for(const n of topology.nodes)for(const row of n.macs||[])if(row.mac===mac){
    const uplink=topology.links.some(l=>l.origin!=='manual'&&((l.source===n.id&&l.sourcePort===normalizePort(row.port))||(l.target===n.id&&l.targetPort===normalizePort(row.port))));
    const port=n.ports?.find(p=>normalizePort(p.name)===normalizePort(row.port));
    observations.push({...row,nodeId:n.id,nodeName:n.name,observedAt:n.collectedAt,source:n.platform==='mikrotik'?'bridge-host':'mac-address-table',
      candidate:!uplink&&port?.mode!=='trunk'&&!port?.bundle&&!n.bundles?.some(b=>normalizePort(b.name)===normalizePort(row.port)||b.members.some(m=>normalizePort(m.port)===normalizePort(row.port)))&&!/^Po\d/i.test(row.port),stale:!['online','partial'].includes(n.status)||!Number.isFinite(Date.parse(n.collectedAt))||Date.now()-Date.parse(n.collectedAt)>300000});
  }
  const candidates=observations.filter(o=>o.candidate);
  return {mac,observations,candidates,paths:candidates.map(o=>({nodeId:o.nodeId,port:o.port,links:shortest(topology,root,o.nodeId)})),
    confidence:candidates.length===1&&!candidates[0].stale?'candidate':'uncertain'};
}
export function lookupIp(value) {
  const ip=String(value??'').trim();
  if(net.isIP(ip)!==4)throw fail('Enter a single IPv4 address for saved-record lookup.');
  return ip;
}
export function traceSavedIp(topology,ip,rows,root) {
  ip=lookupIp(ip);
  const truncated=rows.length>100,records=rows.slice(0,100).map(row=>{
    let mac=null;try{mac=normalizeMac(row.mac);}catch{}
    return {hostId:row.id,spaceId:row.spaceId,name:row.name,ip,mac,source:'ipam-inventory',
      companyId:row.companyId||null,companyName:row.companyName||null,
      spaceName:row.spaceName||null,cidr:row.cidr||null,
      routingDomainId:row.routingDomainId||null,routingDomainName:row.routingDomainName||null,
      recordUpdatedAt:row.recordUpdatedAt||null,observedAt:null};
  });
  const macs=[...new Set(records.map(row=>row.mac).filter(Boolean))];
  // Equal MACs do not collapse separate inventory identities or routing scopes.
  const resolution=!records.length?'not-found':truncated||records.length>1?'ambiguous':
    !macs.length?'missing-mac':'inventory-match';
  return {ip,resolution,confidence:'uncertain',truncated,records,
    note:'Inventory IP-to-MAC assignments are saved records, not observed ARP bindings. MAC forwarding evidence has its own source and collection time.',
    matches:macs.map(mac=>({mac,trace:traceMac(topology,mac,root)}))};
}
export function layoutInput(body) {
  if(!body||typeof body.positions!=='object'||Array.isArray(body.positions)||!body.positions)throw fail('Invalid map layout.');
  const positions={};if(Object.keys(body.positions).length>500)throw fail('Layout limit exceeded.');
  for(const [id,p] of Object.entries(body.positions)){
    if(!Number.isFinite(p?.x)||!Number.isFinite(p?.y)||p.x<0||p.x>2000||p.y<0||p.y>1200)throw fail('Invalid position.');
    positions[text(id,100)]={x:p.x,y:p.y};
  }
  const background=String(body.background||'');
  if(background.length>4*1024*1024|| (background&&!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(background)))throw fail('Use a PNG, JPEG or WebP image under 3 MB.');
  if(background){const bytes=Buffer.from(background.split(',')[1],'base64');const ok=(bytes[0]===137&&bytes.toString('ascii',1,4)==='PNG')||(bytes[0]===255&&bytes[1]===216)||(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP');if(!ok)throw fail('Invalid image data.');}
  return {positions,background};
}
