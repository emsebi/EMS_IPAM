import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/fiber-planner/backend/index.mjs';
import {locateDistance} from '../../modules/fiber-planner/public/trace-distance.mjs';

test('Scoped intermediate open cores persist, stop both directional traces and preserve unrelated paths',async()=>{
 let pool;
 if(process.env.FIBER_TEST_DATABASE_URL)pool=new pg.Pool({connectionString:process.env.FIBER_TEST_DATABASE_URL});
 else{const db=new PGlite(),query=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};pool={query,connect:async()=>({query,release(){}}),end:()=>db.close()};}
 const admin={id:'cut-admin',role:'admin'},viewer={id:'cut-viewer',role:'viewer'},audits=[],forbidden=()=>Object.assign(new Error('Forbidden'),{status:403});
 const module=createModule({pool,json:(_r,status,d)=>({status,...d}),readBody:async req=>req.body,requireAdmin:u=>{if(u.role!=='admin')throw forbidden();},requireModuleAccess:async u=>{if(u.blocked)throw forbidden();},audit:async(...a)=>audits.push(a)});
 const call=(method,path,body,user=admin)=>module.handle({method,body},{},new URL('http://fixture/api/fiber-planner'+path),user);
 try{
  await migrateDatabase(pool);
  await pool.query("INSERT INTO companies(id,name) VALUES('cut-a','Synthetic A'),('cut-b','Synthetic B')");
  await pool.query("INSERT INTO users(id,username,password_hash,role) VALUES('cut-viewer','cut-viewer','fixture','viewer')");
  await pool.query("INSERT INTO user_company_access(user_id,company_id) VALUES('cut-viewer','cut-a')");
  assert.deepEqual((await migrateModuleSchemas(pool,[{id:'fiber-planner',dir:fileURLToPath(new URL('../../modules/fiber-planner',import.meta.url))}])).failed,[]);
  const points=[];for(const code of ['ORIGIN','PASS1','PASS2','DEST','FOREIGN'])points.push((await call('POST','/points?companyId='+(code==='FOREIGN'?'cut-b':'cut-a'),{code,name:code,kind:'closure',status:'planned',location:'',notes:''})).item);
  const cable=(await call('POST','/cables?companyId=cut-a',{code:'C12',name:'Synthetic cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
  const reservations='/cables/'+cable.id+'/cores';
  const empty=await call('GET',reservations,null,viewer);assert.equal(empty.total,12);assert.equal(empty.canEdit,false);assert.deepEqual(empty.reservations,[]);
  const foreign=(await call('POST','/cables?companyId=cut-b',{code:'C12',name:'Synthetic cable',fiberType:'SM',routeColor:'#3157d5',notes:'',tubes:[12]})).item;
  await assert.rejects(call('GET','/cables/'+foreign.id+'/cores',null,viewer),{status:404});
  await assert.rejects(call('POST',reservations,{first:1,last:2,purpose:'Synthetic assignment'},viewer),{status:403});
  await assert.rejects(call('POST',reservations,{first:12,last:13,purpose:'Out of range'}),{status:400});
  const reserved=await call('POST',reservations,{first:2,last:3,purpose:'Synthetic assignment'});assert.equal(reserved.count,2);assert.equal(reserved.atomic,true);
  await assert.rejects(call('POST',reservations,{first:3,last:4,purpose:'Conflict'}),{status:409});
  assert.deepEqual((await call('GET',reservations)).reservations.map(r=>r.core),[2,3]);
  const preview=await call('GET','/cables/'+cable.id+'/delete-preview');assert.equal(preview.reservedCount,2);assert.equal(preview.canDelete,false);
  await assert.rejects(call('DELETE','/cables/'+cable.id,{revision:cable.revision}),{status:409});
  const copied=(await call('POST','/cables/'+cable.id+'/copy',{revision:cable.revision,code:'C12-COPY',name:'Independent copy'})).item;
  assert.deepEqual((await call('GET','/cables/'+copied.id+'/cores')).reservations,[]);
  await assert.rejects(call('DELETE','/cables/'+copied.id+'/cores/'+reserved.ids[0]),{status:404});
  await assert.rejects(call('DELETE',reservations+'/'+reserved.ids[0],null,viewer),{status:403});
  if(process.env.FIBER_TEST_DATABASE_URL){
   const overlap=await Promise.allSettled([call('POST',reservations,{first:5,last:6,purpose:'Concurrent A'}),call('POST',reservations,{first:6,last:7,purpose:'Concurrent B'})]);
   assert.equal(overlap.filter(x=>x.status==='fulfilled').length,1);assert.equal(overlap.find(x=>x.status==='rejected').reason.status,409);
   for(const id of overlap.find(x=>x.status==='fulfilled').value.ids)await call('DELETE',reservations+'/'+id);
  }
  const route=(await call('POST','/routes?companyId=cut-a',{code:'R1',name:'Synthetic route',notes:'',allowRepeatedPoints:false,steps:points.slice(0,4).map(p=>({pointId:p.id})),cableIds:[cable.id]})).item;
  const p=i=>'/optical/'+points[i].id,mid=i=>p(i)+'/midspan',read=i=>call('GET',mid(i)),trace=async(i,core)=>(await call('GET',p(i)+'/trace?'+new URLSearchParams({cableId:cable.id,endSide:i===0?'start':'end',core}))).directions[0];
  const before=await call('GET','/routes/'+route.id);
  const actual=before.item.steps,doc=await call('GET','/routes/'+route.id+'/distances/'+cable.id);
  await call('PUT','/routes/'+route.id+'/distances/'+cable.id,{revision:doc.item.revision,routeRevision:route.revision,spans:actual.slice(1).map((s,i)=>({fromStepId:actual[i].id,toStepId:s.id,lengthM:100,startSlackM:0,endSlackM:0}))});
  const end=(await call('GET',p(3))).ends[0],panel=await call('POST',p(3)+'/panels',{code:'PP',name:'Panel',adapters:4,duplex:false});
  await call('POST',p(3)+'/batches',{connections:[{a:{...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,end[k]])),first:1,last:3},b:{panelId:panel.id,panelFace:'rear',panelRevision:1,first:1,last:3}}]});
  const endLinks=(await call('GET',p(3))).links;
  assert.equal((await read(0)).candidates.length,0);assert.equal((await read(3)).candidates.length,0);
  const candidate=(await read(1)).candidates[0],second=(await read(2)).candidates[0];
  assert.equal(candidate.previousCode,'ORIGIN');assert.equal(candidate.nextCode,'PASS2');
  const payload=(c,first,last)=>({...Object.fromEntries(['cableId','routeId','routeRevision','stepId'].map(k=>[k,c[k]])),first,last});
  await assert.rejects(call('POST',mid(1),payload(candidate,1,1),viewer),{status:403});
  await assert.rejects(call('GET',mid(4),null,viewer),{status:404});
  await assert.rejects(call('POST',mid(4),payload(candidate,1,1)),{status:409});
  await assert.rejects(call('POST',mid(1),{...payload(candidate,1,1),routeRevision:route.revision+1}),{status:409});
  await assert.rejects(call('POST',mid(1),payload(candidate,12,13)),{status:400});
  const cut=await call('POST',mid(1),payload(candidate,1,2));assert.equal(cut.count,2);assert.equal(cut.atomic,true);
  await call('POST',mid(2),payload(second,1,1));
  const recorded=await call('GET',reservations,null,viewer);
  assert.deepEqual(recorded.connections.map(c=>c.core),[1,2,3]);assert.deepEqual(recorded.reservations.map(r=>r.core),[2,3]);
  assert.deepEqual(recorded.cuts.map(c=>c.core),[1,1,2]);
  assert.equal(recorded.cuts.every(c=>!c.stale),true);

  assert.deepEqual((await read(1)).cuts.map(c=>c.core),[1,2]);
  await assert.rejects(call('POST',mid(1),payload(candidate,2,3)),{status:409});assert.deepEqual((await read(1)).cuts.map(c=>c.core),[1,2]);
  for(const [i,expected] of [[0,['ORIGIN','PASS1']],[3,['DEST','PASS2']]]){
   const t=await trace(i,1);assert.equal(t.reason,'midspan-cut');assert.deepEqual(t.hops[0].steps.map(s=>s.code),expected);
   assert.equal(t.hops[0].measurements.status,'recorded');assert.equal(t.hops[0].measurements.spans.length,1);
   assert.equal(locateDistance(t,{distanceM:101,origin:'link'}).status,'beyond-trace');
  }
  assert.equal((await trace(0,3)).hops[0].steps.length,4);assert.ok((await trace(0,3)).hops.some(h=>h.kind==='panel'));
  assert.deepEqual((await call('GET',p(3))).links,endLinks);assert.deepEqual(await call('GET','/routes/'+route.id),before);
  // The actual second cable has an endpoint at PASS1. A route merely
  // passing through PASS1 does not qualify as a destination.
  const drop=(await call('POST','/cables?companyId=cut-a',{code:'DROP',name:'Synthetic drop',fiberType:'SM',routeColor:'#1257d5',notes:'',construction:'direct',total:4,coreColors:['blue','orange','green','brown']})).item;
  const dropRoute=(await call('POST','/routes?companyId=cut-a',{code:'R-DROP',name:'Drop route',notes:'',allowRepeatedPoints:false,steps:[points[1],points[3]].map(p=>({pointId:p.id})),cableIds:[drop.id]})).item;
  const dropEnd=(await call('GET',p(1))).ends.find(e=>e.cableId===drop.id);
  const midSplice=p(1)+'/midspan-splices',exact=(e,core)=>({...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]])),core});
  const pair=(cutId,cutSide,core)=>({cutId,cutSide,end:exact(dropEnd,core)});
  const pairs=[pair(cut.ids[0],'before',2),pair(cut.ids[1],'before',1)];
  await assert.rejects(call('POST',midSplice,{pairs},viewer),{status:403});
  await assert.rejects(call('GET',p(4)+'/midspan-splices',null,viewer),{status:404});
  await assert.rejects(call('POST',midSplice,{pairs:[pairs[0],{...pairs[1],end:{...pairs[1].end,routeRevision:dropRoute.revision+1}}]}),{status:409});
  assert.deepEqual((await call('GET',midSplice)).splices,[]);
  const localPanel=await call('POST',p(1)+'/panels',{code:'LOCAL',name:'Local panel',adapters:4,duplex:false});
  const terminate=core=>({a:{...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,dropEnd[k]])),first:core,last:core},b:{panelId:localPanel.id,panelFace:'rear',panelRevision:1,first:core,last:core}});
  if(process.env.FIBER_TEST_DATABASE_URL){
   const race=await Promise.allSettled([call('POST',midSplice,{pairs:[pair(cut.ids[0],'after',4)]}),call('POST',p(1)+'/batches',{connections:[terminate(4)]})]);
   assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal(race.find(x=>x.status==='rejected').reason.status,409);
   for(const l of (await call('GET',midSplice)).splices)await call('DELETE',midSplice+'/'+l.id);
   for(const l of (await call('GET',p(1))).links)await call('DELETE',p(1)+'/connections/'+l.id);
  }
  await call('POST',p(1)+'/batches',{connections:[terminate(2)]});
  await assert.rejects(call('POST',midSplice,{pairs:[pairs[1],pairs[0]]}),{status:409});
  assert.deepEqual((await call('GET',midSplice)).splices,[]);
  const occupied=(await call('GET',p(1))).links[0];await call('DELETE',p(1)+'/connections/'+occupied.id);
  const spliced=await call('POST',midSplice,{pairs});assert.equal(spliced.count,2);assert.equal(spliced.atomic,true);
  assert.equal((await call('GET',midSplice,null,viewer)).splices.length,2);
  await assert.rejects(call('POST',p(1)+'/batches',{connections:[terminate(2)]}),{status:409});
  await assert.rejects(call('DELETE',mid(1)+'/'+cut.ids[0]),{status:409});
  // Ordinary and midspan fusion positions compete for the same physical
  // slot; no termination or optical edge is created by a placement.
  const cas=await call('POST',p(1)+'/cassettes',{code:'MID-CAS',name:'Synthetic tray',capacity:4});
  const feeder=(await call('POST','/cables?companyId=cut-a',{code:'FEED',name:'Ordinary end',fiberType:'SM',routeColor:'#1257d5',notes:'',tubes:[4]})).item;
  await call('POST','/routes?companyId=cut-a',{code:'R-FEED',name:'Feed route',notes:'',allowRepeatedPoints:false,steps:[points[0],points[1]].map(p=>({pointId:p.id})),cableIds:[feeder.id]});
  const feedEnd=(await call('GET',p(1))).ends.find(e=>e.cableId===feeder.id),range=(e,n)=>({...Object.fromEntries(['cableId','endSide','routeId','routeRevision','stepId'].map(k=>[k,e[k]])),first:n,last:n});
  await call('POST',p(1)+'/links',{a:range(feedEnd,3),b:range(dropEnd,3)});
  const regular=(await call('GET',p(1))).links.find(l=>l.kind==='splice');
  const casPath=p(1)+'/cassettes',place=(id,pos,revision=0,ordinary=false,user=admin,point=1)=>call('PUT',p(point)+'/'+(ordinary?'cassette-positions':'midspan-cassette-positions')+'/'+id,{cassetteId:pos===null?null:cas.id,position:pos,revision,cassetteRevision:pos===null?null:1},user);
  await place(regular.id,1,0,true);
  await assert.rejects(place(spliced.ids[0],1),{status:409});
  await assert.rejects(place(spliced.ids[0],2,0,false,viewer),{status:403});
  await assert.rejects(place(spliced.ids[0],2,0,false,admin,2),{status:404});
  await place(spliced.ids[0],2);await assert.rejects(place(regular.id,2,1,true),{status:409});
  await assert.rejects(place(spliced.ids[0],3),{status:409});await assert.rejects(place(spliced.ids[0],5,1),{status:400});
  await assert.rejects(place(spliced.ids[0],1,1),{status:409});
  assert.deepEqual((await call('GET',casPath,null,viewer)).midspanPositions,[{linkId:spliced.ids[0],cassetteId:cas.id,position:2,revision:1}]);
  await assert.rejects(call('DELETE',casPath+'/'+cas.id+'?revision=1'),{status:409});
  await place(spliced.ids[0],3,1);
  assert.equal((await trace(0,1)).hops.find(h=>h.kind==='splice').cassette.position,3);
  assert.equal((await call('GET',p(3)+'/trace?'+new URLSearchParams({cableId:drop.id,endSide:'end',core:2}))).directions[0].hops.find(h=>h.kind==='splice').cassette.code,'MID-CAS');
  // Database-level conflicts, even without the serialized HTTP handler.
  await assert.rejects(pool.query('UPDATE fiber_planner_splice_positions SET position=3 WHERE link_id=$1',[regular.id]),e=>e.code==='23505');
  await assert.rejects(pool.query('UPDATE fiber_planner_midspan_splice_positions SET position=1 WHERE link_id=$1',[spliced.ids[0]]),e=>e.code==='23505');
  if(process.env.FIBER_TEST_DATABASE_URL){
   const race=await Promise.allSettled([pool.query('UPDATE fiber_planner_splice_positions SET position=4 WHERE link_id=$1',[regular.id]),pool.query('UPDATE fiber_planner_midspan_splice_positions SET position=4 WHERE link_id=$1',[spliced.ids[0]])]);
   assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal(race.find(x=>x.status==='rejected').reason.code,'23505');
  }
  await call('DELETE',p(1)+'/connections/'+regular.id);
  const forward=await trace(0,1);assert.deepEqual(forward.hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core,h.steps.map(s=>s.code)]),[['C12',1,['ORIGIN','PASS1']],['DROP',2,['PASS1','DEST']]]);
  assert.equal(forward.hops.find(h=>h.kind==='splice').midspan,true);
  const reverse=(await call('GET',p(3)+'/trace?'+new URLSearchParams({cableId:drop.id,endSide:'end',core:2}))).directions[0];
  assert.deepEqual(reverse.hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core,h.steps.map(s=>s.code)]),[['DROP',2,['DEST','PASS1']],['C12',1,['PASS1','ORIGIN']]]);
  assert.equal((await trace(3,1)).reason,'midspan-cut');
  const fromCut=await call('GET',p(1)+'/trace?'+new URLSearchParams({cutId:cut.ids[0],cutSide:'before'}),null,viewer);
  assert.deepEqual(fromCut.directions.map(d=>d.hops.find(h=>h.kind==='cable').code),['C12','DROP']);
  await assert.rejects(call('GET',p(2)+'/trace?'+new URLSearchParams({cutId:cut.ids[0],cutSide:'before'})),{status:404});
  const dropFacts=await call('GET','/cables/'+drop.id+'/cores');assert.deepEqual(dropFacts.connections.map(c=>c.core),[1,2]);
  assert.ok((await call('GET',reservations)).connections.some(c=>c.core===1&&c.endSide==='before'));
  await call('DELETE',midSplice+'/'+spliced.ids[0]);assert.equal((await call('GET',casPath)).midspanPositions.length,0);assert.equal((await trace(0,1)).reason,'midspan-cut');
  assert.equal((await call('GET',midSplice)).splices.length,1);
  await call('DELETE',midSplice+'/'+spliced.ids[1]);assert.equal((await read(1)).cuts.length,2);
  // A second cable passes through the same point but has no real end here.
  // Both independent cuts are explicitly recorded before attachment.
  const peer=(await call('POST','/cables?companyId=cut-a',{code:'PEER',name:'Independent passing cable',fiberType:'SM',routeColor:'#1257d5',notes:'',tubes:[12]})).item;
  const peerRoute=(await call('POST','/routes?companyId=cut-a',{code:'R-PEER',name:'Peer route',notes:'',allowRepeatedPoints:false,steps:[points[0],points[1],points[3]].map(p=>({pointId:p.id})),cableIds:[peer.id]})).item;
  const peerCandidate=(await read(1)).candidates.find(c=>c.cableId===peer.id);
  const peerCuts=await call('POST',mid(1),payload(peerCandidate,1,2));
  const cross=(a,as,b,bs)=>({cutId:a,cutSide:as,end:{cutId:b,cutSide:bs}});
  const crossed=[cross(cut.ids[0],'before',peerCuts.ids[1],'after'),cross(cut.ids[1],'before',peerCuts.ids[0],'after')];
  await assert.rejects(call('POST',midSplice,{pairs:crossed},viewer),{status:403});
  await assert.rejects(call('POST',midSplice,{pairs:[cross(cut.ids[0],'before',cut.ids[1],'after')]}),{status:400});
  await assert.rejects(call('POST',midSplice,{pairs:[cross(cut.ids[0],'before',peerCuts.ids[1],'after'),cross(peerCuts.ids[1],'after',cut.ids[1],'before')]}),{status:409});
  assert.equal((await call('GET',midSplice)).splices.length,0);
  const busyCut=await call('POST',midSplice,{pairs:[pair(peerCuts.ids[1],'after',4)]});
  await assert.rejects(call('POST',midSplice,{pairs:[crossed[1],crossed[0]]}),{status:409});assert.equal((await call('GET',midSplice)).splices.length,1);
  await call('DELETE',midSplice+'/'+busyCut.ids[0]);
  if(process.env.FIBER_TEST_DATABASE_URL){
   const race=await Promise.allSettled([call('POST',midSplice,{pairs:[crossed[0]]}),call('POST',midSplice,{pairs:[pair(peerCuts.ids[1],'after',4)]})]);
   assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal(race.find(x=>x.status==='rejected').reason.status,409);
   await call('DELETE',midSplice+'/'+race.find(x=>x.status==='fulfilled').value.ids[0]);
  }
  const both=await call('POST',midSplice,{pairs:crossed});assert.equal(both.atomic,true);assert.equal(both.count,2);
  const cutPairs=(await call('GET',midSplice,null,viewer)).splices;assert.equal(cutPairs.length,2);
  assert.ok(cutPairs.every(l=>l.kind==='midspan-cut-pair'&&!l.stale&&l.b.cutId));
  await place(both.ids[0],1);await place(both.ids[1],2);
  assert.equal((await trace(0,1)).hops.find(h=>h.kind==='splice').cassette.position,1);
  await place(both.ids[0],null,1);assert.equal((await trace(0,1)).hops.find(h=>h.kind==='splice').cassette,undefined);
  assert.equal((await call('GET',midSplice)).splices.find(l=>l.id===both.ids[1]).cassette.position,2);
  await assert.rejects(call('POST',midSplice,{pairs:[pair(peerCuts.ids[1],'after',4)]}),{status:409});
  await assert.rejects(call('DELETE',mid(1)+'/'+peerCuts.ids[1]),{status:409});
  const peerTrace=async(i,n)=>(await call('GET',p(i)+'/trace?'+new URLSearchParams({cableId:peer.id,endSide:i===0?'start':'end',core:n}))).directions[0];
  const hops=r=>r.hops.filter(h=>h.kind==='cable').map(h=>[h.code,h.core,h.steps.map(s=>s.code)]);
  assert.deepEqual(hops(await trace(0,1)),[['C12',1,['ORIGIN','PASS1']],['PEER',2,['PASS1','DEST']]]);
  assert.deepEqual(hops(await peerTrace(3,2)),[['PEER',2,['DEST','PASS1']],['C12',1,['PASS1','ORIGIN']]]);
  assert.equal((await peerTrace(0,2)).reason,'midspan-cut');
  assert.equal((await trace(3,1)).reason,'midspan-cut');
  assert.ok((await call('GET','/cables/'+peer.id+'/cores')).connections.some(c=>c.core===2&&c.endSide==='after'));
  await call('DELETE',midSplice+'/'+both.ids[0]);assert.equal((await trace(0,1)).reason,'midspan-cut');
  assert.ok((await peerTrace(3,1)).hops.some(h=>h.kind==='splice'));
  await call('PUT','/routes/'+peerRoute.id,{revision:peerRoute.revision,code:peerRoute.code,name:'Reviewed peer revision',notes:'',allowRepeatedPoints:false,steps:peerRoute.steps.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[peer.id]});
  assert.equal((await trace(0,2)).reason,'midspan-stale');assert.equal((await call('GET',midSplice)).splices[0].stale,true);
  await call('DELETE',midSplice+'/'+both.ids[1]);
  assert.deepEqual((await call('GET',casPath)).midspanPositions,[]);
  await call('DELETE',casPath+'/'+cas.id+'?revision=1');
  for(const id of peerCuts.ids)await call('DELETE',mid(1)+'/'+id);
  assert.equal((await read(1)).cuts.length,2);

  // A cut side can terminate on a numbered physical socket without
  // inventing a cable end or assuming front/rear continuity.
  const panelPair=(id,side,port,face='rear',revision=1,pid=localPanel.id)=>({cutId:id,cutSide:side,end:{panelId:pid,port,panelFace:face,panelRevision:revision}});
  const t1=panelPair(cut.ids[0],'before',2),t2=panelPair(cut.ids[1],'before',1);
  await assert.rejects(call('POST',midSplice,{pairs:[t1,t2]},viewer),{status:403});
  await assert.rejects(call('POST',midSplice,{pairs:[panelPair(cut.ids[0],'before',1,'unknown')]}),{status:400});
  await assert.rejects(call('POST',midSplice,{pairs:[panelPair(cut.ids[0],'before',1,'rear',1,panel.id)]}),{status:409});
  await assert.rejects(call('POST',midSplice,{pairs:[t1,panelPair(cut.ids[1],'before',5)]}),{status:409});
  await assert.rejects(call('POST',midSplice,{pairs:[t1,panelPair(cut.ids[1],'before',2)]}),{status:409});
  assert.equal((await call('GET',midSplice)).splices.length,0);
  await call('POST',p(1)+'/batches',{connections:[terminate(1)]});
  await assert.rejects(call('POST',midSplice,{pairs:[t1,t2]}),{status:409});
  assert.equal((await call('GET',midSplice)).splices.length,0);
  const oldTerm=(await call('GET',p(1))).links[0];await call('DELETE',p(1)+'/connections/'+oldTerm.id);
  if(process.env.FIBER_TEST_DATABASE_URL){
   // Competing attachment kinds also share a DB uniqueness arbiter.
   const race=await Promise.allSettled([call('POST',midSplice,{pairs:[t1]}),call('POST',p(1)+'/batches',{connections:[terminate(2)]})]);
   assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal(race.find(x=>x.status==='rejected').reason.status,409);
   for(const l of (await call('GET',midSplice)).splices)await call('DELETE',midSplice+'/'+l.id);
   for(const l of (await call('GET',p(1))).links)await call('DELETE',p(1)+'/connections/'+l.id);
  }
  const terminal=await call('POST',midSplice,{pairs:[t1,t2]});assert.equal(terminal.atomic,true);assert.equal(terminal.count,2);
  assert.ok((await call('GET',midSplice,null,viewer)).splices.every(l=>l.kind==='midspan-panel'&&l.b.panelId===localPanel.id&&!l.stale));
  await assert.rejects(place(terminal.ids[0],1),{status:404});
  await assert.rejects(call('POST',midSplice,{pairs:[pair(cut.ids[0],'before',4)]}),{status:409});
  // Independent SQL insert attempts must also lose the common claim.
  const rawTerminal='INSERT INTO fiber_planner_midspan_panel_links(id,company_id,point_id,cut_id,cut_side,panel_id,port,face) VALUES($1,$2,$3,$4,$5,$6,$7,$8)';
  await assert.rejects(pool.query(rawTerminal,[randomUUID(),'cut-a',points[1].id,cut.ids[0],'before',localPanel.id,3,'rear']),e=>e.code==='23505');
  await assert.rejects(pool.query(rawTerminal,[randomUUID(),'cut-a',points[1].id,cut.ids[0],'after',localPanel.id,2,'rear']),e=>e.code==='23505');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM fiber_planner_cut_attachment_claims WHERE panel_link_id=ANY($1::uuid[])',[terminal.ids])).rows[0].n,2);

  await assert.rejects(call('POST',p(1)+'/batches',{connections:[terminate(2)]}),{status:409});
  await assert.rejects(call('DELETE',p(1)+'/panels/'+localPanel.id+'?revision=1'),{status:409});
  await assert.rejects(call('DELETE',mid(1)+'/'+cut.ids[0]),{status:409});
  const fromPanel=async(port,face)=> (await call('GET',p(1)+'/trace?'+new URLSearchParams({panelId:localPanel.id,port,...(face?{face}:{})}),null,viewer)).directions[0];
  const atTerminal=await trace(0,1);assert.equal(atTerminal.reason,'panel');assert.deepEqual(atTerminal.hops.filter(h=>h.kind==='panel').map(h=>[h.port,h.face]),[[2,'rear']]);
  assert.deepEqual(hops(await fromPanel(2,'rear')),[['C12',1,['PASS1','ORIGIN']]]);
  assert.deepEqual(hops(await fromPanel(1,'rear')),[['C12',2,['PASS1','ORIGIN']]]);
  assert.equal((await trace(3,1)).reason,'midspan-cut');
  const frontTerm={...terminate(2),b:{...terminate(2).b,panelFace:'front'}};
  await call('POST',p(1)+'/batches',{connections:[frontTerm]});
  await assert.rejects(fromPanel(2),{status:409});
  const front=(await call('GET',p(1))).links[0];
  // Opposite faces do not join until the numbered adapter is documented.
  assert.equal((await trace(0,1)).reason,'panel');
  await call('PUT',p(1)+'/adapters/'+localPanel.id,{port:2,connected:true,revision:0,panelRevision:1});
  assert.deepEqual(hops(await trace(0,1)),[['C12',1,['ORIGIN','PASS1']],['DROP',2,['PASS1','DEST']]]);
  assert.deepEqual(hops((await call('GET',p(3)+'/trace?'+new URLSearchParams({cableId:drop.id,endSide:'end',core:2}))).directions[0]),[['DROP',2,['DEST','PASS1']],['C12',1,['PASS1','ORIGIN']]]);
  await call('DELETE',p(1)+'/connections/'+front.id);
  await call('PUT',p(1)+'/adapters/'+localPanel.id,{port:2,connected:false,revision:1,panelRevision:1});
  assert.ok((await call('GET',reservations)).connections.some(c=>c.core===1&&c.endSide==='before'));
  await call('PUT',p(1)+'/panels/'+localPanel.id,{code:'LOCAL',name:'Renamed panel',revision:1});
  await assert.rejects(call('POST',midSplice,{pairs:[panelPair(cut.ids[0],'after',3)]}),{status:409});
  assert.deepEqual(hops(await fromPanel(2,'rear')),[['C12',1,['PASS1','ORIGIN']]]);
  await call('DELETE',midSplice+'/'+terminal.ids[0]);assert.equal((await trace(0,1)).reason,'midspan-cut');
  await call('DELETE',midSplice+'/'+terminal.ids[1]);
  // Socket and cut-side claims were released, not the physical cut.
  const restored=await call('POST',midSplice,{pairs:[panelPair(cut.ids[0],'before',2,'rear',2)]});
  await call('DELETE',midSplice+'/'+restored.ids[0]);assert.equal((await read(1)).cuts.length,2);

  await assert.rejects(call('DELETE',mid(2)+'/'+cut.ids[0]),{status:404});
  await assert.rejects(call('DELETE',mid(1)+'/'+cut.ids[0],null,viewer),{status:403});
  await call('DELETE',mid(1)+'/'+cut.ids[0]);assert.deepEqual((await trace(0,1)).hops[0].steps.map(s=>s.code),['ORIGIN','PASS1','PASS2']);
  await assert.rejects(call('DELETE',mid(1)+'/'+cut.ids[0]),{status:404});
  // A changed route revision may not silently turn a recorded open into continuity.
  await call('PUT','/routes/'+route.id,{revision:route.revision,code:route.code,name:'Reviewed new revision',notes:'',allowRepeatedPoints:false,steps:actual.map(s=>({id:s.id,pointId:s.pointId})),cableIds:[cable.id]});
  const stale=await trace(0,2);assert.equal(stale.reason,'midspan-stale');assert.equal(stale.hops.length,0);assert.equal((await read(1)).cuts[0].stale,true);
  const staleFacts=await call('GET',reservations);assert.equal(staleFacts.cuts.every(c=>c.stale),true);
  await call('DELETE',reservations+'/'+reserved.ids[0]);
  assert.deepEqual((await call('GET',reservations)).reservations.map(r=>r.core),[3]);
  await assert.rejects(call('DELETE',reservations+'/'+reserved.ids[0]),{status:404});
  await call('DELETE',reservations+'/'+reserved.ids[1]);
  await call('DELETE',mid(1)+'/'+cut.ids[1]);assert.equal((await trace(0,2)).hops[0].steps.length,4);
  for(const c of (await read(2)).cuts)await call('DELETE',mid(2)+'/'+c.id);
  assert.equal((await read(1)).cuts.length+(await read(2)).cuts.length,0);
  assert.ok(audits.some(a=>a[1]==='fiber-planner.optical.midspan.cut'));
 }finally{await pool.end();}
});
