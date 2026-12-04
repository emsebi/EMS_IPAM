// Test harness only. Production always uses PostgreSQL through pg.
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buildTopology} from '../../../modules/network-map/backend/model.mjs';
import {bundleFixtureNodes} from '../../../modules/network-map/tests/bundle-fixture.mjs';
import {routerosFixtureNode} from '../../../modules/network-map/tests/routeros-fixture.mjs';
const db=new PGlite();
const query=async(sql,params)=>{
  const result=params?.length ? await db.query(sql,params) : (await db.exec(sql)).at(-1);
  return { ...result, rows: result?.rows||[], rowCount: result?.rowCount ?? result?.affectedRows ?? result?.rows?.length ?? 0 };
};
pg.Pool=class {
  query=query;
  async connect(){return {query,release(){}};}
  async end(){await db.close();}
};
process.env.PGHOST='embedded-test-only';
process.env.EMS_ADMIN_USERNAME='test-admin';
process.env.EMS_ADMIN_PASSWORD='Test-Password-01';
process.env.BACKUP_DIR=await fs.mkdtemp(path.join(os.tmpdir(),'ems-test-backups-'));
process.env.EMS_MODULES_DIR=path.resolve(import.meta.dirname,'../../../modules');
process.env.PORT=process.env.EMS_TEST_PORT||'18190';
await import('../../server/main.mjs');
await db.exec(`UPDATE app_settings SET value='{"enabled":false}'::jsonb WHERE key='backup';
INSERT INTO companies(id,name) VALUES('test-co','Test Company');
INSERT INTO routing_domains(company_id,name) VALUES('test-co','Fixture voice / Default');
INSERT INTO address_spaces(id,company_id,name,cidr) VALUES('test-space','test-co','Test LAN','192.0.2.0/24');
INSERT INTO hosts(id,space_id,ip,name,type,radio_mode,ssid) VALUES
 ('ap1','test-space','192.0.2.10','AP One','Radio','ap','Office'),
 ('ap2','test-space','192.0.2.20','AP Two','Radio','ap','Warehouse'),
 ('ap3','test-space','192.0.2.30','AP Three','Radio','ap','Remote');
INSERT INTO hosts(id,space_id,ip,name,type,radio_mode,radio_parent_host_id,ssid) VALUES
 ('st1','test-space','192.0.2.11','Station One','Radio','station','ap1','Office'),
 ('st2','test-space','192.0.2.21','Station Two','Radio','station','ap2','Warehouse'),
 ('st3','test-space','192.0.2.31','Station Three','Radio','station','ap3','Remote');`);

const bundleMap=buildTopology([...bundleFixtureNodes(),routerosFixtureNode()]);
bundleMap.nodes.forEach(n=>{n.serial='FIXTURE-'+n.id;});
// Simulate a pre-fix saved map. GET /state must correct derived LAG states without a scan/write.
bundleMap.links.forEach(l=>{l.state='up';delete l.sourceEvidence;delete l.targetEvidence;});
await db.query('INSERT INTO network_map_state(company_id,topology) VALUES($1,$2::jsonb)', ['test-co',JSON.stringify({
 nodes:[{id:'192.0.2.10',address:'192.0.2.10',name:'Saved fixture switch',platform:'cisco',status:'online',collectedAt:'2020-01-01T00:00:00Z',
  ports:[{name:'Gi1',status:'up',mode:'access',vlan:'10'},{name:'Gi2',status:'up',mode:'access',vlan:'20'}],
  macs:[{mac:'02:00:00:00:00:60',port:'Gi1',vlan:'10'},{mac:'02:00:00:00:00:61',port:'Gi2',vlan:'20'}]},
 {id:'192.0.2.12',address:'192.0.2.12',name:'Disconnected fixture switch',platform:'cisco',status:'online',collectedAt:'2020-01-01T00:00:00Z',
  ports:[{name:'Gi9',status:'up',mode:'access',vlan:'30'}],macs:[{mac:'02:00:00:00:00:62',port:'Gi9',vlan:'30'}]},...bundleMap.nodes],links:bundleMap.links,updatedAt:'2020-01-01T00:00:00Z'
})]);
if (process.send) {
  // Only test-local saved discovery is changed. No public test endpoint or collector.
  process.on('message', async message => {
    if(message?.type!=='fixture-map-serial')return;
    try {
      if(!bundleMap.nodes.some(n=>n.id===message.id)||typeof message.serial!=='string'||message.serial.length>160)throw new Error('Invalid serial fixture');
      const {topology}=(await db.query('SELECT topology FROM network_map_state WHERE company_id=$1',['test-co'])).rows[0];
      const nodes=topology.nodes.map(n=>n.id===message.id?{...n,serial:message.serial}:n);
      await db.query('UPDATE network_map_state SET topology=$2::jsonb WHERE company_id=$1',['test-co',JSON.stringify({...topology,nodes})]);
      process.send({type:'fixture-map-serial',ok:true});
    } catch(error) { process.send({type:'fixture-map-serial',ok:false,error:error.message}); }
  });
  const rehearseDomain = async message => {
    if (message !== 'rehearse-domain-cidr') return;
    process.off('message', rehearseDomain);
    try {
      await db.exec(`ALTER TABLE address_spaces
        DROP CONSTRAINT address_spaces_company_id_cidr_key`);
      process.send({ ok: true });
    } catch (error) {
      process.send({ ok: false, error: error.message });
    }
  };
  process.on('message', rehearseDomain);
}
console.log('TEST_FIXTURES_READY');
