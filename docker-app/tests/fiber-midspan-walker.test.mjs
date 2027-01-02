import test from 'node:test';
import assert from 'node:assert/strict';
import {cutCablePath} from '../../modules/fiber-planner/backend/midspan.mjs';
import {opticalWalker} from '../../modules/fiber-planner/backend/optical-trace.mjs';

test('midspan splice crosses only the attached side and preserves reverse path and nearest cut',async()=>{
 const A=['start','P1','P2','end'].map(pointId=>({pointId,stepId:'A-'+pointId})),B=['P1','drop'].map(pointId=>({pointId,stepId:'B-'+pointId}));
 const end=(cableId,endSide)=>({cableId,endSide,routeId:cableId+'-route',routeRevision:1});
 const cut=(id,pointId)=>({id,cableId:'A',routeId:'A-route',routeRevision:1,core:1,pointId,stepId:'A-'+pointId});
 const later=cut('cut-2','P2'),here=cut('cut-1','P1'),cuts=new Map([[JSON.stringify(['A',1]),[later,here]]]);
 const ends=new Map(['A','B'].flatMap(c=>['start','end'].map(s=>[JSON.stringify([c,s]),end(c,s)])));
 const mid={pointId:'P1',a:{...here,cutId:here.id,cutSide:'before'},b:{...end('B','start'),core:2}};
 const current=e=>e.routeRevision===1;
 const walker=splices=>opticalWalker({ends,panels:[],links:[],adapters:[],current,currentCut:current,midspanSplices:splices,
  cableHop:async(e,core,origin)=>({kind:'cable',cableId:e.cableId,core,...cutCablePath(cuts,e,core,e.endSide==='start'?(e.cableId==='A'?A:B):[...(e.cableId==='A'?A:B)].reverse(),origin)})});
 const walk=walker([mid]),paths=r=>r.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core,h.steps.map(s=>s.pointId)]);
 const forward=await walk({...end('A','start'),core:1},'cable'),reverse=await walk({...end('B','end'),core:2},'cable');
 assert.deepEqual(paths(forward),[['A',1,['start','P1']],['B',2,['P1','drop']]]);
 assert.deepEqual(paths(reverse),[['B',2,['drop','P1']],['A',1,['P1','start']]]);
 assert.equal(forward.hops[1].midspan,true);
 const far=await walk({...end('A','end'),core:1},'cable');assert.equal(far.reason,'midspan-cut');assert.deepEqual(paths(far),[['A',1,['end','P2']]]);
 assert.deepEqual(paths(await walk({...mid.a,cutSide:'after'},'cable')),[['A',1,['P1','P2']]]);
 assert.equal((await walk({...mid.a,cutSide:'after'},'external')).reason,'midspan-cut');
 assert.deepEqual(paths(await walk({...end('A','start'),core:3},'cable')),[['A',3,['start','P1','P2','end']]]);
 assert.equal((await walker([])({...end('A','start'),core:1},'cable')).reason,'midspan-cut');
 assert.equal((await walker([{...mid,b:{...mid.b,routeRevision:2}}])({...end('A','start'),core:1},'cable')).reason,'midspan-stale');
 later.routeRevision=2;assert.equal((await walk({...end('A','start'),core:1},'cable')).reason,'midspan-stale');
});

test('midspan panel attachment uses explicit socket face and traverses only recorded adapter',async()=>{
 const end=(cableId,endSide)=>({cableId,endSide,routeId:cableId+'-route',routeRevision:1});
 const A=['start','P','end'].map(pointId=>({pointId,stepId:'A-'+pointId})),B=['P','drop'].map(pointId=>({pointId,stepId:'B-'+pointId}));
 const cut={id:'cut',cableId:'A',routeId:'A-route',routeRevision:1,core:1,pointId:'P',stepId:'A-P'};
 const ends=new Map(['A','B'].flatMap(c=>['start','end'].map(s=>[JSON.stringify([c,s]),end(c,s)])));
 const mid={pointId:'P',a:{...cut,cutId:cut.id,cutSide:'before'},b:{panelId:'PP',port:2,panelFace:'rear'}};
 const ordinary={kind:'termination',panelFace:'front',a:{...end('B','start'),core:3},b:{panelId:'PP',port:2}};
 const cuts=new Map([[JSON.stringify(['A',1]),[cut]]]);
 const walker=adapters=>opticalWalker({ends,panels:[{id:'PP',pointId:'P',duplex:true,code:'PP'}],links:[ordinary],adapters,current:e=>!e.cableId||e.routeRevision===1,currentCut:e=>e.routeRevision===1,midspanSplices:[mid],
  cableHop:async(e,core,origin)=>({kind:'cable',cableId:e.cableId,core,...cutCablePath(cuts,e,core,e.endSide==='start'?(e.cableId==='A'?A:B):[...(e.cableId==='A'?A:B)].reverse(),origin)})});
 const origin={...end('A','start'),core:1},paths=r=>r.hops.filter(h=>h.kind==='cable').map(h=>[h.cableId,h.core,h.steps.map(s=>s.pointId)]);
 const noAdapter=await walker([])(origin,'cable');assert.equal(noAdapter.reason,'panel');assert.equal(noAdapter.hops.at(-1).port,2);assert.equal(noAdapter.hops.at(-1).face,'rear');
 assert.deepEqual(paths(await walker([])({panelId:'PP',port:2,face:'rear'},'external')),[['A',1,['P','start']]]);
 assert.equal((await walker([])({panelId:'PP',port:1,face:'rear'},'external')).reason,'unconnected');
 const withAdapter=walker([{panelId:'PP',port:2,connected:true,revision:1}]);
 assert.deepEqual(paths(await withAdapter(origin,'cable')),[['A',1,['start','P']],['B',3,['P','drop']]]);
 assert.deepEqual(paths(await withAdapter({...end('B','end'),core:3},'cable')),[['B',3,['drop','P']],['A',1,['P','start']]]);
 assert.equal((await withAdapter({...end('A','end'),core:1},'cable')).reason,'midspan-cut');
 assert.equal((await walker([{panelId:'PP',port:2,connected:false,revision:1}])(origin,'cable')).reason,'adapter-disconnected');
});

test('splitter branching preserves gaps, reverse input only and stale states',async()=>{
 const end=(cableId,endSide)=>({cableId,endSide,routeId:cableId,routeRevision:1,core:1});
 const ends=new Map(['A','B','C'].flatMap(c=>['start','end'].map(s=>[JSON.stringify([c,s]),end(c,s)])));
 const splitter={id:'s',pointId:'p',code:'S',name:'Splitter',outputs:4};
 const attachments=[{...end('A','end'),splitterId:'s',port:0},{...end('B','start'),splitterId:'s',port:1},{...end('C','start'),splitterId:'s',port:2}];
 const walker=opticalWalker({ends,panels:[],links:[],adapters:[],current:e=>e.routeRevision===1,splitters:[splitter],splitterAttachments:attachments,cableHop:async(e,core)=>({kind:'cable',cableId:e.cableId,core})});
 const paths=await walker.paths(end('A','start'),'cable');
 assert.deepEqual(paths.map(p=>p.reason),['unconnected','unconnected','splitter-open','splitter-open']);
 assert.deepEqual(paths.map(p=>p.branch[0].port),[1,2,3,4]);
 assert.deepEqual(paths[0].hops.filter(h=>h.kind==='cable').map(h=>h.cableId),['A','B']);
 const reverse=await walker.paths(end('C','end'),'cable');
 assert.equal(reverse.length,1);assert.deepEqual(reverse[0].hops.filter(h=>h.kind==='cable').map(h=>h.cableId),['C','A']);assert.equal(reverse[0].branch[0].port,0);
});
