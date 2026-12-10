import crypto from 'node:crypto';
import {savedSerial} from '../public/association.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fail,text,normalizeMac,settingsInput,expandScopes,emptyTopology,buildTopology,withBundleEvidence,impact,traceMac,lookupIp,traceSavedIp,layoutInput,manualLinkInput,manualNodeInput,manualAssociationInput} from './model.mjs';
import {vault} from './vault.mjs';
import {collectDevice,probeTcp} from '../discovery/ssh.mjs';

const base='/api/network-map',uuid=/^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const defaults={username:'',port:22,timeout:8,concurrency:4,devices:[],scopes:[],rootId:'',neighborOnly:false,saveConfig:true};
export function createModule(ctx) {
  const {pool,json,readBody,requireAdmin,audit,pingMany}=ctx;
  const directory=path.join(ctx.backupDir||process.env.BACKUP_DIR||'/backups','network-map');
  const secret=vault(path.join(directory,'private')),jobs=new Map(),healthLocks=new Set();
  const collector=ctx.collectNetworkDevice||collectDevice,probe=ctx.networkProbe||probeTcp;
  const folder=c=>path.join(directory,crypto.createHash('sha256').update(c).digest('hex').slice(0,24));
  const readSettings=async c=>(await pool.query('SELECT settings,password_ciphertext FROM network_map_settings WHERE company_id=$1',[c])).rows[0];
  const readRoot=async c=>(await pool.query("SELECT settings->>'rootId' AS id FROM network_map_settings WHERE company_id=$1",[c])).rows[0]?.id||'';
  const readState=async c=>{
    const state=(await pool.query('SELECT topology,layout FROM network_map_state WHERE company_id=$1',[c])).rows[0]||{topology:emptyTopology(),layout:{positions:{},background:''}};
    return {...state,topology:withBundleEvidence(state.topology)};
  };
  const saveTopology=async(c,topology)=>pool.query(`INSERT INTO network_map_state(company_id,topology) VALUES($1,$2::jsonb) ON CONFLICT(company_id) DO UPDATE SET topology=excluded.topology || CASE WHEN network_map_state.topology ? 'manualRevision'
    THEN jsonb_build_object('manualLinks',COALESCE(network_map_state.topology->'manualLinks','[]'::jsonb),'manualNodes',COALESCE(network_map_state.topology->'manualNodes','[]'::jsonb),'manualRevision',network_map_state.topology->'manualRevision') ELSE '{}'::jsonb END`,[c,JSON.stringify({...topology,nodes:topology.nodes.filter(n=>n.origin!=='manual'),links:topology.links.filter(l=>l.origin!=='manual')})]);
  const busy=c=>jobs.get(c)?.status==='running'||healthLocks.has(c);
  async function verifyHostKey(c,address,port,fingerprint){
    await pool.query('INSERT INTO network_map_host_keys(company_id,address,port,fingerprint) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[c,address,port,fingerprint]);
    return (await pool.query('SELECT fingerprint FROM network_map_host_keys WHERE company_id=$1 AND address=$2 AND port=$3',[c,address,port])).rows[0]?.fingerprint===fingerprint;
  }
  async function archive(c,user,topology,configs) {
    const id=crypto.randomUUID(),dir=folder(c);await fs.mkdir(dir,{recursive:true,mode:0o700});
    const payload={format:'ems-network-map/1',createdAt:new Date().toISOString(),companyId:c,topology,
      configExport:{secretsRedacted:true,restorableWithoutAdditionalSecrets:false,devices:configs}};
    const file=path.join(dir,`${id}.json`);await fs.writeFile(file+'.tmp',JSON.stringify(payload,null,2),{mode:0o600});await fs.rename(file+'.tmp',file);
    await pool.query('INSERT INTO network_map_snapshots(id,company_id,created_by,source,snapshot) VALUES($1,$2,$3,$4,$5::jsonb)',[id,c,user.username||user.id,'discovery',JSON.stringify(topology)]);
    const old=(await pool.query('SELECT id FROM network_map_snapshots WHERE company_id=$1 ORDER BY created_at DESC OFFSET 20',[c])).rows;
    for(const row of old){await fs.rm(path.join(dir,`${row.id}.json`),{force:true});await pool.query('DELETE FROM network_map_snapshots WHERE company_id=$1 AND id=$2',[c,row.id]);}
    return id;
  }
  async function runScan(c,user,record,job,deviceId) {
    const settings=record.settings,password=await secret.decrypt(record.password_ciphertext);
    const previous=(await readState(c)).topology,old=new Map(previous.nodes.map(n=>[n.id,n]));
    const allowed=new Set([...settings.devices.map(d=>d.address),...expandScopes(settings.scopes)]);
    const queue=deviceId?[settings.devices.find(d=>d.id===deviceId)||old.get(deviceId)]:[...settings.devices];
    if(deviceId&&(!queue[0]||!allowed.has(queue[0].address)))throw fail('Device is outside the saved scan scope.');
    const queued=new Set(queue.map(n=>n.address));
    if(!deviceId&&!settings.neighborOnly)for(const ip of expandScopes(settings.scopes))if(!queued.has(ip)){queue.push({id:ip,address:ip,name:ip,platform:'auto',probeFirst:true});queued.add(ip);}
    const nodes=new Map(previous.nodes.filter(n=>n.origin!=='manual'&&!n.id.startsWith('peer:')&&allowed.has(n.address)).map(n=>[n.id,n]));
    const configs={};job.total=queue.length;let cursor=0,collected=0;
    async function worker(){while(cursor<queue.length&&!job.cancelled){
      const target=queue[cursor++];if(collected>=500){job.limitReached=true;break;}
      if(target.probeFirst&&!await probe(target.address,settings.port,1200)){job.completed++;if(old.has(target.id))nodes.set(target.id,{...old.get(target.id),status:'unreachable',reachability:'unreachable',checkedAt:new Date().toISOString()});continue;}
      if(collected>=500){job.limitReached=true;break;}collected++;const at=new Date().toISOString();
      const result=await collector(target,settings,password,{createSshClient:ctx.createSshClient,verifyHostKey:(...args)=>verifyHostKey(c,...args)});
      const config=result.config;delete result.config;if(config)configs[target.id]=config;
      const previousNode=old.get(target.id)||{};
      const node={...previousNode,...target,...result,checkedAt:at,reachability:result.status==='unreachable'?'unreachable':result.status==='collection-error'?'unknown':'reachable',
        collectedAt:['online','partial'].includes(result.status)?at:previousNode.collectedAt||null};delete node.probeFirst;
      if(node.hostname&&target.name===target.address)node.name=node.hostname;
      nodes.set(node.id,node);job.completed++;
      if(!deviceId&&settings.neighborOnly&&['online','partial'].includes(result.status)){
        for(const neighbor of node.neighbors||[]){
          const ip=neighbor.address;
          if(!allowed.has(ip)||queued.has(ip))continue;
          if(queue.length>=500){job.limitReached=true;break;}
          queued.add(ip);queue.push({id:ip,address:ip,name:ip,platform:'auto'});job.total=queue.length;
        }
      }
    }}
    await Promise.all(Array.from({length:settings.concurrency},worker));
    const aliases=new Set([...nodes.values()].flatMap(n=>[n.address,n.name,n.hostname,n.hostname?.split('.')[0]]).filter(Boolean).map(s=>s.toLowerCase()));
    for(const node of [...nodes.values()])for(const neighbor of node.neighbors||[]){
      if(nodes.size>=500)break;const keys=[neighbor.address,neighbor.deviceId,neighbor.deviceId?.split('.')[0]].filter(Boolean);
      if(keys.some(k=>aliases.has(k.toLowerCase())))continue;
      const id='peer:'+crypto.createHash('sha256').update(keys.join('|')).digest('hex').slice(0,16);
      nodes.set(id,{id,name:neighbor.deviceId||neighbor.address,address:neighbor.address||'',status:'unknown',platform:'unknown',ports:[],macs:[],features:{},neighbors:[],collectedAt:null});
      for(const k of keys)aliases.add(k.toLowerCase());
    }
    const topology=withBundleEvidence({...buildTopology([...nodes.values()],previous),...(Array.isArray(previous.manualNodes)?{manualNodes:previous.manualNodes}:{})});
    job.snapshotId=await archive(c,user,topology,configs);await saveTopology(c,topology);
    job.status=job.cancelled?'cancelled':job.limitReached?'limited':'completed';job.finishedAt=new Date().toISOString();
    await audit(user,'network-map.scan','network_map',c,{companyId:c,detail:{devices:collected,status:job.status}});
  }
  let ouiPromise;
  async function vendor(mac){
    if((parseInt(mac.slice(0,2),16)&2)!==0)return {name:null,kind:'locally-administered'};
    const oui=await (ouiPromise??=fs.readFile(new URL('../data/oui.json',import.meta.url),'utf8').then(JSON.parse).catch(()=>({entries:{}})));
    return {name:oui.entries?.[mac.replaceAll(':','').slice(0,6).toUpperCase()]||null,kind:'oui',source:'IEEE MA-L',updatedAt:oui.updatedAt||null};
  }
  async function macRecords(c){
    const registry=(await pool.query(`SELECT m.id,m.mac::text,m.name,m.owner,m.notes,m.device_type_id AS "deviceTypeId",t.name AS type FROM network_mac_registry m LEFT JOIN device_types t ON t.id=m.device_type_id WHERE m.company_id=$1 ORDER BY m.name`,[c])).rows;
    const hosts=(await pool.query(`SELECT h.id,h.mac,h.name,h.owner,h.type,h.ip FROM hosts h JOIN address_spaces s ON s.id=h.space_id WHERE s.company_id=$1 AND h.deleted_at IS NULL AND s.deleted_at IS NULL AND coalesce(h.mac,'')<>''`,[c])).rows;
    const found=new Map(registry.map(m=>[m.mac,{...m,source:'registry'}]));
    for(const h of hosts){try{const mac=normalizeMac(h.mac);if(!found.has(mac))found.set(mac,{...h,mac,source:'ipam'});}catch{}}return [...found.values()];
  }
  return {match:(_req,url)=>url.pathname===base||url.pathname.startsWith(base+'/'),async handle(req,res,url,user){
    const route=url.pathname.slice(base.length),method=req.method,canEdit=user?.role==='admin';
    // Map visibility is independent of IPAM access. Space-only access permits
    // inventory lookup, never Company-wide topology or forwarding evidence.
    if(!canEdit){
      if(!user?.id||!(await pool.query('SELECT 1 FROM user_module_access WHERE user_id=$1 AND module_id=$2',[user.id,'network-map'])).rowCount)throw fail('Network Map access is forbidden: module not assigned.',403);
      if(method!=='GET'||!['/companies','/state','/macs','/trace','/trace-ip','/impact'].includes(route))requireAdmin(user);
    }
    const capabilities={view:true,edit:canEdit};
    if(route==='/companies'&&method==='GET'){
      const items=(await pool.query(`SELECT c.id,c.name,c.kind FROM companies c WHERE c.deleted_at IS NULL
        AND ($1::boolean OR EXISTS (SELECT 1 FROM user_company_access a WHERE a.company_id=c.id AND a.user_id=$2)
          OR EXISTS (SELECT 1 FROM user_space_access a JOIN address_spaces s ON s.id=a.space_id
            WHERE a.user_id=$2 AND s.company_id=c.id AND s.deleted_at IS NULL)) ORDER BY c.name,c.id`,[canEdit,user?.id||''])).rows;
      return json(res,200,{ok:true,items,capabilities});
    }
    const c=text(url.searchParams.get('companyId'),100);
    const companyAccess=canEdit||!!(await pool.query(`SELECT 1 FROM user_company_access a JOIN companies c ON c.id=a.company_id
      WHERE a.user_id=$1 AND a.company_id=$2 AND c.deleted_at IS NULL`,[user.id,c])).rowCount;
    let spaceScope=null;
    if(!companyAccess){
      if(!['/state','/trace-ip'].includes(route))throw fail('Network Map Company access is not assigned.',403);
      const spaces=(await pool.query(`SELECT s.id,s.name,s.cidr,s.routing_domain_id AS "routingDomainId",d.name AS "routingDomainName"
        FROM user_space_access a JOIN address_spaces s ON s.id=a.space_id JOIN companies c ON c.id=s.company_id
        LEFT JOIN routing_domains d ON d.id=s.routing_domain_id AND d.company_id=s.company_id
        WHERE a.user_id=$1 AND s.company_id=$2 AND s.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY s.name,s.id`,[user.id,c])).rows;
      if(!spaces.length)throw fail('Network Map Company or Space access is not assigned.',403);
      spaceScope={kind:'spaces',spaces};
    }
    if(!c||(await pool.query('SELECT id FROM companies WHERE id=$1 AND deleted_at IS NULL',[c])).rowCount!==1)throw fail('Select an active company.');
    if(route==='/settings'&&method==='GET'){
      const row=await readSettings(c);return json(res,200,{ok:true,settings:{...defaults,...row?.settings},hasPassword:!!row?.password_ciphertext,
        archivePath:'backups/network-map/'+path.basename(folder(c)),hostKeyPolicy:'trust-on-first-use; changed keys blocked'});
    }
    if(route==='/settings'&&method==='PUT'){
      if(busy(c))throw fail('Wait for the current scan to finish.',409);
      const body=await readBody(req),settings=settingsInput(body),old=await readSettings(c);let cipher=old?.password_ciphertext||'';
      if(body.password!==undefined&&body.password!==''){
        if(typeof body.password!=='string'||body.password.length>1024)throw fail('Invalid password.');cipher=await secret.encrypt(body.password);
      }
      if(!cipher)throw fail('Connection password is required.');
      await pool.query(`INSERT INTO network_map_settings(company_id,settings,password_ciphertext) VALUES($1,$2::jsonb,$3) ON CONFLICT(company_id) DO UPDATE SET settings=excluded.settings,password_ciphertext=excluded.password_ciphertext,updated_at=now()`,[c,JSON.stringify(settings),cipher]);
      await audit(user,'network-map.settings','network_map',c,{companyId:c});return json(res,200,{ok:true});
    }
    if(route==='/state'&&method==='GET'){
      if(spaceScope)return json(res,200,{ok:true,scope:spaceScope,capabilities,topology:emptyTopology(),layout:{positions:{},background:''},rootId:'',job:null});
      return json(res,200,{ok:true,...await readState(c),rootId:await readRoot(c),capabilities,job:canEdit?jobs.get(c)||null:null});
    }
    const manualNodeRoute=route.match(/^\/manual-nodes(?:\/([0-9a-f]{8}-[0-9a-f-]{27}))?$/i);
    if(manualNodeRoute&&['POST','PUT','DELETE'].includes(method)){
      if((method==='POST')===!!manualNodeRoute[1])throw fail('Invalid manual device operation.');
      const body=await readBody(req);
      if(!Number.isSafeInteger(body?.revision)||body.revision<0)throw fail('A manual map revision is required.');
      if(busy(c))throw fail('Wait for the current map operation to finish.',409);
      healthLocks.add(c);
      try{
        await pool.query('INSERT INTO network_map_state(company_id,topology) VALUES($1,$2::jsonb) ON CONFLICT DO NOTHING',[c,JSON.stringify(emptyTopology())]);
        const {topology}=await readState(c),revision=topology.manualRevision||0;
        if(body.revision!==revision)throw fail('Manual map changed. Reload before saving.',409);
        const nodes=topology.manualNodes||[],id='manual-node:'+(manualNodeRoute[1]||crypto.randomUUID()),existing=nodes.find(n=>n.id===id);
        if(method!=='POST'&&!existing)throw fail('Manual device not found.',404);
        let next;
        if(method==='DELETE'){
          if(Object.keys(body).some(k=>k!=='revision'))throw fail('Invalid manual device fields.');
          next=nodes.filter(n=>n.id!==id);
        }else{
          if(method==='POST'&&nodes.length>=500)throw fail('Manual device limit is 500.');
          const {reviewedSerial,...values}=manualNodeInput(body),at=new Date().toISOString();
          const discoveredNodeId=manualAssociationInput(values.discoveredNodeId??existing?.discoveredNodeId??'',topology,id,existing?.discoveredNodeId);
          const changed=discoveredNodeId!==(existing?.discoveredNodeId||'');
          let associationSerial=changed?'':existing?.associationSerial||'';
          if(reviewedSerial!==undefined){
            const current=topology.nodes.find(n=>n.id===discoveredNodeId&&Number.isFinite(Date.parse(n.collectedAt)));
            if(!discoveredNodeId||!savedSerial(current)||savedSerial(current)!==reviewedSerial)throw fail('Saved device serial changed or is unavailable. Reload and review before saving.',409);
            associationSerial=savedSerial(current);
          }
          const associationUpdatedAt=changed||reviewedSerial!==undefined?at:existing?.associationUpdatedAt;
          const node={id,...values,...(discoveredNodeId||associationUpdatedAt?{discoveredNodeId,associationUpdatedAt,...(discoveredNodeId&&associationSerial?{associationSerial}:{})}:{}),origin:'manual',platform:'manual',status:'unknown',ports:[],neighbors:[],macs:[],features:{},collectedAt:null,createdAt:existing?.createdAt||at,updatedAt:at};
          next=existing?nodes.map(n=>n.id===id?node:n):[...nodes,node];
        }
        // Delete only the selected manual record and its explicitly recorded cables.
        const links=(topology.manualLinks||[]).filter(l=>method!=='DELETE'||(l.source!==id&&l.target!==id));
        const saved=await pool.query(`UPDATE network_map_state SET topology=topology || $2::jsonb
          WHERE company_id=$1 AND COALESCE((topology->>'manualRevision')::bigint,0)=$3 RETURNING topology`,[c,JSON.stringify({manualNodes:next,manualLinks:links,manualRevision:revision+1}),revision]);
        if(saved.rowCount!==1)throw fail('Map changed. Reload before saving.',409);
        await audit(user,'network-map.manual-node.'+({POST:'create',PUT:'update',DELETE:'delete'})[method],'network_map',id,{companyId:c,
          detail:{previousDiscoveredNodeId:existing?.discoveredNodeId||'',discoveredNodeId:next.find(n=>n.id===id)?.discoveredNodeId||'',previousAssociationSerial:existing?.associationSerial||'',associationSerial:next.find(n=>n.id===id)?.associationSerial||''}});
        return json(res,200,{ok:true,id,topology:withBundleEvidence(saved.rows[0].topology)});
      }finally{healthLocks.delete(c);}
    }
    const manualRoute=route.match(/^\/manual-links(?:\/([0-9a-f]{8}-[0-9a-f-]{27}))?$/i);
    if(manualRoute&&['POST','PUT','DELETE'].includes(method)){
      if((method==='POST')===!!manualRoute[1])throw fail('Invalid manual link operation.');
      const body=await readBody(req);
      if(!Number.isSafeInteger(body?.revision)||body.revision<0)throw fail('A manual link revision is required.');
      if(busy(c))throw fail('Wait for the current map operation to finish.',409);
      healthLocks.add(c);
      try{
        const {topology}=await readState(c),revision=topology.manualRevision||0;
        if(body.revision!==revision)throw fail('Manual links changed. Reload the map before saving.',409);
        const links=topology.manualLinks||[],id='manual:'+(manualRoute[1]||crypto.randomUUID());
        const existing=links.find(l=>l.id===id);
        if(method!=='POST'&&!existing)throw fail('Manual link not found.',404);
        let next;
        if(method==='DELETE'){
          if(Object.keys(body).some(k=>k!=='revision'))throw fail('Invalid manual link fields.');
          next=links.filter(l=>l.id!==id);
        }else{
          if(method==='POST'&&links.length>=1000)throw fail('Manual link limit is 1000.');
          const values=manualLinkInput(body,topology,id),at=new Date().toISOString();
          const link={id,...values,origin:'manual',protocol:'MANUAL',confidence:'manual',state:'unknown',observedAt:null,
            createdAt:existing?.createdAt||at,updatedAt:at};
          next=existing?links.map(l=>l.id===id?link:l):[...links,link];
        }
        const saved=await pool.query(`UPDATE network_map_state SET topology=topology || $2::jsonb
          WHERE company_id=$1 AND COALESCE((topology->>'manualRevision')::bigint,0)=$3 RETURNING topology`,[c,JSON.stringify({manualLinks:next,manualRevision:revision+1}),revision]);
        if(saved.rowCount!==1)throw fail('Map changed. Reload before saving.',409);
        await audit(user,'network-map.manual-link.'+({POST:'create',PUT:'update',DELETE:'delete'})[method],'network_map',id,{companyId:c});
        return json(res,200,{ok:true,id,topology:withBundleEvidence(saved.rows[0].topology)});
      }finally{healthLocks.delete(c);}
    }
    if(route==='/layout'&&method==='PUT'){
      const layout=layoutInput(await readBody(req));await pool.query(`INSERT INTO network_map_state(company_id,layout) VALUES($1,$2::jsonb) ON CONFLICT(company_id) DO UPDATE SET layout=excluded.layout`,[c,JSON.stringify(layout)]);return json(res,200,{ok:true});
    }
    if(route==='/reset'&&method==='POST'){
      const body=await readBody(req);
      if(body.confirm!==true)throw fail('Confirm map reset.');
      if(busy(c))throw fail('Wait for the current scan or reachability check to finish.',409);
      healthLocks.add(c);
      try{
        const previous=(await readState(c)).topology;
        const topology={...emptyTopology(),...(Number.isSafeInteger(previous.manualRevision)?{manualLinks:[],manualNodes:[],manualRevision:previous.manualRevision+1}:{})},layout={positions:{},background:''};
        await pool.query(`INSERT INTO network_map_state(company_id,topology,layout) VALUES($1,$2::jsonb,$3::jsonb) ON CONFLICT(company_id) DO UPDATE SET topology=excluded.topology,layout=excluded.layout`,[c,JSON.stringify(topology),JSON.stringify(layout)]);
        jobs.delete(c);
        await audit(user,'network-map.reset','network_map',c,{companyId:c});
        return json(res,200,{ok:true,topology,layout,job:null});
      }finally{healthLocks.delete(c);}
    }
    if(route==='/scan'&&method==='POST'){
      if(busy(c))throw fail('A scan is already running.',409);
      const record=await readSettings(c);if(!record?.password_ciphertext)throw fail('Save connection settings first.');
      const body=await readBody(req),deviceId=text(body.deviceId,100);
      if(deviceId){const state=await readState(c);const allowed=new Set([...record.settings.devices.map(d=>d.address),...expandScopes(record.settings.scopes)]);if(!allowed.has(deviceId)||![...record.settings.devices,...state.topology.nodes].some(n=>n.id===deviceId))throw fail('Device is outside the saved scan scope.',404);}
      if(busy(c))throw fail('A scan or reset is already running.',409);
      if(!deviceId&&record.settings.neighborOnly&&!record.settings.devices.length)throw fail('Add at least one starting device.');
      const job={id:crypto.randomUUID(),status:'running',startedAt:new Date().toISOString(),completed:0,total:0};jobs.set(c,job);
      runScan(c,user,record,job,deviceId).catch(()=>{job.status='failed';job.error='Collection or archive failed; previous saved snapshots remain available.';job.finishedAt=new Date().toISOString();});
      return json(res,202,{ok:true,job});
    }
    if(route==='/cancel'&&method==='POST'){const job=jobs.get(c);if(job?.status==='running')job.cancelled=true;return json(res,200,{ok:true});}
    if(route==='/health'&&method==='POST'){
      if(busy(c))throw fail('A discovery scan is running.',409);healthLocks.add(c);
      try{
        const state=await readState(c),record=await readSettings(c);if(!record)return json(res,200,{ok:true,topology:state.topology});
        const allowed=new Set([...record.settings.devices.map(d=>d.address),...expandScopes(record.settings.scopes)]);
        const targets=state.topology.nodes.filter(n=>n.origin!=='manual'&&allowed.has(n.address)),ips=targets.map(n=>n.address);
        const pings=pingMany?await pingMany(ips,{concurrency:8,timeoutSeconds:1}):new Map();let cursor=0;
        await Promise.all(Array.from({length:8},async()=>{while(cursor<targets.length){const n=targets[cursor++];n.reachability=pings.get(n.address)||await probe(n.address,record.settings.port,1500)?'reachable':'unreachable';n.reachabilityAt=new Date().toISOString();}}));
        await saveTopology(c,state.topology);return json(res,200,{ok:true,topology:state.topology});
      }finally{healthLocks.delete(c);}
    }
    if(route==='/impact'&&method==='GET'){
      const {topology}=await readState(c);return json(res,200,{ok:true,...impact(topology,await readRoot(c),{nodeId:url.searchParams.get('nodeId'),linkId:url.searchParams.get('linkId')})});
    }
    if(route==='/macs'&&method==='GET')return json(res,200,{ok:true,items:await macRecords(c)});
    if(route==='/macs'&&method==='POST'){
      const b=await readBody(req),mac=normalizeMac(b.mac),name=text(b.name);if(!name)throw fail('Name is required.');const typeId=text(b.deviceTypeId,100)||null;
      if(typeId&&!(await pool.query('SELECT id FROM device_types WHERE id=$1',[typeId])).rowCount)throw fail('Device type was not found.');
      const result=await pool.query(`INSERT INTO network_mac_registry(id,company_id,mac,name,device_type_id,owner,notes) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(company_id,mac) DO UPDATE SET name=excluded.name,device_type_id=excluded.device_type_id,owner=excluded.owner,notes=excluded.notes,updated_at=now() RETURNING id`,[crypto.randomUUID(),c,mac,name,typeId,text(b.owner),text(b.notes,1000)]);
      await audit(user,'network-map.mac.save','network_mac',result.rows[0].id,{companyId:c});return json(res,200,{ok:true,id:result.rows[0].id});
    }
    if(route==='/trace-ip'&&method==='GET'){
      const ip=lookupIp(url.searchParams.get('ip')),spaceId=text(url.searchParams.get('spaceId'),100);
      const rows=(await pool.query(`SELECT h.id,h.space_id AS "spaceId",h.name,h.mac,h.updated_at AS "recordUpdatedAt",
          s.name AS "spaceName",s.cidr,s.company_id AS "companyId",c.name AS "companyName",
          s.routing_domain_id AS "routingDomainId",d.name AS "routingDomainName"
        FROM hosts h JOIN address_spaces s ON s.id=h.space_id
        JOIN companies c ON c.id=s.company_id
        LEFT JOIN routing_domains d ON d.company_id=s.company_id AND d.id=s.routing_domain_id
        WHERE s.company_id=$1 AND h.ip=$2 AND ($3::text='' OR s.id=$3)
          AND ($4::boolean OR EXISTS (SELECT 1 FROM user_space_access a WHERE a.user_id=$5 AND a.space_id=s.id))
          AND h.deleted_at IS NULL AND s.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY h.space_id,h.id LIMIT 101`,[c,ip,spaceId,companyAccess,user?.id||''])).rows;
      if(spaceScope)return json(res,200,{ok:true,...traceSavedIp(emptyTopology(),ip,rows,''),matches:[],topologyAccess:false,
        note:'Only assigned address-space inventory is shared. Company topology and switch MAC observations are not authorized.'});
      const {topology}=await readState(c);
      return json(res,200,{ok:true,...traceSavedIp(topology,ip,rows,await readRoot(c))});
    }
    if(route==='/trace'&&method==='GET'){
      const mac=normalizeMac(url.searchParams.get('mac')),{topology}=await readState(c);
      return json(res,200,{ok:true,...traceMac(topology,mac,await readRoot(c)),vendor:await vendor(mac),record:(await macRecords(c)).find(m=>m.mac===mac)||null});
    }
    if(route==='/snapshots'&&method==='GET')return json(res,200,{ok:true,items:(await pool.query('SELECT id,created_at AS "createdAt",source FROM network_map_snapshots WHERE company_id=$1 ORDER BY created_at DESC LIMIT 20',[c])).rows});
    const download=route.match(/^\/snapshots\/([^/]+)\/download$/);
    if(download&&method==='GET'){
      if(!uuid.test(download[1]))throw fail('Invalid snapshot.',404);
      if(!(await pool.query('SELECT id FROM network_map_snapshots WHERE id=$1 AND company_id=$2',[download[1],c])).rowCount)throw fail('Snapshot not found.',404);
      let data;try{data=await fs.readFile(path.join(folder(c),download[1]+'.json'));}catch{throw fail('Snapshot file is unavailable.',404);}
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="network-map-${download[1]}.json"`,'Cache-Control':'no-store'});return res.end(data);
    }
    return json(res,404,{ok:false,error:'Network map endpoint not found.'});
  }};
}
