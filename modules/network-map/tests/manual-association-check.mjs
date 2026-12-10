import assert from 'node:assert/strict';

// Shared by the embedded and native PostgreSQL suites; no collection is invoked.
export async function assertManualAssociations({pool,call}) {
  const company='association-co',other='association-other',at='2020-01-01T00:00:00Z';
  await pool.query("INSERT INTO companies(id,name) VALUES('association-co','Association fixture'),('association-other','Other association fixture')");
  const node=id=>({id,name:'Equal name',address:'192.0.2.1',serial:'SERIAL-'+id,collectedAt:at,status:'online',ports:[]});
  const topology={nodes:[node('a'),node('b'),{...node('peer:unknown'),collectedAt:null}],links:[{id:'observed',source:'a',target:'b',sourcePort:'Gi1',targetPort:'ether1',protocol:'LLDP',state:'up',observedAt:at}],updatedAt:at};
  const layout={positions:{a:{x:80,y:100}},background:''};
  await pool.query('INSERT INTO network_map_state(company_id,topology,layout) VALUES($1,$2::jsonb,$3::jsonb)',[company,JSON.stringify(topology),JSON.stringify(layout)]);
  await pool.query('INSERT INTO network_map_state(company_id,topology) VALUES($1,$2::jsonb)',[other,JSON.stringify({nodes:[node('foreign')],links:[]})]);
  await pool.query('INSERT INTO network_map_snapshots(id,company_id,created_by,snapshot) VALUES($1,$2,$3,$4::jsonb)',['00000000-0000-4000-8000-000000000075',company,'synthetic',JSON.stringify(topology)]);
  const request=(method,route,body,user)=>call(method,route+'?companyId='+company,body,user);
  const raw=async c=>(await pool.query('SELECT topology,layout FROM network_map_state WHERE company_id=$1',[c])).rows[0];
  const beforeOther=await raw(other),snapshots=(await request('GET','/snapshots')).body,settings=(await request('GET','/settings')).body;
  const body={name:'Documented switch',deviceKind:'switch',portNames:['Gi1'],revision:0};
  for(const discoveredNodeId of ['foreign','missing','peer:unknown'])await assert.rejects(request('POST','/manual-nodes',{...body,discoveredNodeId}),e=>e.status===404);
  for(const role of ['viewer','operator'])await assert.rejects(request('POST','/manual-nodes',{...body,discoveredNodeId:'a'},{role}),e=>e.status===403);
  const manual=(await request('POST','/manual-nodes',body)).body,id=manual.id,route='/manual-nodes/'+id.slice(12);
  await request('POST','/manual-links',{revision:1,source:id,target:'b',sourcePort:'Gi1',targetPort:'ether1'});
  const before=await raw(company);
  assert.deepEqual((await request('GET','/state')).body.topology.manualLinkChecks[0].matchingLinkIds,[]);
  const associated=(await request('PUT',route,{...body,revision:2,discoveredNodeId:'a',reviewedSerial:'SERIAL-a'})).body;
  const manualNode=associated.topology.manualNodes[0];
  assert.equal(manualNode.discoveredNodeId,'a');assert.equal(manualNode.associationSerial,'SERIAL-a');assert.ok(manualNode.associationUpdatedAt);
  assert.equal(manualNode.createdAt,manual.topology.manualNodes[0].createdAt);
  assert.deepEqual(associated.topology.manualLinkChecks[0].matchingLinkIds,['observed']);
  assert.equal(associated.topology.links.length,2);assert.equal(associated.topology.nodes.length,4);
  assert.equal(associated.topology.nodes.find(n=>n.id===id).collectedAt,null);
  for(const role of ['viewer','operator'])await assert.rejects(request('PUT',route,{...body,revision:3,discoveredNodeId:''},{role}),e=>e.status===403);
  await assert.rejects(request('PUT',route,{...body,revision:2,discoveredNodeId:''}),e=>e.status===409);
  await assert.rejects(request('POST','/manual-nodes',{...body,revision:3,discoveredNodeId:'a'}),e=>e.status===409);
  await assert.rejects(request('PUT',route,{...body,revision:3,discoveredNodeId:'foreign'}),e=>e.status===404);
  // An old client omitting the new field must preserve the explicit association.
  const edited=(await request('PUT',route,{...body,revision:3,name:'Preserved association'})).body;
  assert.equal(edited.topology.manualNodes[0].discoveredNodeId,'a');
  assert.equal(edited.topology.manualNodes[0].associationUpdatedAt,manualNode.associationUpdatedAt);
  let saved=await raw(company);
  assert.deepEqual(saved.layout,before.layout);assert.deepEqual(saved.topology.nodes,before.topology.nodes);
  assert.deepEqual(saved.topology.links,before.topology.links);assert.deepEqual(saved.topology.manualLinks,before.topology.manualLinks);
  assert.equal(saved.topology.updatedAt,at);
  // Same saved ID/address with new hardware must not inherit the previous serial review.
  const replaceSerial=async serial=>{
    const current=(await raw(company)).topology;
    await pool.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',[company,JSON.stringify({...current,nodes:current.nodes.map(n=>n.id==='a'?{...n,serial}:n)})]);
  };
  await replaceSerial('SERIAL-replacement');
  let changed=(await request('GET','/state')).body.topology;
  assert.equal(changed.associationChecks[0].status,'serial-changed');
  assert.deepEqual(changed.manualLinkChecks[0].matchingLinkIds,[]);assert.deepEqual(changed.manualLinkChecks[0].conflictingLinkIds,[]);
  const oldClient=(await request('PUT',route,{...body,revision:4})).body;
  assert.equal(oldClient.topology.manualNodes[0].associationSerial,'SERIAL-a');
  assert.equal(oldClient.topology.associationChecks[0].status,'serial-changed');
  await assert.rejects(request('PUT',route,{...body,revision:5,reviewedSerial:'SERIAL-a'}),e=>e.status===409);
  await assert.rejects(request('PUT',route,{...body,revision:5,associationSerial:'SERIAL-replacement'}),e=>e.status===400);
  for(const reviewedSerial of [null,12,{},'', 'unknown'])await assert.rejects(request('PUT',route,{...body,revision:5,reviewedSerial}),e=>[400,409].includes(e.status));
  const reviewed=(await request('PUT',route,{...body,revision:5,reviewedSerial:'SERIAL-replacement'})).body;
  assert.equal(reviewed.topology.manualNodes[0].associationSerial,'SERIAL-replacement');
  assert.deepEqual(reviewed.topology.manualLinkChecks[0].matchingLinkIds,['observed']);
  await replaceSerial('');
  assert.equal((await request('GET','/state')).body.topology.associationChecks[0].status,'serial-unavailable');
  await assert.rejects(request('PUT',route,{...body,revision:6,reviewedSerial:'SERIAL-replacement'}),e=>e.status===409);
  await replaceSerial('SERIAL-replacement');
  saved=await raw(company);
  // Legacy associations require explicit review; unrelated old-client edits cannot approve them.
  delete saved.topology.manualNodes[0].associationSerial;
  await pool.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',[company,JSON.stringify(saved.topology)]);
  assert.equal((await request('GET','/state')).body.topology.associationChecks[0].status,'unreviewed');
  await request('PUT',route,{...body,revision:6,reviewedSerial:'SERIAL-replacement'});
  saved=await raw(company);
  // Missing discovery keeps the reference but cannot claim a conflicting or matching cable.
  const absent={...saved.topology,nodes:saved.topology.nodes.filter(n=>n.id!=='a'),links:[]};
  await pool.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',[company,JSON.stringify(absent)]);
  const missing=(await request('GET','/state')).body.topology;
  assert.deepEqual(missing.manualLinkChecks[0].unavailableAssociationIds,['a']);
  const retained=(await request('PUT',route,{...body,revision:7,discoveredNodeId:'a'})).body;
  assert.equal(retained.topology.manualNodes[0].discoveredNodeId,'a');
  const removed=(await request('PUT',route,{...body,revision:8,discoveredNodeId:''})).body;
  assert.equal(removed.topology.manualNodes[0].discoveredNodeId,'');assert.equal(removed.topology.manualNodes[0].associationSerial,undefined);
  assert.deepEqual(removed.topology.manualLinks,before.topology.manualLinks);
  assert.deepEqual((await raw(company)).layout,layout);
  assert.deepEqual(await raw(other),beforeOther);
  assert.deepEqual((await request('GET','/snapshots')).body,snapshots);
  assert.deepEqual((await request('GET','/settings')).body,settings);
}
