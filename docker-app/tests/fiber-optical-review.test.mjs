import test from 'node:test';
import assert from 'node:assert/strict';
import {previewOpticalConnection} from '../../modules/fiber-planner/public/optical-review.mjs';
import {panelSocketView} from '../../modules/fiber-planner/public/panel-sockets.mjs';

const end = (id,side='end') => ({cableId:id,code:id,name:id,endSide:side,routeId:'route-'+id,routeRevision:3,stepId:'step-'+id,profile:{total:96,tubes:Array(8).fill(12)}});
const data = {ends:[end('A'),end('B','start')],panels:[{id:'P',code:'ODF',name:'Rack',adapters:12,duplex:true}],links:[]};
const spec = (e,first,last) => Object.fromEntries([...['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]]),['first',first],['last',last]]);
const request = () => ({a:spec(data.ends[0],13,24),b:spec(data.ends[1],1,12)});

test('Review maps global cores to the exact cable, end, tube and independent request',()=>{
 const input=request(),copy=structuredClone(data),r=previewOpticalConnection(data,input);
 assert.equal(r.rows.length,12);assert.deepEqual(r.rows.map(x=>[x.a.core,x.b.core]),Array.from({length:12},(_,i)=>[i+13,i+1]));
 assert.equal(r.rows[0].a.tube,2);assert.equal(r.rows[0].a.tubeColor,'orange');assert.equal(r.rows[0].a.coreColor,'blue');assert.equal(r.rows[0].a.endSide,'end');
 input.a.first=25;assert.equal(r.payload.a.first,13);assert.deepEqual(data,copy);
});
test('Review preserves reverse mapping and manufacturer repeat markings',()=>{
 const input=request();input.b.first=12;input.b.last=1;
 assert.deepEqual(previewOpticalConnection(data,input).rows.map(x=>x.b.core),Array.from({length:12},(_,i)=>12-i));
 const marked=structuredClone(data);marked.ends[0].profile={total:96,tubes:[24,24,24,24],coreMarkers:[{default:'stripe',black:'white stripe'}]};
 const r=previewOpticalConnection(marked,request());assert.equal(r.rows[7].a.coreColor,'black');assert.equal(r.rows[7].a.coreMarker,'white stripe');
});
test('Review describes duplex and simplex port positions without invented adapters',()=>{
 const input={a:spec(data.ends[0],13,14),b:{panelId:'P',first:3,last:4}};
 const r=previewOpticalConnection(data,input);assert.deepEqual(r.rows.map(x=>[x.b.port,x.b.adapter,x.b.position]),[[3,2,'upper'],[4,2,'lower']]);
 const simple=structuredClone(data);simple.panels[0].duplex=false;
 assert.deepEqual(previewOpticalConnection(simple,input).rows.map(x=>[x.b.port,x.b.adapter,x.b.position]),[[3,3,'single'],[4,4,'single']]);
});
test('Review rejects bounds, fractions, unequal ranges and the same cable',()=>{
 for(const [first,last] of [[0,11],[97,108],[1.5,12.5],[NaN,12]]){
  const input=request();Object.assign(input.a,{first,last});assert.throws(()=>previewOpticalConnection(data,input),/^Error: range$/);
 }
 const mismatch=request();mismatch.b.last=11;assert.throws(()=>previewOpticalConnection(data,mismatch),/cardinality/);
 const same=request();same.b=spec(data.ends[0],25,36);assert.throws(()=>previewOpticalConnection(data,same),/same-cable/);
 assert.throws(()=>previewOpticalConnection(data,{a:spec(data.ends[0],1,2),b:{panelId:'P',first:24,last:25}}),/range/);
});
test('Review rejects stale route identity and endpoints outside the loaded snapshot',()=>{
 for(const change of [{routeRevision:4},{routeId:'other'},{stepId:'other'},{endSide:'start'},{cableId:'hidden'}]){
  const input=request();Object.assign(input.a,change);assert.throws(()=>previewOpticalConnection(data,input),/endpoint/);
 }
 assert.throws(()=>previewOpticalConnection(data,{a:request().a,b:{panelId:'hidden',first:1,last:12}}),/endpoint/);
});
test('Review rejects an occupied cable or panel end including stale recorded links',()=>{
 const occupied=structuredClone(data);occupied.links=[{stale:true,a:{cableId:'A',endSide:'end',core:20},b:{panelId:'P',port:3}}];
 assert.throws(()=>previewOpticalConnection(occupied,request()),/occupied/);
 const input={a:spec(data.ends[0],1,2),b:{panelId:'P',first:3,last:4}};assert.throws(()=>previewOpticalConnection(occupied,input),/occupied/);
 occupied.links[0].a.endSide='start';assert.equal(previewOpticalConnection(occupied,request()).rows.length,12);
});

test('Panel review distinguishes opposite sockets and reserves both for unknown legacy faces',()=>{
 const occupied=structuredClone(data);occupied.links=[{panelFace:'rear',a:{cableId:'A',endSide:'end',core:20},b:{panelId:'P',port:3}}];
 const input={a:spec(data.ends[0],1,1),b:{panelId:'P',panelFace:'front',first:3,last:3}};
 const r=previewOpticalConnection(occupied,input);assert.equal(r.rows[0].b.panelFace,'front');input.b.panelFace='rear';assert.equal(r.payload.b.panelFace,'front');
 for(const face of ['rear','unknown',undefined]){input.b.panelFace=face;assert.throws(()=>previewOpticalConnection(occupied,input),/occupied/);}
 for(const face of ['unknown',undefined]){occupied.links[0].panelFace=face;for(const next of ['front','rear']){input.b.panelFace=next;assert.throws(()=>previewOpticalConnection(occupied,input),/occupied/);}}
 for(const face of [null,'left',false]){input.b.panelFace=face;assert.throws(()=>previewOpticalConnection(data,input),/face/);}
 input.b.panelFace='front';input.a.panelFace='front';assert.throws(()=>previewOpticalConnection(data,input),/endpoint/);
});


test('Panel occupancy counts each selected face and filters without renumbering duplex ports',()=>{
 const panel={id:'P',adapters:3,duplex:true},link=(port,panelFace,stale=false,panelId='P')=>({panelFace,stale,a:{cableId:'A',endSide:'end',core:port},b:{panelId,port}});
 const links=[link(3,'rear'),link(3,'front'),link(5,'unknown'),link(4,'front',true),link(1,'front',false,'OTHER')],before=structuredClone(links);
 assert.deepEqual(panelSocketView(panel,links,'front').counts,{free:3,connected:1,unknown:1,stale:1});
 assert.deepEqual(panelSocketView(panel,links,'rear').counts,{free:4,connected:1,unknown:1,stale:0});
 const occupied=panelSocketView(panel,links,'front','occupied');assert.equal(occupied.total,6);assert.deepEqual(occupied.sockets.map(s=>[s.port,s.adapter,s.position]),[[3,2,'upper'],[4,2,'lower'],[5,3,'upper']]);
 assert.deepEqual(panelSocketView(panel,links,'front','review').sockets.map(s=>s.port),[4,5]);assert.deepEqual(panelSocketView(panel,links,'front','free').sockets.map(s=>s.port),[1,2,6]);assert.deepEqual(links,before);
});
test('Unknown and stale reservations never appear free; simplex numbers and empty filters stay exact',()=>{
 const panel={id:'P',adapters:3,duplex:false},links=[{stale:true,a:{cableId:'A',endSide:'end',core:1},b:{panelId:'P',port:3}}];
 for(const face of ['front','rear']){const view=panelSocketView(panel,links,face,'review');assert.deepEqual(view.counts,{free:2,connected:0,unknown:0,stale:1});assert.deepEqual(view.sockets.map(s=>[s.port,s.adapter,s.position,s.state]),[[3,3,'single','stale']]);assert.deepEqual(panelSocketView(panel,links,face,'free').sockets.map(s=>s.port),[1,2]);}
 const empty=panelSocketView(panel,[],'front','occupied');assert.equal(empty.total,3);assert.equal(empty.sockets.length,0);assert.equal(empty.counts.free,3);
});
test('Panel views reject unknown viewing faces and unsupported filters instead of merging sides',()=>{
 const panel={id:'P',adapters:1,duplex:true};
 for(const face of ['unknown',null,'left'])assert.throws(()=>panelSocketView(panel,[],face),/^Error: face$/);
 assert.throws(()=>panelSocketView(panel,[],'front','missing'),/^Error: filter$/);
});
