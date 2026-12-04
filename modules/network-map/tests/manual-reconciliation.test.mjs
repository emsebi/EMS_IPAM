import test from 'node:test';
import assert from 'node:assert/strict';
import {withManualLinks,withBundleEvidence,impact,traceMac} from '../backend/model.mjs';

const node=id=>({id,name:'Same name',address:'192.0.2.1',serial:'SERIAL-'+id,ports:[]});
const cable=(id,source,sourcePort,target,targetPort,extra={})=>({id,source,sourcePort,target,targetPort,...extra});
const map=(links,manualLinks,nodes=['a','b','c'].map(node))=>({nodes,links,manualLinks,manualRevision:7,updatedAt:'2020-01-01T00:00:00Z'});
const check=(topology,id)=>topology.manualLinkChecks.find(c=>c.manualId===id);

test('exact reversed aliases match, while a different saved peer on that port remains a review item',()=>{
  const topology=map([
    cable('match','b','ether1','a','GigabitEthernet1/0/1',{protocol:'LLDP',confidence:'stale',state:'unknown',observedAt:'2020-01-01T00:00:00Z'}),
    cable('different','a','Gi1/0/1','c','ether2',{protocol:'CDP',state:'down'}),
  ],[cable('manual:1','a','Gi1/0/1','b','ether1',{origin:'manual'})]);
  const before=structuredClone(topology),result=withManualLinks(topology);
  assert.deepEqual(check(result,'manual:1'),{manualId:'manual:1',matchingLinkIds:['match'],conflictingLinkIds:['different'],missingNodeIds:[]});
  assert.equal(result.links.length,2,'matching record stays separate in storage, not duplicated in the drawing');
  assert.equal(result.links[0].confidence,'stale');assert.equal(result.links[1].state,'down');
  assert.deepEqual(result.manualLinks,before.manualLinks);assert.deepEqual(topology,before);
  assert.deepEqual(withManualLinks(result),result);assert.equal(result.manualRevision,7);
});

test('two manual records sharing a port report reciprocal mismatches without certifying a path',()=>{
  const topology=map([], [cable('manual:1','a','Gi1','b','ether1'),cable('manual:2','c','ether2','a','Gi1')]);
  const result=withManualLinks(topology);
  assert.deepEqual(check(result,'manual:1').conflictingLinkIds,['manual:2']);
  assert.deepEqual(check(result,'manual:2').conflictingLinkIds,['manual:1']);
  assert.ok(result.links.every(l=>l.state==='unknown'&&l.observedAt===null&&l.origin==='manual'));
  assert.deepEqual(impact(result,'a'),impact({...result,links:[]},'a'));
  assert.deepEqual(traceMac(result,'02:00:00:00:00:01','a'),traceMac({...result,links:[]},'02:00:00:00:00:01','a'));
});

test('partial port observations do not invent mismatches; known different peers still count',()=>{
  const manual=cable('manual:1','a','Gi1','b','ether1');
  for(const port of ['',null,'?','unknown','—','-']){
    const result=withManualLinks(map([cable('partial','b',port,'a','Gi1')],[manual]));
    assert.deepEqual(check(result,manual.id).conflictingLinkIds,[]);
    assert.deepEqual(check(result,manual.id).matchingLinkIds,[]);
  }
  assert.deepEqual(check(withManualLinks(map([cable('different','a','Gi1','c','?')],[manual])),manual.id).conflictingLinkIds,['different']);
  assert.deepEqual(check(withManualLinks(map([cable('different-port','a','Gi1','b','ether2')],[manual])),manual.id).conflictingLinkIds,['different-port']);
});

test('same name/IP, parallel cables and bundle-member guesses cannot reconcile independent IDs or ports',()=>{
  const result=withManualLinks(map([
    cable('other-id','c','Gi1','b','ether9'),cable('parallel','a','Gi2','b','ether2'),
    cable('bundle','a','Po1','b','bond1'),
  ],[cable('manual:1','a','Gi1','b','ether1')]));
  assert.deepEqual(check(result,'manual:1').conflictingLinkIds,[]);
  assert.deepEqual(check(result,'manual:1').matchingLinkIds,[]);
  assert.equal(result.links.length,4);
});

test('missing endpoints retain records and stale comparison IDs are recomputed after reload or removal',()=>{
  const topology=map([cable('old','a','Gi1','b','ether2')],[cable('manual:1','a','Gi1','missing','ether1')]);
  const absent=withBundleEvidence(topology);
  assert.deepEqual(check(absent,'manual:1').missingNodeIds,['missing']);
  assert.deepEqual(check(absent,'manual:1').conflictingLinkIds,['old']);
  assert.equal(absent.links.length,1);
  const returned=withBundleEvidence({...absent,nodes:[...absent.nodes,node('missing')],links:[]});
  assert.deepEqual(check(returned,'manual:1'),{manualId:'manual:1',matchingLinkIds:[],conflictingLinkIds:[],missingNodeIds:[]});
  assert.equal(returned.links.length,1);assert.equal(returned.links[0].state,'unknown');
  assert.deepEqual(withBundleEvidence(returned),returned);
  assert.deepEqual(withBundleEvidence({...returned,manualLinks:[]}).manualLinkChecks,[]);
});

test('explicit associations reconcile port evidence without merging records or creating forwarding paths',()=>{
  const manualNodes=['a','b'].map(id=>({...node('manual-node:'+id),origin:'manual',discoveredNodeId:id,associationSerial:'SERIAL-'+id}));
  const topology={...map([cable('observed','a','Gi1','b','ether1',{state:'up',protocol:'LLDP',observedAt:'2020-01-01T00:00:00Z'})],
    [cable('manual:1',manualNodes[0].id,'GigabitEthernet1',manualNodes[1].id,'ether1',{origin:'manual'})],
    ['a','b'].map(id=>({...node(id),collectedAt:'2020-01-01T00:00:00Z'}))),manualNodes};
  const before=structuredClone(topology),result=withBundleEvidence(topology);
  assert.deepEqual(check(result,'manual:1').matchingLinkIds,['observed']);
  assert.deepEqual(check(result,'manual:1').conflictingLinkIds,[]);
  assert.equal(result.nodes.length,4);assert.equal(result.links.length,2,'association must not hide either documentation record');
  assert.deepEqual(result.links[0],topology.links[0]);assert.equal(result.links[1].source,manualNodes[0].id);
  assert.equal(result.links[1].state,'unknown');assert.equal(result.links[1].observedAt,null);
  assert.deepEqual(result.manualNodes,manualNodes);assert.deepEqual(topology,before);
  assert.deepEqual(withBundleEvidence(result),result);
  const without={...result,manualNodes:manualNodes.map(({discoveredNodeId,...n})=>n)};
  assert.deepEqual(impact(result,'a'),impact(without,'a'));
  assert.deepEqual(traceMac(result,'02:00:00:00:00:01','a'),traceMac(without,'02:00:00:00:00:01','a'));
  const mismatch=withBundleEvidence({...topology,links:[{...topology.links[0],targetPort:'ether2'}]});
  assert.deepEqual(check(mismatch,'manual:1').conflictingLinkIds,['observed']);
  assert.deepEqual(check(withBundleEvidence(without),'manual:1').matchingLinkIds,[]);
});

test('absent or ambiguous associated identities suspend comparison without guessing a same-address replacement',()=>{
  const manualNodes=[{...node('manual-node:a'),origin:'manual',discoveredNodeId:'old',associationSerial:'SERIAL-old'}];
  const topology={...map([cable('new','new','Gi1','b','ether1')],
    [cable('manual:1','manual-node:a','Gi1','b','ether1')],['new','b'].map(id=>({...node(id),collectedAt:'2020-01-01T00:00:00Z'}))),manualNodes};
  const absent=withBundleEvidence(topology),review=check(absent,'manual:1');
  assert.deepEqual(review.unavailableAssociationIds,['old']);assert.deepEqual(review.matchingLinkIds,[]);assert.deepEqual(review.conflictingLinkIds,[]);
  assert.deepEqual(absent.manualNodes,manualNodes);
  const returned=withBundleEvidence({...topology,nodes:[...topology.nodes,{...node('old'),collectedAt:'2020-01-01T00:00:00Z'}],links:[cable('old-cable','old','Gi1','b','ether1')]});
  assert.deepEqual(check(returned,'manual:1').matchingLinkIds,['old-cable']);
  const ambiguous=withBundleEvidence({...returned,manualNodes:[...manualNodes,{...manualNodes[0],id:'manual-node:duplicate'}]});
  assert.deepEqual(check(ambiguous,'manual:1').unavailableAssociationIds,['old']);
});


test('serial replacement, missing evidence and legacy associations stop comparison without deleting documentation',()=>{
  const manual={...node('manual-node:a'),origin:'manual',discoveredNodeId:'a',associationSerial:'SERIAL-a'};
  const original={...map([cable('observed','a','Gi1','b','ether1')],[cable('manual:1',manual.id,'Gi1','b','ether1')],
    ['a','b'].map(id=>({...node(id),collectedAt:'2020-01-01T00:00:00Z'}))),manualNodes:[manual]};
  for(const [serial,status] of [['REPLACED','serial-changed'],['','serial-unavailable'],['Unknown','serial-unavailable']]){
    const changed={...original,nodes:original.nodes.map(n=>n.id==='a'?{...n,serial}:n)},before=structuredClone(changed);
    const result=withBundleEvidence(changed);
    assert.equal(result.associationChecks[0].status,status);
    assert.deepEqual(check(result,'manual:1').unavailableAssociationIds,['a']);
    assert.deepEqual(check(result,'manual:1').matchingLinkIds,[]);assert.deepEqual(check(result,'manual:1').conflictingLinkIds,[]);
    assert.deepEqual(result.manualNodes,original.manualNodes);assert.deepEqual(result.manualLinks,original.manualLinks);
    assert.equal(result.links.length,2);assert.deepEqual(changed,before);assert.deepEqual(withBundleEvidence(result),result);
  }
  const legacy=withBundleEvidence({...original,manualNodes:[{...manual,associationSerial:undefined}]});
  assert.equal(legacy.associationChecks[0].status,'unreviewed');assert.deepEqual(check(legacy,'manual:1').matchingLinkIds,[]);
  const renamed=withBundleEvidence({...original,nodes:original.nodes.map(n=>({...n,name:'New hostname',address:'192.0.2.9'}))});
  assert.equal(renamed.associationChecks[0].status,'reviewed');assert.deepEqual(check(renamed,'manual:1').matchingLinkIds,['observed']);
});
