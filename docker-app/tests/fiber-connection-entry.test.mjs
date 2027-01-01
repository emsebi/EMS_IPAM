import test from 'node:test';
import assert from 'node:assert/strict';
import {connectionCatalog,resolveConnectionEnd,parseConnectionRows,queueConnectionDrafts,draftCount,savedBulkEligible,prepareSavedConnectionRows,parseSavedConnectionRows} from '../../modules/fiber-planner/public/connection-entry.mjs';
import {connectionVersion,reviewSavedReplacements,replacementReference} from '../../modules/fiber-planner/public/connection-replacement.mjs';

const end=(id,code,side)=>({cableId:id,code,name:'Duplicate name',endSide:side,routeId:'route-'+id,routeRevision:3,stepId:'step-'+id,profile:{total:144,tubes:Array(12).fill(12)}});
const snapshot=()=>({ends:[end('id-a','ANBAR','end'),end('id-b','EDARI','start')],panels:[{id:'p1',code:'PP-24',name:'Panel',revision:2,adapters:12,duplex:true}],links:[]});
const pair=(catalog,a,b)=>({a:resolveConnectionEnd(catalog,a,true),b:resolveConnectionEnd(catalog,b)});

test('Readable absolute core 44 uses the actual tube 4/local core 8 and immutable route identity',()=>{
 const data=snapshot(),catalog=connectionCatalog(data),entry=catalog.entries.find(e=>e.short==='ANBAR/end/44');
 assert.match(entry.label,/Duplicate name \[ANBAR\].*f144-t4:brown-c8:black-44.*end$/);
 const spec=resolveConnectionEnd(catalog,entry.value,true);
 assert.deepEqual(spec,{cableId:'id-a',endSide:'end',routeId:'route-id-a',routeRevision:3,stepId:'step-id-a',first:44,last:44});
 spec.routeRevision=99;assert.equal(resolveConnectionEnd(catalog,entry.id).routeRevision,3);
 assert.equal(resolveConnectionEnd(catalog,'EDARI/start/44').cableId,'id-b');
 assert.throws(()=>resolveConnectionEnd(catalog,'Duplicate name'),/text-endpoint/);
});
test('Nonuniform profiles and manufacturer repeat markings do not assume 12 cores per tube',()=>{
 const data=snapshot();data.ends[0].profile={total:30,tubes:[6,24],coreMarkers:[{default:'one ring',black:'white ring'}]};
 const catalog=connectionCatalog(data),label=n=>catalog.entries.find(e=>e.short==='ANBAR/end/'+n).label;
 assert.match(label(8),/f30-t2:orange-c2:orange-8/);
 assert.match(label(26),/t2:orange-c20:black\(white ring\)-26/);
 data.ends[0].profile={total:13,tubes:Array(13).fill(1),tubeMarkers:[{default:'two rings',black:'white rings'}]};
 assert.match(connectionCatalog(data).entries.find(e=>e.short==='ANBAR/end/13').label,/t13:blue\(two rings\)-c1:blue-13/);
});
test('Duplicate names or codes never resolve to the first physical cable silently',()=>{
 const data=snapshot();data.ends[1].code='ANBAR';data.ends[1].endSide='end';const catalog=connectionCatalog(data);
 const entries=catalog.entries.filter(e=>e.short==='ANBAR/end/1');assert.equal(entries.length,2);
 assert.throws(()=>resolveConnectionEnd(catalog,'ANBAR/end/1'),/ambiguous-endpoint/);
 assert.throws(()=>resolveConnectionEnd(catalog,entries[0].label),/ambiguous-endpoint/);
 for(const entry of entries){assert.ok(entry.value.includes(entry.id));assert.equal(resolveConnectionEnd(catalog,entry.value).cableId,entry.endpoint.cableId);}
});
test('Panel front/rear sockets are explicit, have no fabricated tube or polarity, and cannot be cable sources',()=>{
 const catalog=connectionCatalog(snapshot()),front=catalog.entries.find(e=>e.short==='PP-24/front/1'),rear=catalog.entries.find(e=>e.short==='PP-24/rear/1');
 assert.notEqual(front.id,rear.id);assert.equal(front.label,'Panel [PP-24] · port1 · front');
 assert.deepEqual(resolveConnectionEnd(catalog,rear.value),{panelId:'p1',panelFace:'rear',panelRevision:2,first:1,last:1});
 assert.throws(()=>resolveConnectionEnd(catalog,front.value,true),/source-cable/);
 for(const text of ['PP-24/1','ANBAR/start/1','ANBAR/end/0','ANBAR/end/145','FOREIGN/end/1','PATCH/A/1'])assert.throws(()=>resolveConnectionEnd(catalog,text),/text-endpoint/);
 const data=snapshot();data.ends[0].profile={total:4};assert.throws(()=>connectionCatalog(data),/invalid explicit cable layout/); // no guessed tube for an unmodelled drop
});
test('TSV rows accept suggestions and compact codes, reject malformed or ambiguous input with its line',()=>{
 const catalog=connectionCatalog(snapshot()),full=catalog.entries.find(e=>e.short==='ANBAR/end/44').value;
 const rows=parseConnectionRows(catalog,full+'\tEDARI/start/44\r\n ANBAR/end/45 \t PP-24/rear/1 \r\n');
 assert.deepEqual(rows.map(p=>[p.a.first,p.b.first]),[[44,44],[45,1]]);
 for(const text of ['ANBAR/end/1 EDARI/start/1','ANBAR/end/1\t','\tEDARI/start/1','ANBAR/end/1\tEDARI/start/1\textra',''])assert.throws(()=>parseConnectionRows(catalog,text),/two-columns/);
 assert.throws(()=>parseConnectionRows(catalog,'ANBAR/end/1\tEDARI/start/1\nFOREIGN/end/2\tEDARI/start/2'),e=>e.message==='text-endpoint'&&e.line===2);
 assert.throws(()=>parseConnectionRows(catalog,Array(289).fill('ANBAR/end/1\tEDARI/start/1').join('\n')),/limit/);
});
test('Graphic and text drafts share occupancy; one bad pasted pair leaves the entire original queue untouched',()=>{
 const data=snapshot(),catalog=connectionCatalog(data),previous=queueConnectionDrafts(data,[],[pair(catalog,'ANBAR/end/1','EDARI/start/1')]),before=structuredClone(previous),original=structuredClone(data);
 const rows=parseConnectionRows(catalog,'ANBAR/end/2\tEDARI/start/2\nANBAR/end/3\tEDARI/start/1');
 assert.throws(()=>queueConnectionDrafts(data,previous,rows),e=>e.message==='occupied'&&e.row===2);
 assert.deepEqual(previous,before);assert.deepEqual(data,original);
 const next=queueConnectionDrafts(data,previous,parseConnectionRows(catalog,'ANBAR/end/2\tEDARI/start/2\nANBAR/end/3\tEDARI/start/3'));
 assert.deepEqual(next.map(d=>[d.a.core,d.b.core]),[[1,1],[2,2],[3,3]]);assert.deepEqual(previous,before);
 assert.throws(()=>queueConnectionDrafts(data,[],[pair(catalog,'ANBAR/end/5','ANBAR/end/6')]),/same-cable/);
});
test('Editing one queued pair preserves order, other pairs and the original on conflict',()=>{
 const data=snapshot(),catalog=connectionCatalog(data),previous=queueConnectionDrafts(data,[],parseConnectionRows(catalog,'ANBAR/end/1\tEDARI/start/1\nANBAR/end/2\tEDARI/start/2'));
 const next=queueConnectionDrafts(data,previous,[pair(catalog,'ANBAR/end/1','EDARI/start/4')],previous[0]);
 assert.deepEqual(next.map(d=>[d.a.core,d.b.core]),[[1,4],[2,2]]);assert.deepEqual(previous.map(d=>[d.a.core,d.b.core]),[[1,1],[2,2]]);
 assert.throws(()=>queueConnectionDrafts(data,previous,[pair(catalog,'ANBAR/end/1','EDARI/start/2')],previous[0]),/occupied/);
 assert.throws(()=>queueConnectionDrafts(data,previous,[pair(catalog,'ANBAR/end/1','EDARI/start/4')],{}),/draft-missing/);
});
test('Fresh snapshot rejects stale route/panel specs; occupied legacy faces cannot be overwritten',()=>{
 const data=snapshot(),catalog=connectionCatalog(data),payload=pair(catalog,'ANBAR/end/44','PP-24/front/1');
 data.panels[0].revision++;assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/panel-changed/);data.panels[0].revision--;
 data.ends[0].routeRevision++;assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/endpoint/);data.ends[0].routeRevision--;
 data.links=[{a:{cableId:'id-b',endSide:'start',core:12},b:{panelId:'p1',port:1}}];
 assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/occupied/);
 data.links[0].b.panelFace='rear';assert.equal(queueConnectionDrafts(data,[],[payload]).length,1);
});

const saved=(id,a,b,kind='splice')=>({id,groupId:'g',pointId:'point',kind,panelFace:kind==='termination'?'rear':'unknown',faceRevision:kind==='termination'?1:0,a,b});
test('Saved edit shares the queue, preserves the original and keeps its reviewed identity through draft edits',()=>{
 const data=snapshot(),catalog=connectionCatalog(data),link=saved('link-1',{cableId:'id-a',endSide:'end',core:1},{cableId:'id-b',endSide:'start',core:1});data.links=[link];const original=structuredClone(data);
 const payload={...pair(catalog,'ANBAR/end/1','EDARI/start/2'),replace:{id:link.id,expected:connectionVersion(link)}};
 const drafts=queueConnectionDrafts(data,[],[payload,pair(catalog,'ANBAR/end/2','EDARI/start/1')]);
 assert.deepEqual(data,original);assert.equal(drafts.length,2);assert.deepEqual(drafts[0].before,link);
 const changed=queueConnectionDrafts(data,drafts,[{...pair(catalog,'ANBAR/end/1','EDARI/start/3'),replace:drafts[0].payload.replace}],drafts[0]);
 assert.equal(changed[0].b.core,3);assert.equal(changed[0].payload.replace.expected,payload.replace.expected);assert.equal(drafts[0].b.core,2);
 assert.throws(()=>queueConnectionDrafts(data,drafts,[payload]),/saved-duplicate/);
 // Undo restores old endpoint occupancy: a dependent new draft cannot silently
 // take the restored end. The UI flags it and keeps Save disabled.
 assert.throws(()=>queueConnectionDrafts(data,[],[drafts[1].payload]),/occupied/);
 data.links=[];assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/saved-changed/);
});
test('Fresh face revision and kind/range checks prevent silently rebasing a saved edit',()=>{
 const data=snapshot(),catalog=connectionCatalog(data),link=saved('link-panel',{cableId:'id-a',endSide:'end',core:1},{panelId:'p1',port:1},'termination');data.links=[link];
 const payload={...pair(catalog,'ANBAR/end/1','PP-24/rear/2'),replace:{id:link.id,expected:connectionVersion(link)}};
 assert.equal(queueConnectionDrafts(data,[],[payload])[0].b.port,2);
 link.faceRevision++;assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/saved-changed/);link.faceRevision--;
 assert.throws(()=>queueConnectionDrafts(data,[],[{...payload,b:pair(catalog,'ANBAR/end/1','EDARI/start/2').b}]),/saved-kind/);
 assert.throws(()=>queueConnectionDrafts(data,[],[{...payload,a:{...payload.a,last:2}}]),/saved-range/);
 assert.throws(()=>reviewSavedReplacements(data.links,[{...payload,replace:{...payload.replace,extra:true}}]),/saved-invalid/);
});

test('Patch A/B drafts share atomic queue, identity, conflicts and edits without fabricated tubes',()=>{
 const data=snapshot();data.panels[0].pointId='point';data.panels.push({...data.panels[0],id:'p2',code:'PP-B'});const catalog=connectionCatalog(data);
 const p={a:resolveConnectionEnd(catalog,'PP-24/front/1'),b:resolveConnectionEnd(catalog,'PP-B/rear/2'),patchCord:{code:'PC-1',name:'Same name',fiberType:'SM',lengthM:null,connectorA:'SC/UPC',connectorB:'LC/APC'}};
 const source=structuredClone(data),drafts=queueConnectionDrafts(data,[],[p,pair(catalog,'ANBAR/end/1','PP-24/rear/1')]);
 assert.deepEqual(data,source);assert.equal(drafts.length,2);assert.deepEqual(drafts[0].a,{panelId:'p1',panelFace:'front',port:1});assert.deepEqual(drafts[0].b,{panelId:'p2',panelFace:'rear',port:2});assert.deepEqual(drafts[0].payload.patchCord,p.patchCord);
 assert.ok(!JSON.stringify(drafts[0]).includes('tube'));assert.ok(!JSON.stringify(drafts[0]).includes('core'));
 const before=structuredClone(drafts),other={...p,patchCord:{...p.patchCord,code:'PC-2'},a:{...p.a,first:3,last:3},b:{...p.b,first:4,last:4}};
 assert.throws(()=>queueConnectionDrafts(data,drafts,[other,pair(catalog,'ANBAR/end/2','PP-24/front/1')]),/occupied/);assert.deepEqual(drafts,before);
 assert.throws(()=>queueConnectionDrafts(data,drafts,[{...other,patchCord:{...other.patchCord,code:' PC-1 '}}]),/duplicate/);
 const changed=queueConnectionDrafts(data,drafts,[other],drafts[0]);assert.equal(changed[0].a.port,3);assert.equal(changed[1].a.core,1);assert.deepEqual(drafts,before);
 for(const change of [{a:{...p.a,last:2}},{a:pair(catalog,'ANBAR/end/1','PP-24/front/1').a},{b:{...p.b,panelFace:'unknown'}},{patchCord:{...p.patchCord,tube:1}},{replace:{id:'unsupported',expected:'none'}}])assert.throws(()=>queueConnectionDrafts(data,[],[{...p,...change}]));
 data.panels[1].revision++;assert.throws(()=>queueConnectionDrafts(data,[],[p]),/panel-changed/);
});

test('A duplex draft is one physical cord with two explicitly crossed lanes and all-or-nothing local review',()=>{
 const data=snapshot();data.panels[0].pointId='point';data.panels.push({...data.panels[0],id:'p2',code:'PP-B'});const catalog=connectionCatalog(data);
 const p={a:resolveConnectionEnd(catalog,'PP-24/front/1'),b:resolveConnectionEnd(catalog,'PP-B/rear/1'),patchCord:{code:'D1',name:'Duplex fixture',fiberType:'SM',lengthM:null,connectorA:'LC/UPC',connectorB:'LC/UPC',mapping:'crossed'}};
 const queue=queueConnectionDrafts(data,[],[p]);assert.equal(queue.length,1);assert.equal(draftCount(queue),2);assert.deepEqual(queue[0].lanes.map(r=>[r.a.port,r.b.port,r.laneA,r.laneB]),[[1,2,'A','B'],[2,1,'B','A']]);
 assert.throws(()=>queueConnectionDrafts(data,queue,[pair(catalog,'ANBAR/end/1','PP-B/rear/1')]),/occupied/);
 const other={...p,a:{...p.a,first:3,last:3},b:{...p.b,first:3,last:3}};assert.throws(()=>queueConnectionDrafts(data,queue,[other]),/duplicate/);
 const straight=queueConnectionDrafts(data,queue,[{...p,patchCord:{...p.patchCord,mapping:'straight'}}],queue[0]);assert.deepEqual(straight[0].lanes.map(r=>[r.a.port,r.b.port]),[[1,1],[2,2]]);assert.equal(queue[0].lanes[0].b.port,2);
 for(const change of [{a:{...p.a,first:2,last:2}},{patchCord:{...p.patchCord,mapping:'infer'}},{patchCord:{...p.patchCord,code:'x'.repeat(63)}}])assert.throws(()=>queueConnectionDrafts(data,[],[{...p,...change}]),/duplex/);
 data.links=[{a:{panelId:'p2',panelFace:'rear',port:2},b:{cableId:'id-b',endSide:'start',core:4}}];assert.throws(()=>queueConnectionDrafts(data,[],[p]),/occupied/);assert.equal(queue[0].lanes.length,2);
});

test('Saved duplex replacement requires both exact lanes, preserves original and rejects one occupied destination',()=>{
 const data=snapshot();data.panels[0].pointId='point';data.panels.push({...data.panels[0],id:'p2',code:'PP-B'});
 const catalog=connectionCatalog(data),p={a:resolveConnectionEnd(catalog,'PP-24/front/1'),b:resolveConnectionEnd(catalog,'PP-B/rear/1'),patchCord:{code:'D1',name:'Duplex fixture',fiberType:'SM',lengthM:null,connectorA:'LC/UPC',connectorB:'LC/UPC',mapping:'crossed'}};
 const original=queueConnectionDrafts(data,[],[p])[0];
 data.links=original.lanes.map((r,i)=>({...saved('lane'+i,r.a,r.b,'patch-cord'),patchCord:{...p.patchCord,code:'D1/'+r.laneA,duplex:{id:'d1',code:'D1',laneA:r.laneA,laneB:r.laneB,connectedLanes:2}}}));
 const before=structuredClone(data),replace=replacementReference(data.links,data.links[1]),payload={...p,replace,b:resolveConnectionEnd(catalog,'PP-B/rear/3'),patchCord:{...p.patchCord,mapping:'straight'}};
 assert.equal(replace.id,'lane0');assert.equal(replace.peer.id,'lane1');
 const q=queueConnectionDrafts(data,[],[payload]);assert.equal(draftCount(q),2);assert.equal(q[0].before.length,2);assert.deepEqual(q[0].lanes.map(r=>[r.a.port,r.b.port]),[[1,3],[2,4]]);assert.deepEqual(data,before);
 assert.throws(()=>queueConnectionDrafts(data,[],[{...payload,replace:{id:replace.id,expected:replace.expected}}]),/saved-changed/);
 assert.throws(()=>queueConnectionDrafts(data,q,[payload]),/saved-duplicate/);
 data.links[1].patchCord.lengthM=3;assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/saved-changed/);data.links=structuredClone(before.links);
 data.links.push({a:{panelId:'p2',panelFace:'rear',port:4},b:{cableId:'id-b',endSide:'start',core:4}});assert.throws(()=>queueConnectionDrafts(data,[],[payload]),/occupied/);
 data.links=before.links.slice(0,1);data.links[0].patchCord.duplex.connectedLanes=1;assert.throws(()=>replacementReference(data.links,data.links[0]),/saved-duplex/);
});

test('Prepared saved TSV permits an atomic swap but never adopts unknown IDs, missing rows, stale versions or mixed kind',()=>{
 const data=snapshot(),catalog=connectionCatalog(data);
 const a=n=>({cableId:'id-a',endSide:'end',core:n}),b=n=>({cableId:'id-b',endSide:'start',core:n});
 data.links=[saved('one',a(1),b(1)),saved('two',a(2),b(2)),saved('three',a(3),b(3))];
 const initial=structuredClone(data);
 const ready=prepareSavedConnectionRows(catalog,data.links,['one','two']);
 assert.equal(ready.text,'one\tANBAR/end/1\tEDARI/start/1\ntwo\tANBAR/end/2\tEDARI/start/2');
 const swap='one\tANBAR/end/1\tEDARI/start/2\ntwo\tANBAR/end/2\tEDARI/start/1';
 const rows=parseSavedConnectionRows(catalog,ready.references,swap);
 const staged=queueConnectionDrafts(data,[],rows);
 assert.deepEqual(staged.map(d=>[d.a.core,d.b.core]),[[1,2],[2,1]]);
 assert.deepEqual(data,initial);
 for(const invalid of [swap.replace('two','three'),swap.replace('two','one'),swap.split('\n')[0],swap+'\textra'])assert.throws(()=>parseSavedConnectionRows(catalog,ready.references,invalid),/saved-selection|saved-duplicate|three-columns/);
 assert.throws(()=>queueConnectionDrafts(data,[],parseSavedConnectionRows(catalog,ready.references,swap.replace('EDARI/start/2','EDARI/start/3'))),/occupied/);
 assert.throws(()=>queueConnectionDrafts(data,[],parseSavedConnectionRows(catalog,ready.references,swap.replace('EDARI/start/2','PP-24/rear/1'))),/saved-kind/);
 data.links[1].groupId='updated';assert.throws(()=>queueConnectionDrafts(data,[],parseSavedConnectionRows(catalog,ready.references,swap)),/saved-changed/);
 assert.equal(ready.references.get('two').expected,connectionVersion(initial.links[1]));
 assert.equal(savedBulkEligible(catalog,{...data.links[0],stale:true}),false);
 assert.equal(savedBulkEligible(catalog,{...data.links[0],kind:'patch-cord'}),false);
 assert.equal(savedBulkEligible(catalog,{...saved('unknown',a(4),{panelId:'p1',port:1},'termination'),panelFace:'unknown'}),false);
});

test('Explicit type conversion retains the reviewed saved identity and cannot be inferred or reused',()=>{
 const data=snapshot(),catalog=connectionCatalog(data);
 const l=saved('splice-convert',{cableId:'id-a',endSide:'end',core:1},{cableId:'id-b',endSide:'start',core:1},'splice');
 data.links=[l];
 const target=pair(catalog,'ANBAR/end/1','PP-24/rear/2'),ref=replacementReference(data.links,l);
 assert.throws(()=>queueConnectionDrafts(data,[],[{...target,replace:ref}]),/saved-kind/);
 const reviewed={...target,replace:{...ref,changeKind:true}},draft=queueConnectionDrafts(data,[],[reviewed])[0];
 assert.deepEqual(draft.before,l);assert.deepEqual(draft.payload.replace,reviewed.replace);
 assert.equal(draft.b.panelFace,'rear');assert.equal(draft.b.port,2);
 for(const bad of [{...reviewed,b:{...target.b,panelFace:'unknown'}},{...reviewed,replace:{...ref,changeKind:'true'}},{...pair(catalog,'ANBAR/end/1','EDARI/start/2'),replace:reviewed.replace}])
  assert.throws(()=>queueConnectionDrafts(data,[],[bad]),/saved-kind/);
 l.stale=true;assert.throws(()=>queueConnectionDrafts(data,[],[reviewed]),/saved-kind/);
});
