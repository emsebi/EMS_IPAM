// Synthetic Fiber assets only. Caller chooses an already-authorized company.
// This helper never changes a company, account, permission or another module.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
async function createFixture(api,companyId,background,mode='links',state={points:[],maps:[]}){
 const prefix='/api/fiber-planner',tag='CHECK-'+randomUUID().slice(0,8);
 const make=async(path,body)=>api('POST',prefix+path,body,201);
 const query='?'+new URLSearchParams({companyId});
 for(let i=0;i<(mode==='all'?3:2);i++){
  const p=(await make('/points'+query,{code:tag+'-P'+i,name:'Synthetic acceptance point '+i,kind:'building',status:'planned',location:'Acceptance fixture',notes:tag})).item;
  state.points.push(p);
 }
 for(let i=0;i<2;i++){
  let m=(await make('/maps'+query,{code:tag+'-M'+i,name:'Acceptance '+(i?'floor':'campus'),notes:tag,background})).item;state.maps.push(m);
  m=(await api('PUT',prefix+'/maps/'+m.id+'/placements',{revision:m.revision,placements:state.points.map((p,n)=>({pointId:p.id,x:.2+n*.3,y:.4}))})).item;state.maps[i]=m;
 }
 const [a,b,c]=state.points,[campus,floor]=state.maps;
 if(mode==='maps')return state;
 state.link=(await make('/maps/'+campus.id+'/links',{name:'Acceptance entrance',sourcePointId:a.id,targetMapId:floor.id,targetPointId:b.id,sourceRevision:campus.revision,targetRevision:floor.revision})).item;
 assert.equal((await api('GET',prefix+'/maps/'+floor.id+'/links')).items.find(x=>x.id===state.link.id)?.targetPointId,b.id);
 if(mode==='all'){
  await api('POST',prefix+'/geographic'+query,{pointId:a.id,revision:0,latitude:0,longitude:0});
  const cables=[];for(let i=0;i<2;i++)cables.push((await make('/cables'+query,{code:tag+'-C'+i,name:'Acceptance 96F '+i,fiberType:'SM',routeColor:'#3157d5',notes:tag,tubes:Array(8).fill(12)})).item);
  for(const [i,points] of [[a,b],[b,c]].entries())await make('/routes'+query,{code:tag+'-R'+i,name:'Acceptance route '+i,notes:tag,steps:points.map(p=>({pointId:p.id})),cableIds:[cables[i].id],allowRepeatedPoints:false});
  const end=(data,cable,side,first,last)=>{const e=data.ends.find(e=>e.cableId===cable.id&&e.endSide===side);assert.ok(e,'Eligible cable end');return {cableId:e.cableId,endSide:e.endSide,routeId:e.routeId,routeRevision:e.routeRevision,stepId:e.stepId,first,last};};
  const splice=await api('GET',prefix+'/optical/'+b.id);
  const g=await make('/optical/'+b.id+'/links',{a:end(splice,cables[0],'end',13,24),b:end(splice,cables[1],'start',1,12)});assert.equal(g.count,12);
  const panel=await make('/optical/'+c.id+'/panels',{code:tag+'-ODF',name:'Acceptance panel',adapters:12,duplex:true});
  const terminal=await api('GET',prefix+'/optical/'+c.id);
  const t=await make('/optical/'+c.id+'/links',{a:end(terminal,cables[1],'end',1,12),b:{panelId:panel.id,first:3,last:14,panelFace:'rear'}});assert.equal(t.count,12);
  const trace=await api('GET',prefix+'/optical/'+a.id+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'start',core:'13'}));
  const path=trace.directions.find(d=>d.reason==='panel');assert.ok(path,'Stored trace reaches panel');assert.deepEqual(path.hops.filter(h=>h.kind==='cable').map(h=>h.core),[13,1]);assert.equal(path.hops.at(-1).port,3);assert.equal(path.hops.at(-1).adapter,2);
  // Populate every new relation in the disposable restored database, then
  // retain these exact records through restart and rollback to the old module.
  const second=await make('/optical/'+c.id+'/panels',{code:tag+'-ODF2',name:'Acceptance destination',adapters:12,duplex:true});
  const savedPanels=(await api('GET',prefix+'/optical/'+c.id)).panels;
  assert.equal(savedPanels.find(p=>p.id===panel.id).revision,1);assert.equal(savedPanels.find(p=>p.id===second.id).revision,1);
  await api('PUT',prefix+'/optical/'+c.id+'/panels/'+second.id,{code:tag+'-ODF2',name:'Reviewed destination',revision:1});
  await make('/optical/'+c.id+'/patch-cords',{code:tag+'-PC',name:'Acceptance patch cord',fiberType:'SM',lengthM:2,connectorA:'SC/UPC',connectorB:'SC/UPC',a:{panelId:panel.id,port:3,panelFace:'front',panelRevision:1},b:{panelId:second.id,port:5,panelFace:'front',panelRevision:2}});
  for(const [item,port,revision] of [[panel,3,1],[second,5,2]])await api('PUT',prefix+'/optical/'+c.id+'/adapters/'+item.id,{port,connected:true,revision:0,panelRevision:revision});
  const connected=(await api('GET',prefix+'/optical/'+a.id+'/trace?'+new URLSearchParams({cableId:cables[0].id,endSide:'start',core:'13'}))).directions[0];
  assert.equal(connected.reason,'unconnected');assert.equal(connected.hops.filter(h=>h.kind==='patch-cord').length,1);assert.equal(connected.hops.filter(h=>h.kind==='adapter').length,2);assert.equal(connected.hops.at(-1).panelId,second.id);assert.equal(connected.hops.at(-1).port,5);
  const reload=await api('GET',prefix+'/optical/'+c.id+'/adapters');assert.equal(reload.adapters.filter(x=>x.connected).length,2);
  state.opticalChecked=true;
 }
 return state;
}
async function cleanupFixture(api,state){
 // Only objects returned by this invocation; never delete by prefix or search.
 assert.ok(!state.opticalChecked,'Optical fixtures belong only to the disposable clone');
 for(const m of [...state.maps].reverse()){
  const current=(await api('GET','/api/fiber-planner/maps/'+m.id)).item;
  assert.equal(current.code,m.code);assert.equal(current.revision,m.revision);
  await api('DELETE','/api/fiber-planner/maps/'+m.id,{revision:m.revision});
 }
 for(const p of [...state.points].reverse()){
  const current=(await api('GET','/api/fiber-planner/points/'+p.id)).item;
  assert.equal(current.code,p.code);assert.equal(current.revision,p.revision);
  await api('DELETE','/api/fiber-planner/points/'+p.id,{revision:p.revision});
 }
}
const background="data:image/png;base64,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";
module.exports={createFixture,cleanupFixture,background};
