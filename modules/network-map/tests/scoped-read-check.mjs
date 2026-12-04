import assert from 'node:assert/strict';

// The same authorization matrix runs against PGlite and native PostgreSQL.
// Fixtures are synthetic; every allowed request reads already-saved evidence.
export async function assertScopedMapReads({pool,call}) {
  const company='map-scope-branch',parent='map-scope-parent',other='map-scope-other',archived='map-scope-archived';
  await pool.query(`INSERT INTO companies(id,name,notes) VALUES
    ('map-scope-parent','Scope parent','Private directory note'),
    ('map-scope-other','Scope other','Other private note'),
    ('map-scope-archived','Scope archived','Archived private note')`);
  await pool.query('INSERT INTO companies(id,name,parent_company_id,kind) VALUES($1,$2,$3,$4)',[company,'Scope branch',parent,'branch']);
  await pool.query('UPDATE companies SET deleted_at=now() WHERE id=$1',[archived]);
  await pool.query('INSERT INTO address_spaces(id,company_id,name,cidr) VALUES($1,$2,$3,$4)',['map-scope-space',company,'Scoped LAN','198.51.100.0/24']);
  await pool.query('INSERT INTO hosts(id,space_id,ip,mac,name) VALUES($1,$2,$3,$4,$5)',['map-scope-host','map-scope-space','198.51.100.20','00:11:22:33:44:55','Saved endpoint']);
  const voice=(await pool.query('INSERT INTO routing_domains(company_id,name) VALUES($1,$2) RETURNING id',[company,'Voice <fixture>'])).rows[0];
  await pool.query('INSERT INTO address_spaces(id,company_id,name,cidr,routing_domain_id) VALUES($1,$2,$3,$4,$5)',['map-scope-voice',company,'Scoped LAN','198.51.100.0/25',voice.id]);
  await pool.query('INSERT INTO hosts(id,space_id,ip,mac,name) VALUES($1,$2,$3,$4,$5)',['map-scope-voice-host','map-scope-voice','198.51.100.20','00:11:22:33:44:55','Same IP and MAC']);
  await pool.query('INSERT INTO address_spaces(id,company_id,name,cidr) VALUES($1,$2,$3,$4)',['map-scope-foreign',other,'Foreign LAN private label','198.51.100.0/24']);
  await pool.query('INSERT INTO hosts(id,space_id,ip,mac) VALUES($1,$2,$3,$4)',['map-scope-foreign-host','map-scope-foreign','198.51.100.20','00:11:22:33:44:55']);
  const at='2020-01-01T00:00:00Z';
  const topology={nodes:[{id:'scope-core',name:'Scope core',address:'198.51.100.1',ports:[{name:'Gi1',status:'up',mode:'access'}],macs:[{mac:'00:11:22:33:44:55',port:'Gi1',vlan:'10'}],status:'online',collectedAt:at}],links:[],updatedAt:at};
  const layout={positions:{'scope-core':{x:200,y:300}},background:''};
  for(const c of [company,parent,other,archived])await pool.query('INSERT INTO network_map_state(company_id,topology,layout) VALUES($1,$2::jsonb,$3::jsonb)',[c,JSON.stringify(topology),JSON.stringify(layout)]);
  await pool.query('INSERT INTO network_map_settings(company_id,settings,password_ciphertext) VALUES($1,$2::jsonb,$3)',[company,JSON.stringify({rootId:'scope-core',username:'private-ssh-account',devices:[{address:'198.51.100.1'}]}),'private-ciphertext']);
  const snapshotId='00000000-0000-4000-8000-000000000088';
  await pool.query('INSERT INTO network_map_snapshots(id,company_id,created_by,snapshot) VALUES($1,$2,$3,$4::jsonb)',[snapshotId,company,'synthetic',JSON.stringify(topology)]);
  const users={};
  for(const [id,role] of [['reader','viewer'],['support','support'],['helpdesk','helpdesk'],['branch','branch'],['space','viewer'],['parent','viewer'],['no-module','viewer'],['no-company','viewer']]){
    users[id]={id:'map-scope-'+id,role};
    await pool.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$1,$2,$3)',[users[id].id,'synthetic-not-for-login',role]);
    if(id!=='no-module')await pool.query('INSERT INTO user_module_access(user_id,module_id) VALUES($1,$2)',[users[id].id,'network-map']);
    if(!['space','no-company'].includes(id))await pool.query('INSERT INTO user_company_access(user_id,company_id) VALUES($1,$2)',[users[id].id,id==='parent'?parent:company]);
  }
  await pool.query('INSERT INTO user_space_access(user_id,space_id) VALUES($1,$2)',[users.space.id,'map-scope-space']);
  await pool.query('INSERT INTO user_company_access(user_id,company_id) VALUES($1,$2)',[users.reader.id,archived]);
  const request=(user,route,method='GET',body,c=company)=>call(method,route+(route.includes('?')?'&':'?')+'companyId='+c,body,user);
  const denied=promise=>assert.rejects(promise,error=>error.status===403);
  const raw=async()=>{
    const result={};
    for(const table of ['network_map_state','network_map_settings','network_map_snapshots','network_mac_registry','network_map_host_keys'])result[table]=(await pool.query(`SELECT * FROM ${table} ORDER BY company_id`)).rows;
    return result;
  };
  const before=await raw();
  const reads=['/state','/macs','/trace?mac=00:11:22:33:44:55','/trace-ip?ip=198.51.100.20','/impact?nodeId=scope-core'];
  const forbidden=[['GET','/settings'],['GET','/snapshots'],['GET','/snapshots/'+snapshotId+'/download'],['GET','/unknown'],['POST','/scan'],['POST','/health'],['POST','/cancel'],['POST','/reset'],['PUT','/layout'],['PUT','/settings'],['POST','/macs'],['POST','/manual-nodes'],['PUT','/manual-nodes/'+snapshotId],['DELETE','/manual-nodes/'+snapshotId],['POST','/manual-links'],['PUT','/manual-links/'+snapshotId],['DELETE','/manual-links/'+snapshotId]];
  for(const key of ['reader','support','helpdesk','branch']){
    const user=users[key],access=(await request(user,'/companies')).body;
    assert.deepEqual(access.items,[{id:company,name:'Scope branch',kind:'branch'}]);
    assert.deepEqual(access.capabilities,{view:true,edit:false});
    for(const route of reads){
      const {status,body}=await request(user,route);assert.equal(status,200);
      assert.doesNotMatch(JSON.stringify(body),/private-ssh-account|private-ciphertext|password|archivePath|Scope other|Private directory|Foreign LAN private label/);
    }
    const state=(await request(user,'/state')).body;
    assert.equal(state.rootId,'scope-core');assert.equal(state.job,null);assert.deepEqual(state.layout,layout);
    assert.deepEqual(state.capabilities,{view:true,edit:false});
    assert.equal((await request(user,'/trace?mac=00:11:22:33:44:55')).body.observations[0].nodeId,'scope-core');
    const ip=(await request(user,'/trace-ip?ip=198.51.100.20')).body;
    assert.equal(ip.resolution,'ambiguous','equal MACs must not collapse different inventory scopes');
    assert.equal(ip.records.length,2);assert.equal(ip.matches.length,1);
    assert.deepEqual(ip.records.map(r=>[r.companyId,r.companyName,r.spaceId,r.spaceName,r.cidr,r.routingDomainName]),[
      [company,'Scope branch','map-scope-space','Scoped LAN','198.51.100.0/24','Default'],
      [company,'Scope branch','map-scope-voice','Scoped LAN','198.51.100.0/25','Voice <fixture>']]);
    assert.equal(ip.records[1].routingDomainId,voice.id);
    assert.notEqual(ip.records[0].routingDomainId,voice.id);
    assert.ok(ip.records.every(r=>r.observedAt===null&&r.source==='ipam-inventory'&&r.recordUpdatedAt));
    const filtered=(await request(user,'/trace-ip?ip=198.51.100.20&spaceId=map-scope-voice')).body;
    assert.equal(filtered.resolution,'inventory-match');assert.equal(filtered.records[0].spaceId,'map-scope-voice');
    assert.deepEqual((await request(user,'/trace-ip?ip=198.51.100.20&spaceId=map-scope-foreign')).body.records,[]);
    for(const route of reads)for(const c of [parent,other,archived,'nonexistent'])await denied(request(user,route,'GET',undefined,c));
    for(const [method,route] of forbidden)await denied(request(user,route,method,{confirm:true,revision:0}));
  }
  for(const key of ['space','no-company','no-module','parent']){
    for(const route of reads)await denied(request(users[key],route));
    if(key==='no-module')await denied(request(users[key],'/companies'));
    else assert.deepEqual((await request(users[key],'/companies')).body.items,key==='parent'?[{id:parent,name:'Scope parent',kind:'company'}]:[]);
  }
  await denied(request(null,'/state'));
  // Grants are checked on each request, not cached in a tab or a session.
  await pool.query('DELETE FROM user_company_access WHERE user_id=$1 AND company_id=$2',[users.reader.id,company]);
  assert.deepEqual((await request(users.reader,'/companies')).body.items,[]);
  for(const route of reads)await denied(request(users.reader,route));
  await pool.query('DELETE FROM user_module_access WHERE user_id=$1',[users.support.id]);
  await denied(request(users.support,'/companies'));await denied(request(users.support,'/state'));
  // Existing admin rights remain available; read requests never mutate saved data.
  assert.equal((await request({role:'admin'},'/state')).body.capabilities.edit,true);
  assert.equal((await request({role:'admin'},'/settings')).body.settings.username,'private-ssh-account');
  assert.deepEqual(await raw(),before);
}
