import test from 'node:test';
import assert from 'node:assert/strict';
import {savedPortEvidence,normalizePort} from '../public/ports.mjs';
import {routerosFixtureNode} from './routeros-fixture.mjs';

test('port evidence keeps endpoint orientation, parallel cables and VLAN identities',()=>{
  const topology={nodes:[{id:'a',ports:[{name:'GigabitEthernet1/0/1'},{name:'Gi1/0/2'}],macs:[
    {mac:'0011.2233.4455',port:'Gi1/0/1',vlan:'10'},
    {mac:'00:11:22:33:44:55',port:'GigabitEthernet1/0/1',vlan:'20'},
    {mac:'00:11:22:33:44:66',port:'Gi1/0/2',vlan:'10'},
    {mac:'invalid',port:'Gi1/0/1',vlan:'30'},
  ]},{id:'b',ports:[{name:'Gi1/0/1'}],macs:[{mac:'00:11:22:33:44:77',port:'Gi1/0/1'}]}],links:[
    {id:'forward',source:'a',sourcePort:'Gi1/0/1',target:'b',targetPort:'Gi2',state:'down'},
    {id:'reverse',source:'b',sourcePort:'Gi3',target:'a',targetPort:'GigabitEthernet1/0/1',origin:'manual'},
    {id:'other-port',source:'a',sourcePort:'Gi1/0/2',target:'b',targetPort:'Gi1/0/1'},
    {id:'other-device',source:'b',sourcePort:'Gi1/0/1',target:'c',targetPort:'Gi1/0/1'},
  ]};
  const before=structuredClone(topology),result=savedPortEvidence(topology,'a','Gi1/0/1');
  assert.deepEqual(result.links.map(l=>l.id),['forward','reverse']);
  assert.deepEqual(result.macs.map(m=>[m.vlan,m.traceMac]),[['10','00:11:22:33:44:55'],['20','00:11:22:33:44:55'],['30',null]]);
  assert.equal(result.links[0].state,'down');assert.equal(result.links[1].origin,'manual');
  assert.deepEqual(topology,before,'reading a port never rewrites saved evidence');
});

test('logical Cisco and RouterOS MAC rows never become physical member observations',()=>{
  const ros=routerosFixtureNode('2020-01-01T00:00:00Z');
  const topology={nodes:[ros,{id:'ios',ports:[{name:'Po2'},{name:'Gi1'}],macs:[{mac:'00:11:22:33:44:55',port:'Port-channel2',vlan:'20'}],bundles:[{name:'Po2',members:[{port:'Gi1'}]}]}],links:[
    {id:'ros-member',source:ros.id,sourcePort:'ether2',target:'ios',targetPort:'Gi1'},
  ]};
  assert.equal(savedPortEvidence(topology,ros.id,'ether2').macs.length,0);
  assert.equal(savedPortEvidence(topology,ros.id,'ether2').links.length,1);
  assert.equal(savedPortEvidence(topology,ros.id,'bond-lacp').macs.length,1);
  assert.equal(savedPortEvidence(topology,ros.id,'bond-lacp').links.length,0);
  assert.equal(savedPortEvidence(topology,'ios','Gi1').macs.length,0);
  assert.equal(savedPortEvidence(topology,'ios','Po2').macs.length,1);
});

test('missing device, unknown port and absent collection remain empty without inference',()=>{
  const topology={nodes:[{id:'a',ports:[{name:'Eth1/1'}]}],links:[{source:'a',sourcePort:'',target:'b',targetPort:''}]};
  for(const [id,port] of [['a',''],['a','Eth1/2'],['missing','Eth1/1'],['a','Eth1/1']]){
    assert.deepEqual(savedPortEvidence(topology,id,port),{links:[],macs:[]});
  }
});

test('shared port normalization preserves collector aliases and custom RouterOS names',()=>{
  for(const [input,expected] of [[' GigabitEthernet1/0/1 ','Gi1/0/1'],['Ethernet1/2','Eth1/2'],['Port-channel2','Po2'],['TenGigabitEthernet1/1','Te1/1'],['TwentyFiveGigE1/1','Twe1/1'],['FortyGigabitEthernet1/1','Fo1/1'],['HundredGigE1/1','Hu1/1'],['FastEthernet0/1','Fa0/1'],['bond backup','bond backup'],['ether2','ether2']])assert.equal(normalizePort(input),expected);
});
