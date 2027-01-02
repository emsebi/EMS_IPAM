import test from 'node:test';
import assert from 'node:assert/strict';
import {cableProfile} from '../../modules/fiber-planner/public/cable.mjs';
import {buildLayout,colors} from '../../modules/fiber-planner/public/engine.mjs';
import {previewOpticalConnection} from '../../modules/fiber-planner/public/optical-review.mjs';
import {connectionCatalog,parseConnectionRows,queueConnectionDrafts} from '../../modules/fiber-planner/public/connection-entry.mjs';

test('Direct construction is explicit, never inferred from core count, and never fabricates a tube',()=>{
 for(const total of [2,4,8]){
  const coreColors=colors.slice(0,total).reverse(),p=cableProfile({construction:'direct',total,coreColors});
  assert.deepEqual(p,{construction:'direct',total,tubes:[],tubeMarkers:[],coreMarkers:[],coreColors});
  const [g]=buildLayout({cableId:'drop-a',...p});
  assert.equal(g.number,null);assert.equal(g.color,null);
  assert.deepEqual(g.cores.map(c=>[c.number,c.color,c.id]),coreColors.map((c,i)=>[i+1,c,JSON.stringify(['drop-a',i+1])]));
  const legacy=cableProfile({tubes:[total]});assert.equal(buildLayout({cableId:'old',...legacy})[0].number,1);
 }
 const valid={construction:'direct',total:4,coreColors:['blue','orange','green','brown']};
 for(const bad of [{tubes:[4]},{tubeMarkers:[{}]},{coreMarkers:[{}]},{coreColors:[]},{coreColors:['blue','blue','green','brown']},{total:8},{construction:'other'},{fiberType:'Cat6'}])assert.throws(()=>cableProfile({...valid,...bad}),{status:400});
 assert.throws(()=>buildLayout({cableId:'drop',...valid,tubes:[4]}));
});
test('Direct core labels and paste resolve immutable core IDs and preserve four independent pairings',()=>{
 const profile=cableProfile({construction:'direct',total:4,coreColors:['green','blue','orange','brown']});
 const end={cableId:'drop',endSide:'start',code:'DROP',name:'Drop',routeId:'route-1',routeRevision:1,stepId:'step-1',profile};
 const panel={id:'panel',code:'ODC',name:'ODC panel',adapters:2,duplex:true,revision:1};
 const data={ends:[end],panels:[panel],links:[]},catalog=connectionCatalog(data);
 assert.match(catalog.entries[0].label,/f4-c1:green-1/);assert.doesNotMatch(catalog.entries[0].label,/-t|undefined|null/);
 const payloads=parseConnectionRows(catalog,Array.from({length:4},(_,i)=>'DROP/start/'+(i+1)+'\tODC/rear/'+(i+1)).join('\n'));
 const rows=queueConnectionDrafts(data,[],payloads);assert.deepEqual(rows.map(r=>[r.a.core,r.b.port]),[[1,1],[2,2],[3,3],[4,4]]);
 assert.ok(payloads.every(p=>previewOpticalConnection(data,p).rows.every(r=>r.a.tube===null&&r.a.tubeColor===null)));
 assert.throws(()=>queueConnectionDrafts(data,rows,[payloads[0]]),/occupied/);
});
