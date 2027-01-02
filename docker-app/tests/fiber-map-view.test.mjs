import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultView,validView,cameraForView,viewForCamera,viewPreference,projectOpticalTrace} from '../../modules/fiber-planner/public/map-view.mjs';
const image={width:800,height:500};
test('image center and relative zoom survive desktop, narrow and fullscreen resizing',()=>{
 const view={x:.37,y:.68,zoom:2.5};
 for(const [w,h] of [[1000,500],[380,620],[1920,1080]]){
  const camera=cameraForView(view,image,w,h),restored=viewForCamera(camera,image,w,h);
  for(const key of ['x','y','zoom'])assert.ok(Math.abs(restored[key]-view[key])<1e-12);
  assert.ok(Math.abs((w/2-camera.x)/camera.scale-image.width*view.x)<1e-10);
 }
 assert.deepEqual(viewForCamera({x:-1e8,y:1e8,scale:1},image,800,500),{x:9,y:-8,zoom:1});
});
test('view preferences are separate by account, company, map and image dimensions',()=>{
 const values=new Map(),storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},options={storage,userId:'admin',companyId:'one',mapId:'map',image};
 const pref=viewPreference(options),view={x:.3,y:.7,zoom:2};assert.equal(pref.write(view),true);assert.deepEqual(pref.read(),view);
 for(const difference of [{userId:'viewer'},{companyId:'two'},{mapId:'other'},{image:{width:1000,height:500}}])assert.deepEqual(viewPreference({...options,...difference}).read(),defaultView());
 assert.deepEqual(viewPreference({...options,userId:''}).read(),defaultView());
 assert.equal(viewPreference({...options,userId:''}).write(view),false);
 assert.equal(values.size,1);assert.deepEqual(JSON.parse([...values.values()][0]),{version:1,width:800,height:500,...view});
});
test('malformed, unbounded and unavailable browser storage fall back without stopping map interaction',()=>{
 for(const value of [null,{}, {x:NaN,y:1,zoom:1},{x:0,y:Infinity,zoom:1},{x:0,y:0,zoom:0},{x:10,y:0,zoom:1}])assert.ok(!validView(value));
 let errors=0,raw='invalid';const storage={getItem:()=>raw,setItem:()=>{throw new Error('QuotaExceeded');}};
 const pref=viewPreference({storage,userId:'u',companyId:'c',mapId:'m',image,onError:()=>errors++});
 for(const value of ['invalid','null',JSON.stringify({version:2,...defaultView()}),JSON.stringify({version:1,x:1e30,y:0,zoom:1})]){raw=value;assert.deepEqual(pref.read(),defaultView());}
 assert.equal(pref.write(defaultView()),false);assert.equal(errors,5);
 const denied=viewPreference({storage:{getItem(){throw new Error('SecurityError');}},userId:'u',companyId:'c',mapId:'m',image,onError:()=>errors++});assert.deepEqual(denied.read(),defaultView());assert.equal(errors,6);
});

test('optical map trace follows adjacent step IDs and reverses saved geometry; no shortcut or cross-scope projection',()=>{
 const points=['A','B','C','D'].map((pointId,i)=>({pointId,code:pointId,x:.1+i*.2,y:.4}));
 const steps=points.map(p=>({pointId:p.pointId,stepId:'step-'+p.pointId}));
 const trace={companyId:'one',mapChoices:[{id:'map'},{id:'map2'}],directions:[{hops:[{kind:'cable',routeId:'r',routeRevision:3,cableId:'c',code:'C',core:4,coreColor:'brown',steps:[...steps].reverse()}]}]};
 const map={id:'map',companyId:'one',revision:2,placements:points};
 const bend1={x:.49,y:.22},bend2={x:.61,y:.3};
 const g={mapId:'map',companyId:'one',mapRevision:2,routeId:'r',routeRevision:3,stale:false,segments:[{fromStepId:'step-C',toStepId:'step-D',bends:[bend1,bend2]}]};
 let r=projectOpticalTrace(trace,map,new Map([['r',g]]));
 assert.equal(r.segments.length,3);assert.equal(r.schematic,2);assert.equal(r.segments[0].color,'brown');
 assert.deepEqual(r.segments[0].points,[points[3],bend2,bend1,points[2]]);
 assert.equal(r.segments[0].schematic,false);
 r=projectOpticalTrace(trace,{...map,placements:[points[0],points[2]]},new Map([['r',g]]));
 assert.equal(r.segments.length,0);assert.equal(r.missing,3);
 r=projectOpticalTrace(trace,map,new Map([['r',{...g,routeRevision:2}]]));
 assert.equal(r.stale,3);assert.equal(r.segments.length,0);
 r=projectOpticalTrace(trace,map,new Map([['r',{...g,stale:true}]]));
 assert.equal(r.stale,3);assert.equal(r.segments.length,0);
 r=projectOpticalTrace(trace,{...map,companyId:'two'},new Map([['r',g]]));
 assert.equal(r.segments.length,0);assert.equal(r.markers.length,0);
});

test('geographic optical overlay uses authorized consecutive visits and shared physical IDs only',async()=>{
 const {projectGeographicTrace,traceMapDestinations,GEO_TRACE_CHOICE}=await import('../../modules/fiber-planner/public/geo-trace.mjs');
 const point=(id,lat)=>({id,code:id,name:id,latitude:lat,longitude:10});
 const geoPositions=[point('A',20),point('B',20.01),point('D',20.03),point('unrelated',20.01)];
 const trace={geoPositions,mapChoices:[{id:'floor',pointIds:['B','D']},{id:'same-coordinates',pointIds:['unrelated']}],directions:[{hops:[{kind:'cable',cableId:'c1',core:1,coreColor:'blue',steps:['A','B','C','D'].map(id=>({pointId:id,stepId:'one-'+id}))}]},{hops:[{kind:'cable',cableId:'c2',core:2,coreColor:'orange',steps:['D','B'].map(id=>({pointId:id,stepId:'two-'+id}))}]}]};
 const r=projectGeographicTrace(trace);
 assert.deepEqual(r.points.map(p=>p.id),['A','B','D']);
 assert.deepEqual(r.segments.map(s=>[s.from,s.to,s.color,s.direction]),[['A','B','blue',0],['D','B','orange',1]]);
 assert.equal(r.missing,2);
 assert.deepEqual(traceMapDestinations(trace,'B',GEO_TRACE_CHOICE).map(m=>m.id),['floor']);
 assert.deepEqual(traceMapDestinations(trace,'B','floor').map(m=>m.id),[GEO_TRACE_CHOICE]);
 assert.deepEqual(traceMapDestinations(trace,'C',GEO_TRACE_CHOICE),[]);
 const reverse={...trace,directions:[{hops:[{...trace.directions[0].hops[0],steps:[...trace.directions[0].hops[0].steps].reverse()}]}]};
 assert.deepEqual(projectGeographicTrace(reverse).segments.map(s=>[s.fromStep,s.toStep]),[['one-B','one-A']]);
});
