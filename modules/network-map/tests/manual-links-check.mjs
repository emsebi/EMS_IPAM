import assert from 'node:assert/strict';
import {buildTopology,withBundleEvidence,traceMac,impact} from '../backend/model.mjs';

// A manual-only map starts without discovery, an IP address or connection settings.
export async function assertManualNodes({pool,call}) {
 const company='manual-node-co',other='manual-node-other';
 await pool.query("INSERT INTO companies(id,name) VALUES('manual-node-co','Manual devices'),('manual-node-other','Other devices')");
 const request=(method,route,body,user)=>call(method,route+'?companyId='+company,body,user);
 const first={revision:0,name:'Unmanaged switch',deviceKind:'unmanaged-switch',location:'Rack A',portNames:['Port 1','Port 2','SFP1']};
 await assert.rejects(request('POST','/manual-nodes',{...first,portNames:['Port 1','Port 1']}),e=>e.status===400);
 await assert.rejects(request('POST','/manual-nodes',{...first,portNames:['bad\nport']}),e=>e.status===400);
 for(const role of ['viewer','operator'])await assert.rejects(request('POST','/manual-nodes',first,{role}),e=>e.status===403);
 const created=(await request('POST','/manual-nodes',first)).body,id=created.id,route='/manual-nodes/'+id.slice(12);
 assert.match(id,/^manual-node:[0-9a-f-]{36}$/);
 const node=created.topology.nodes.find(n=>n.id===id);
 assert.equal(node.location,'Rack A');assert.equal(node.portNames.length,3);
 assert.equal(node.address,'');assert.equal(node.status,'unknown');assert.equal(node.collectedAt,null);
 assert.equal(created.topology.updatedAt,null);assert.equal(created.topology.manualRevision,1);
 const second=(await request('POST','/manual-nodes',{revision:1,name:'PC',deviceKind:'pc'})).body;
 const cable=(await request('POST','/manual-links',{revision:2,source:id,target:second.id,sourcePort:'Port 2',targetPort:'eth0',label:'Recorded cable'})).body;
 assert.equal(cable.topology.links[0].state,'unknown');assert.equal(cable.topology.links[0].observedAt,null);
 const layout={positions:{[id]:{x:100,y:180},[second.id]:{x:300,y:180}},background:''};
 await request('PUT','/layout',layout);
 const preserved=(await request('GET','/state')).body;
 for(const role of ['viewer','operator'])for(const method of ['PUT','DELETE'])await assert.rejects(request(method,route,{...first,revision:3},{role}),e=>e.status===403);
 await assert.rejects(request('PUT',route,{...first,revision:1,name:'Stale'}),e=>e.status===409);
 await assert.rejects(request('DELETE',route,{revision:1}),e=>e.status===409);
 await assert.rejects(call('PUT',route+'?companyId='+other,{...first,revision:0}),e=>e.status===404);
 assert.deepEqual((await request('GET','/state')).body,preserved);
 const edited=(await request('PUT',route,{...first,revision:3,name:'Renamed unmanaged',location:'Rack B',portNames:['Port 1','SFP1']})).body;
 assert.equal(edited.id,id);assert.equal(edited.topology.manualNodes[0].createdAt,node.createdAt);
 assert.deepEqual(edited.topology.links,cable.topology.links);
 assert.equal(edited.topology.manualNodes[0].location,'Rack B');assert.equal(edited.topology.manualNodes[0].portNames.length,2);
 assert.equal(edited.topology.links.length,1,'editing the port catalog must not remove recorded cables');
 assert.equal((await request('GET','/state')).body.topology.nodes.find(n=>n.id===id).name,'Renamed unmanaged');
 const deleted=(await request('DELETE',route,{revision:4})).body;
 assert.deepEqual(deleted.topology.nodes.map(n=>n.id),[second.id]);assert.deepEqual(deleted.topology.manualLinks,[]);
 assert.deepEqual((await request('GET','/state')).body.layout,layout);
 assert.equal((await request('GET','/settings')).body.hasPassword,false);
 assert.deepEqual((await call('GET','/state?companyId='+other)).body.topology.nodes,[]);
 // Reset clears only the active drawing; recreating a manual map needs no connection setup.
 const reset=(await request('POST','/reset',{confirm:true})).body;
 assert.deepEqual(reset.topology.manualNodes,[]);assert.deepEqual(reset.topology.nodes,[]);
 const recreated=(await request('POST','/manual-nodes',{...first,revision:reset.topology.manualRevision})).body;
 assert.equal(recreated.topology.nodes.length,1);assert.notEqual(recreated.id,id);
 assert.deepEqual((await request('GET','/snapshots')).body.items,[]);
 assert.equal((await request('GET','/settings')).body.hasPassword,false);
}

// The same behavioral contract runs on embedded PostgreSQL and native PostgreSQL.
export async function assertManualLinks({pool,call}) {
 const company='manual-co',other='manual-other';
 await pool.query("INSERT INTO companies(id,name) VALUES('manual-co','Manual fixture'),('manual-other','Other manual fixture')");
 const at='2020-01-01T00:00:00Z';
 const nodes=['a','b'].map((id,i)=>({id,name:id,address:`192.0.2.${10+i}`,status:'online',collectedAt:at,checkedAt:at,ports:[{name:'Gi1/0/7',status:'up'}],neighbors:[]}));
 const topology={nodes,links:[{id:'discovered',source:'a',target:'b',sourcePort:'Gi1',targetPort:'Gi1',state:'up',protocol:'LLDP',observedAt:at}],updatedAt:at};
 const layout={positions:{a:{x:40,y:80}},background:''};
 for(const c of [company,other])await pool.query('INSERT INTO network_map_state(company_id,topology,layout) VALUES($1,$2::jsonb,$3::jsonb)',[c,JSON.stringify(topology),JSON.stringify(layout)]);
 await pool.query("INSERT INTO network_map_settings(company_id,settings,password_ciphertext) VALUES('manual-co','{\"preserve\":true}','synthetic-ciphertext')");
 await pool.query("INSERT INTO network_map_host_keys(company_id,address,port,fingerprint) VALUES('manual-co','192.0.2.10',22,'synthetic-key')");
 await pool.query("INSERT INTO network_map_snapshots(id,company_id,created_by,snapshot) VALUES('00000000-0000-4000-8000-000000000071','manual-co','synthetic',$1::jsonb)",[JSON.stringify(topology)]);
 const request=(method,route,body,user)=>call(method,route+'?companyId='+company,body,user);
 const dbstate=async c=>(await pool.query('SELECT topology,layout FROM network_map_state WHERE company_id=$1',[c])).rows[0];
 const protectedRows=async()=>Object.fromEntries(await Promise.all(['network_map_settings','network_map_host_keys','network_map_snapshots','network_mac_registry'].map(async table=>[table,(await pool.query(`SELECT * FROM ${table} WHERE company_id=$1`,[company])).rows])));
 const preserved=await protectedRows(),beforeOther=await dbstate(other);
 const body={revision:0,source:'a',target:'b',sourcePort:'GigabitEthernet1/0/7',targetPort:'ether7',label:'Manual <cable>'};
 for(const role of ['viewer','operator'])await assert.rejects(request('POST','/manual-links',body,{role}),e=>e.status===403);
 for(const invalid of [{...body,revision:undefined},{...body,state:'up'},{...body,source:'foreign-node'},
   {...body,target:'a'},{...body,sourcePort:''},{...body,label:'x'.repeat(161)},{...body,sourcePort:'Gi\n1'}]){
  await assert.rejects(request('POST','/manual-links',invalid),e=>[400,404].includes(e.status));
 }
 assert.deepEqual(await dbstate(company),{topology,layout});
 const created=(await request('POST','/manual-links',body)).body,id=created.id,route='/manual-links/'+id.slice(7);
 assert.match(id,/^manual:[0-9a-f-]{36}$/);
 for(const role of ['viewer','operator'])for(const method of ['PUT','DELETE'])await assert.rejects(request(method,route,{...body,revision:1},{role}),e=>e.status===403);
 assert.equal(created.topology.manualRevision,1);
 let manual=created.topology.links.find(l=>l.id===id);
 assert.equal(manual.state,'unknown');assert.equal(manual.observedAt,null);assert.equal(manual.origin,'manual');
 assert.equal(manual.sourcePort,'Gi1/0/7');assert.equal(created.topology.updatedAt,at);
 // An assertion cannot create a forwarding path, hide an access-port candidate or certify redundancy.
 const manualOnly={...created.topology,links:[manual],nodes:[nodes[0],{...nodes[1],ports:[{name:'ether7',status:'up'}],macs:[{mac:'02:00:00:00:00:07',port:'ether7',vlan:'7'}]}]};
 assert.deepEqual(traceMac(manualOnly,'02:00:00:00:00:07','a'),traceMac({...manualOnly,links:[]},'02:00:00:00:00:07','a'));
 assert.deepEqual(impact(manualOnly,'a',{linkId:id}),impact({...manualOnly,links:[]},'a',{linkId:id}));

 assert.deepEqual((await dbstate(company)).layout,layout);
 assert.deepEqual((await dbstate(company)).topology.links,topology.links,'manual writes must not rewrite saved discovery evidence');
 await assert.rejects(request('PUT',route,{...body,revision:0,label:'stale'}),e=>e.status===409);
 await assert.rejects(request('DELETE',route,{revision:0}),e=>e.status===409);
 await assert.rejects(request('POST','/manual-links',{...body,revision:1,source:'b',target:'a',sourcePort:'ether7',targetPort:'Gi1/0/7'}),e=>e.status===409);
 await assert.rejects(request('POST','/manual-links',{...body,revision:1,sourcePort:'Gi1',targetPort:'Gi1'}),e=>e.status===409);
 await assert.rejects(call('PUT',route+'?companyId='+other,{...body,revision:0}),e=>e.status===404);
 await assert.rejects(call('DELETE',route+'?companyId='+other,{revision:0}),e=>e.status===404);
 const edited=(await request('PUT',route,{...body,revision:1,label:'Renamed'})).body;
 assert.equal(edited.topology.manualRevision,2);assert.equal(edited.topology.manualLinks[0].createdAt,manual.createdAt);
 assert.equal(edited.topology.manualLinks[0].label,'Renamed');
 const saved=await dbstate(company);
 // Contradictory saved discovery is shown for review without mutating either record.
 const conflicting={...saved.topology,links:[{...topology.links[0],sourcePort:'Gi1/0/7'}]};
 await pool.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',[company,JSON.stringify(conflicting)]);
 const comparison=(await request('GET','/state')).body.topology.manualLinkChecks;
 assert.deepEqual(comparison,[{manualId:id,matchingLinkIds:[],conflictingLinkIds:['discovered'],missingNodeIds:[]}]);
 assert.deepEqual((await dbstate(company)).topology,conflicting,'comparison must be read-only');
 assert.deepEqual((await call('GET','/state?companyId='+other)).body.topology.manualLinkChecks||[],[]);
 for(const role of ['viewer','operator'])await assert.rejects(request('GET','/state',null,{role}),e=>e.status===403);
 await pool.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',[company,JSON.stringify(saved.topology)]);
 // An endpoint absent from a new collection does not erase the manual record.
 const absent=buildTopology([nodes[0]],saved.topology);
 assert.equal(absent.manualLinks[0].id,id);assert.ok(!absent.links.some(l=>l.id===id));
 const returned=buildTopology(nodes,absent);
 assert.equal(returned.links.find(l=>l.id===id).state,'unknown');
 assert.equal(returned.manualLinks[0].createdAt,manual.createdAt);assert.equal(returned.manualRevision,2);
 // Matching discovery renders one cable but preserves separate provenance/IDs.
 const discovered=buildTopology([{...nodes[0],neighbors:[{address:nodes[1].address,localPort:'Gi1/0/7',remotePort:'ether7',protocol:'LLDP'}]},nodes[1]],returned);
 assert.equal(discovered.links.filter(l=>l.sourcePort==='Gi1/0/7').length,1);
 assert.deepEqual(discovered.links.find(l=>l.sourcePort==='Gi1/0/7').manualRecordIds,[id]);
 assert.equal(discovered.manualLinks[0].origin,'manual');assert.equal(discovered.manualLinks[0].observedAt,null);
 assert.deepEqual(withBundleEvidence(withBundleEvidence(discovered)),withBundleEvidence(discovered));
 await pool.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',[company,JSON.stringify(discovered)]);
 // Editing an annotated manual record must not overwrite matching LLDP evidence.
 const update=(await request('PUT',route,{...body,revision:2,label:'After discovery'})).body;
 assert.equal(update.topology.manualRevision,3);assert.equal(update.topology.manualLinks[0].label,'After discovery');
 const snap=(await request('GET','/state')).body;
 assert.equal(snap.topology.manualLinks[0].id,id);
 await assert.rejects(request('DELETE',route,{revision:3,confirm:true}),e=>e.status===400);
 const deleted=(await request('DELETE',route,{revision:3})).body;
 assert.equal(deleted.topology.manualRevision,4);assert.deepEqual(deleted.topology.manualLinks,[]);
 assert.ok(deleted.topology.links.some(l=>l.protocol==='LLDP'));assert.ok(deleted.topology.links.every(l=>!l.manualRecordIds));
 await assert.rejects(request('DELETE',route,{revision:4}),e=>e.status===404);
 const next=(await request('POST','/manual-links',{...body,revision:4,sourcePort:'Gi8',targetPort:'ether8'})).body;
 const reset=(await request('POST','/reset',{confirm:true})).body;
 assert.deepEqual(reset.topology.nodes,[]);assert.deepEqual(reset.topology.links,[]);assert.deepEqual(reset.topology.manualLinks,[]);
 assert.equal(reset.topology.manualRevision,next.topology.manualRevision+1);
 await assert.rejects(request('POST','/manual-links',{...body,revision:0}),e=>e.status===409);
 assert.deepEqual(await protectedRows(),preserved);assert.deepEqual(await dbstate(other),beforeOther);
}
