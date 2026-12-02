import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {migrateDatabase,migrateModuleSchemas} from '../server/migrations.mjs';
import {createModule} from '../../modules/link-planner/backend/index.mjs';
import {coordinate,greatCircleMeters,normalizeInput,radioBudget,assessTerrain,interpolateGreatCircle,fitGeoPoints,requiredOppositeTower,terrainElevationSummary,geoProject,geoUnproject} from '../../modules/link-planner/public/model.mjs';

import {RADIO_BRANDS,RADIO_PROFILES,radioById,protocolOverlap,estimateRadioCapacity} from '../../modules/link-planner/public/radio-profiles.mjs';
import {RF_REFERENCE_REVISION,rfReferenceChoices,applyRfReference,appliedRfReference} from '../../modules/link-planner/public/rf-reference.mjs';

const coords={a:{latitude:35.6,longitude:51.3},b:{latitude:35.65,longitude:51.35}};
const valid=()=>normalizeInput({...coords,siteA:{building:0,tower:15,mount:2},siteB:{building:5,tower:12,mount:1},frequencyGHz:5.8,txDbm:22,gainA:27,gainB:27,lossA:1,lossB:1,sensitivityDbm:-80});

test('Link Planner is a separate admin-only panel using module contract v1',async()=>{
  const manifest=JSON.parse(await fs.readFile(new URL('../../modules/link-planner/module.json',import.meta.url),'utf8'));
  assert.equal(manifest.navigation.panel,true);assert.deepEqual(manifest.roles,['admin']);
  assert.equal(manifest.backend,'backend/index.mjs');
  const text=await fs.readFile(new URL('../../modules/link-planner/public/index.mjs',import.meta.url),'utf8');
  assert.match(text,/createUi/);assert.match(text,/openPage/);
  assert.doesNotMatch(text,/ssh2|radius-ops|pingMany/);
});
test('WGS84 distance and location validation preserve missing instead of pretending zero',()=>{
  assert.ok(Math.abs(greatCircleMeters({latitude:0,longitude:0},{latitude:0,longitude:1})-111195)<2);
  assert.ok(Math.abs(greatCircleMeters({latitude:0,longitude:179.9},{latitude:0,longitude:-179.9})-22239)<10);
  assert.throws(()=>coordinate('',-90,90,'latitude'),/required/);
  assert.throws(()=>normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:0}}),/between 10 m/);
  assert.throws(()=>normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:10}}),/300 km/);
  assert.throws(()=>normalizeInput({...coords,frequencyGHz:105}),/Frequency/);
  const points=interpolateGreatCircle({latitude:0,longitude:179.95},{latitude:0,longitude:-179.95},81);
  assert.equal(points.length,81);assert.ok(Math.abs(points[40].longitude)>179.9);
  assert.ok(fitGeoPoints(points,900,540).zoom>3);
});
test('map projection round-trip preserves longitude in both hemispheres',()=>{
 for (const point of [
  {latitude:35.783831,longitude:50.981214},
  {latitude:35.783831,longitude:-129.018786},
  {latitude:0,longitude:0},
  {latitude:-33.86,longitude:151.21},
  {latitude:35.6,longitude:51.3},
 ]) {
  for (const zoom of [2,8,14]) {
   const position=geoProject(point.latitude,point.longitude,zoom);
   const recovered=geoUnproject(position.x,position.y,zoom);
   assert.ok(Math.abs(recovered.latitude-point.latitude)<1e-7,JSON.stringify({point,recovered,zoom}));
   assert.ok(Math.abs(recovered.longitude-point.longitude)<1e-7,JSON.stringify({point,recovered,zoom}));
  }
 }
});

test('terrain elevation summary shows sampled net difference, range and highest point without filling gaps',()=>{
 const samples=[{groundM:100,distanceKm:0},{groundM:160,distanceKm:1},{groundM:130,distanceKm:2},{groundM:145,distanceKm:3}];
 assert.deepEqual(terrainElevationSummary(samples),{
  startM:100,endM:145,deltaM:45,minM:100,maxM:160,reliefM:60,
  ascentM:75,descentM:30,highestAtKm:1,sampleCount:4
 });
 assert.equal(terrainElevationSummary([{groundM:100,distanceKm:0},{groundM:null,distanceKm:1}]),null);
 assert.equal(terrainElevationSummary([]),null);
});

test('budget formula FSPL, EIRP, RX and margin are mathematical estimates not throughput',()=>{
  const p=normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:0.089932},frequencyGHz:5.8,txDbm:20,gainA:27,gainB:27,lossA:1,lossB:1,otherLoss:0,sensitivityDbm:-80});
  const result=radioBudget(p);
  assert.ok(Math.abs(result.distanceKm-10)<.01);
  assert.ok(Math.abs(result.fsplDb-127.72)<.2);
  assert.ok(Math.abs(result.eirpDbm-46)<.001);
  assert.ok(Math.abs(result.rxDbm-(-55.72))<.2);
  assert.ok(Math.abs(result.marginDb-24.28)<.2);
  assert.equal('throughput' in result,false);
});
test('independent RF directions expose a weak return path and swap sites consistently',()=>{
 const p=normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:0.089932},frequencyGHz:5.8,
   txDbm:22,txBDbm:0,gainA:24,gainB:30,lossA:2,lossB:4,otherLoss:3,sensitivityDbm:-80,sensitivityADbm:-70});
 const b=radioBudget(p);
 assert.equal(b.eirpDbm,44);assert.equal(b.reverse.eirpDbm,26);
 assert.ok(Math.abs(b.rxDbm+60.72)<.2);assert.ok(Math.abs(b.reverse.rxDbm+82.72)<.2);
 assert.ok(b.marginDb>19&&b.reverse.marginDb< -12);
 assert.equal(b.minimumMarginDb,b.reverse.marginDb);assert.equal(b.limitingDirection,'b-to-a');
 const swapped=radioBudget(normalizeInput({...p,a:p.b,b:p.a,txDbm:p.txBDbm,txBDbm:p.txDbm,
   gainA:p.gainB,gainB:p.gainA,lossA:p.lossB,lossB:p.lossA,sensitivityDbm:p.sensitivityADbm,sensitivityADbm:p.sensitivityDbm}));
 assert.equal(swapped.rxDbm,b.reverse.rxDbm);assert.equal(swapped.marginDb,b.reverse.marginDb);
 assert.equal(swapped.reverse.marginDb,b.marginDb);assert.equal(swapped.minimumMarginDb,b.minimumMarginDb);
 assert.equal(swapped.limitingDirection,'a-to-b');
 const symmetric=radioBudget({...p,txBDbm:p.txDbm,sensitivityADbm:p.sensitivityDbm});
 assert.equal(symmetric.reverse.rxDbm,symmetric.rxDbm);assert.equal(symmetric.limitingDirection,'equal');
});
test('missing reverse parameters remain unknown in legacy scenarios and partially supplied budgets',()=>{
 for(const missing of [undefined,null,'','  ']){
  const p=normalizeInput({...valid(),txBDbm:missing,sensitivityADbm:missing}),b=radioBudget(p);
  assert.equal(p.txBDbm,null);assert.equal(p.sensitivityADbm,null);
  assert.deepEqual(b.reverse,{eirpDbm:null,rxDbm:null,marginDb:null});
  assert.equal(b.minimumMarginDb,null);assert.equal(b.limitingDirection,null);assert.ok(Number.isFinite(b.marginDb));
 }
 const txOnly=radioBudget(normalizeInput({...valid(),txBDbm:'0'}));
 assert.ok(Number.isFinite(txOnly.reverse.rxDbm));assert.equal(txOnly.reverse.marginDb,null);assert.equal(txOnly.minimumMarginDb,null);
 const rxOnly=radioBudget(normalizeInput({...valid(),sensitivityADbm:-75}));
 assert.deepEqual(rxOnly.reverse,{eirpDbm:null,rxDbm:null,marginDb:null});
 for(const [key,invalid] of [['txBDbm',61],['txBDbm',-51],['sensitivityADbm',-151],['sensitivityADbm',-19]])
  assert.throws(()=>normalizeInput({...valid(),[key]:invalid}),{status:400});
 for(const key of ['txBDbm','sensitivityADbm'])for(const invalid of [true,[],{},Infinity,'bad'])
  assert.throws(()=>normalizeInput({...valid(),[key]:invalid}),{status:400});
});
test('terrain clearance requires every sample; Earth bulge and 60% Fresnel may block long spans',()=>{
  const near=normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:0.09},siteA:{tower:12},siteB:{tower:12},frequencyGHz:5.8});
  const clear=assessTerrain(near,Array(81).fill(100));
  assert.equal(clear.status,'clear');
  assert.ok(clear.samples[40].fresnelM>10);
  assert.ok(clear.maxEarthBulgeM>0);
  const low=normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:0.9},siteA:{tower:12},siteB:{tower:12},frequencyGHz:5.8});
  const blocked=assessTerrain(low,Array(81).fill(100));
  assert.equal(blocked.status,'obstructed');
  assert.ok(blocked.recommendedRaiseBothM>100);
  const missing=Array(81).fill(100);missing[37]=null;
  assert.equal(assessTerrain(near,missing).status,'unavailable');
  assert.equal(assessTerrain(near,[]).status,'unavailable');
});

test('tower height: with A fixed at 20 m, solve required B independently, subtract B building and mount',()=>{
  const p=normalizeInput({a:{latitude:0,longitude:0},b:{latitude:0,longitude:0.09},
    siteA:{building:0,tower:20,mount:0},siteB:{building:0,tower:0,mount:0},frequencyGHz:5.8});
  const terrain=Array(81).fill(100);
  const result=requiredOppositeTower(p,terrain,'a');
  assert.equal(result.status,'ok');
  assert.ok(result.requiredTowerM>0);
  assert.ok(result.requiredTowerM<30);
  const changed=structuredClone(p);changed.siteB.tower=result.requiredTowerM+0.01;
  assert.ok(assessTerrain(changed,terrain).worst.clearanceM> -0.01);
  const shorter=structuredClone(p);shorter.siteB.tower=Math.max(0,result.requiredTowerM-2);
  assert.equal(assessTerrain(shorter,terrain).status,'obstructed');
  const raisedBuilding=structuredClone(p);raisedBuilding.siteB.building=3;
  assert.ok(requiredOppositeTower(raisedBuilding,terrain,'a').requiredTowerM<=result.requiredTowerM);
  assert.equal(requiredOppositeTower(p,terrain,'b').status,'ok');
  const missing=[...terrain];missing[20]=null;
  assert.equal(requiredOppositeTower(p,missing,'a').status,'unavailable');
});
test('curated equipment types, common IEEE PHY and honest non-prediction of measured throughput',()=>{
  for(const brand of ['MikroTik','Mimosa','Ericsson','Huawei','RACOM'])
    assert.ok(RADIO_BRANDS.includes(brand),'Missing brand '+brand);
  for(const p of RADIO_PROFILES.filter(p=>p.id!=='custom'))assert.ok(p.source.startsWith('https://'),'Reference source required');
  assert.ok(protocolOverlap('mt-lhg5ac','mt-lhgxl5ac').includes('802.11ac'));
  assert.ok(!protocolOverlap('mt-lhg5','mt-lhg5ac').includes('802.11ac'));
  assert.deepEqual(protocolOverlap('mim-c5c','rc-ray3-17'),[]);
  assert.equal(radioById('mt-lhg5ac').antennaGainDbi,24.5);
  const input=normalizeInput({...coords,radioA:'mt-lhg5ac',radioB:'mt-lhg5ac',
    protocol:'802.11ac',channelWidthMHz:80,spatialStreams:2});
  const b=radioBudget(input),capacity=estimateRadioCapacity(input,b);
  assert.equal(capacity.status,'reference');
  assert.ok(Math.abs(capacity.phyCeilingMbps-866.6)<.2);
  assert.equal(capacity.modulation,'256QAM 5/6');
  assert.equal(capacity.actualThroughputMbps,null);
  const incompatible=estimateRadioCapacity({...input,radioA:'mim-c5c',radioB:'rc-ray3-17'},b);
  assert.equal(incompatible.status,'incompatible');
  const microwave=estimateRadioCapacity({...input,radioA:'rc-ray3-17',radioB:'rc-ray3-17',
    protocol:'Digital microwave ACM',modulation:'256QAM',channelWidthMHz:28},b);
  assert.equal(microwave.status,'reference');
  assert.equal(microwave.idealRawUpperMbps,224);
  assert.equal(microwave.actualThroughputMbps,null);
  const mixed=estimateRadioCapacity({...input,radioA:'rc-ray3-17',radioB:'er-6600',
    protocol:'Digital microwave ACM',modulation:'256QAM',channelWidthMHz:28},b);
  assert.equal(mixed.status,'unverified');
  assert.equal(mixed.idealRawUpperMbps,undefined);
});

test('manufacturer reference copies a common published mode to both sites without predicting throughput',()=>{
 const input=normalizeInput({...valid(),radioA:'mt-lhg5ac',radioB:'mt-lhgxl5ac',protocol:'802.11ac'}),before=structuredClone(input);
 const changed=applyRfReference(input,'mcs9'),ref=appliedRfReference(changed);
 assert.deepEqual(input,before,'Preview/apply helper must not mutate current manual values');
 assert.equal(changed.txDbm,18);assert.equal(changed.txBDbm,18);
 assert.equal(changed.sensitivityDbm,-70);assert.equal(changed.sensitivityADbm,-70);
 assert.equal(changed.gainA,input.gainA);assert.equal(changed.gainB,input.gainB);assert.deepEqual(changed.a,input.a);
 assert.equal(ref.mode,'mcs9');assert.equal(ref.revision,RF_REFERENCE_REVISION);
 assert.equal(ref.a.productCode,'RBLHGG-5acD');assert.equal(ref.b.productCode,'RBLHGG-5acD-XL');
 assert.equal(ref.a.source,'https://mikrotik.com/product/lhg_5_ac');
 assert.equal(ref.b.source,'https://mikrotik.com/product/lhg_xl_5_ac');
 assert.equal(ref.status,'conditional-reference');
 assert.deepEqual(ref.conditions,{channelWidthMHz:null,spatialStreams:null,ber:null});
 assert.equal(estimateRadioCapacity(changed,radioBudget(changed)).actualThroughputMbps,null);
 for(const [mode,protocol,tx,rx] of [['ofdm6','802.11a',25,-96],['ofdm54','802.11a',21,-80],['mcs0','802.11n',25,-96],['mcs7','802.11ac',20,-75]]){
  const p=applyRfReference({...input,protocol},mode);
  assert.equal(p.txDbm,tx);assert.equal(p.txBDbm,tx);assert.equal(p.sensitivityDbm,rx);assert.equal(p.sensitivityADbm,rx);
 }
});
test('RF references reject unsupported combinations and stop attribution after manual edits or stale revisions',()=>{
 const input=normalizeInput({...valid(),radioA:'mt-lhg5ac',radioB:'mt-lhgxl5ac',protocol:'802.11ac'});
 for(const overrides of [{radioA:'custom'},{radioB:'mt-lhg5'},{radioA:'constructor'},{radioB:'__proto__'},
   {protocol:'RouterOS NV2'},{frequencyGHz:2.4},{frequencyGHz:5.9},{frequencyGHz:''}]){
  assert.deepEqual(rfReferenceChoices({...input,...overrides}),[]);
  assert.throws(()=>applyRfReference({...input,...overrides},'mcs9'),/No common RF reference/);
 }
 assert.deepEqual(rfReferenceChoices({...input,protocol:'802.11n'}).map(r=>r.id),['mcs0','mcs7']);
 const applied=applyRfReference(input,'mcs9');
 assert.deepEqual(appliedRfReference(normalizeInput(JSON.parse(JSON.stringify(applied)))),appliedRfReference(applied));
 for(const overrides of [{txDbm:19},{txBDbm:19},{sensitivityADbm:-71},{sensitivityDbm:-71},
   {rfReferenceRevision:'old'},{rfReferenceMode:'unknown'},{radioB:'custom'},{protocol:'802.11n'}])
  assert.equal(appliedRfReference({...applied,...overrides}),null);
});

test('module-only DB migration, validation, user scoping, scenario CRUD and terrain service bounded to fixed provider',async()=>{
 const db=new PGlite();
 const q=async(sql,params)=>{const r=params?.length?await db.query(sql,params):(await db.exec(sql)).at(-1);return {...r,rows:r?.rows||[],rowCount:r?.rowCount??r?.affectedRows??r?.rows?.length??0};};
 const pool={query:q,connect:async()=>({query:q,release(){}})};
 const calls=[],audit=[],admin={id:'1',role:'admin'},viewer={id:'2',role:'viewer'};
 const mockFetch=async(url,options)=>{
   calls.push({url,method:options.method});
   assert.ok(url.startsWith('https://api.opentopodata.org/v1/srtm90m?'));
   assert.equal(new URL(url).searchParams.get('samples'),'81');
   return {ok:true,json:async()=>({status:'OK',results:Array.from({length:81},(_,i)=>({elevation:100+i*.25}))})};
 };
 const ctx={pool,terrainFetch:mockFetch,json:(_res,code,data)=>({...data,httpCode:code}),readBody:async req=>req.body,
   requireAdmin:u=>{if(u.role!=='admin')throw Object.assign(new Error('Forbidden'),{status:403});},
   requireModuleAccess:async()=>{},audit:async(...args)=>audit.push(args)};
 try{
   await migrateDatabase(pool);
   const root=fileURLToPath(new URL('../../modules/link-planner/',import.meta.url));
   let m=await migrateModuleSchemas(pool,[{id:'link-planner',dir:root}]);assert.deepEqual(m.failed,[]);assert.equal(m.applied.length,1);
   m=await migrateModuleSchemas(pool,[{id:'link-planner',dir:root}]);assert.deepEqual(m.applied,[]);
   const api=createModule(ctx);
   const invoke=(method,path,body,user=admin,res={})=>api.handle({method,body},res,new URL('http://local'+path),user);
   assert.equal(api.match({},new URL('http://local/api/link-planner/terrain')),true);
   await assert.rejects(invoke('GET','/api/link-planner/scenarios',undefined,viewer),{status:403});
   await assert.rejects(invoke('POST','/api/link-planner/scenarios',{name:'',config:valid()}),{status:400});
   await assert.rejects(invoke('POST','/api/link-planner/scenarios',{name:'Bad',config:{a:{latitude:0},b:{latitude:2}}}),{status:400});
   await assert.rejects(invoke('POST','/api/link-planner/scenarios',{name:'Invalid reverse RF',config:{...valid(),txBDbm:61}}),{status:400});
   const created=await invoke('POST','/api/link-planner/scenarios',{name:'Roof to tower',config:{...valid(),txBDbm:0,sensitivityADbm:-70}});
   assert.equal(created.httpCode,201);
   const id=created.item.id;
   assert.ok(id);
   assert.equal((await invoke('GET','/api/link-planner/scenarios')).items.length,1);
   assert.equal((await invoke('GET','/api/link-planner/scenarios/'+id)).item.name,'Roof to tower');
   const loaded=(await invoke('GET','/api/link-planner/scenarios/'+id)).item.config;
   assert.equal(loaded.txBDbm,0);assert.equal(loaded.sensitivityADbm,-70);
   assert.equal(radioBudget(loaded).limitingDirection,'b-to-a');
   const referenceConfig=applyRfReference({...valid(),radioA:'mt-lhg5ac',radioB:'mt-lhgxl5ac',protocol:'802.11ac'},'mcs9');
   const reference=await invoke('POST','/api/link-planner/scenarios',{name:'Published RF reference',config:referenceConfig});
   const savedReference=(await invoke('GET','/api/link-planner/scenarios/'+reference.item.id)).item.config;
   assert.equal(savedReference.rfReferenceMode,'mcs9');assert.equal(savedReference.rfReferenceRevision,RF_REFERENCE_REVISION);
   assert.equal(savedReference.txBDbm,18);assert.equal(savedReference.sensitivityADbm,-70);
   assert.deepEqual(appliedRfReference(savedReference),appliedRfReference(referenceConfig));
   await invoke('DELETE','/api/link-planner/scenarios/'+reference.item.id);
   const qs=new URLSearchParams({latA:'35.6',lonA:'51.3',latB:'35.65',lonB:'51.35'});
   const one=await invoke('GET','/api/link-planner/terrain?'+qs);
   assert.equal(one.elevations.length,81);assert.equal(one.dataset,'srtm90m');
   assert.equal(calls.length,1);
   assert.equal((await invoke('GET','/api/link-planner/terrain?'+qs)).cached,true);
   assert.equal(calls.length,1);
   await assert.rejects(invoke('GET','/api/link-planner/terrain?latA=80&lonA=1&latB=80.2&lonB=1.2'),{status:422});
   await assert.rejects(invoke('GET','/api/link-planner/terrain?latA=35.6&lonA=51.3&latB=35.7&lonB=51.3'),{status:429});
   const frame={writeHead(code,headers){this.code=code;this.headers=headers;},end(body){this.body=body.toString();}};
   await invoke('GET','/api/link-planner/map',undefined,admin,frame);
   assert.equal(frame.code,200);assert.match(frame.body,/map-frame.mjs/);
   assert.match(frame.headers['Content-Security-Policy'],/frame-ancestors 'self'/);
   assert.match(frame.headers['Content-Security-Policy'],/tile.openstreetmap.org/);
   assert.equal(frame.headers['Referrer-Policy'],'strict-origin-when-cross-origin');
   assert.notEqual(frame.headers['Referrer-Policy'],'no-referrer');
   await assert.rejects(invoke('GET','/api/link-planner/map',undefined,viewer),{status:403});
   await invoke('DELETE','/api/link-planner/scenarios/'+id);
   assert.equal((await invoke('GET','/api/link-planner/scenarios')).items.length,0);
   assert.equal(audit.length,4);
 }finally{await db.close();}
});

test('Printable report is offline, escaped, bilingual and only charts verified terrain',async()=>{
 const {buildPrintableReport}=await import('../../modules/link-planner/public/print-report.mjs');
 const config=valid(),budget=radioBudget(config);
 const report={name:'<script>alert(1)</script>',generatedAt:'2026-12-01T00:00:00Z',config,budget,capacityReference:{modelA:'A',modelB:'B',note:'<img onerror=alert(1)>',phyCeilingMbps:400}};
 const html=buildPrintableReport(report,'fa');
 assert.match(html,/dir="rtl"/);assert.match(html,/&lt;script&gt;/);
 assert.doesNotMatch(html,/<script>|<img onerror|<svg/);
 assert.match(html,/تأیید نشده/);assert.match(html,/default-src 'none'/);
 const samples=Array(81).fill(100);
 const terrain={dataset:'srtm90m',source:'test',samples,clearance:assessTerrain(config,samples)};
 const complete=buildPrintableReport({...report,terrain},'en');
 assert.match(complete,/<svg /);assert.match(complete,/Terrain samples/);
 assert.match(complete,/Not calculated/);assert.match(complete,/Save as PDF/);
 assert.match(complete,/Unknown — reverse TX\/sensitivity not supplied/);
 assert.match(complete,/<h2>B → A<\/h2>/);
 const directional=normalizeInput({...config,txBDbm:-10,sensitivityADbm:-65});
 const both=buildPrintableReport({...report,config:directional,budget:radioBudget(directional)},'en');
 assert.match(both,/Limiting direction<\/th><td>B → A/);
 assert.match(both,/TX power \(dBm\)<\/th><td>-10.00/);
 assert.ok(both.includes(radioBudget(directional).minimumMarginDb.toFixed(2)));
 assert.doesNotMatch(both,/Unknown — reverse TX/);
 const refConfig=applyRfReference({...config,radioA:'mt-lhg5ac',radioB:'mt-lhgxl5ac',protocol:'802.11ac'},'mcs9');
 const refReport={...report,config:refConfig,budget:radioBudget(refConfig),rfReference:appliedRfReference(refConfig)};
 const sourced=buildPrintableReport(refReport,'en');
 assert.match(sourced,/Manufacturer RF reference — conditional inputs/);assert.match(sourced,/MCS9/);
 assert.match(sourced,/https:\/\/mikrotik.com\/product\/lhg_5_ac/);assert.match(sourced,/RBLHGG-5acD-XL/);
 assert.match(sourced,/Channel width, spatial streams and BER are not specified/);
 assert.doesNotMatch(both,/Manufacturer RF reference — conditional inputs/);
 refReport.rfReference.a.model='<img src=x onerror=alert(1)>';
 assert.match(buildPrintableReport(refReport),/&lt;img src=x onerror=alert\(1\)&gt;/);
 const missing=buildPrintableReport({...report,terrain:{...terrain,clearance:assessTerrain(config,[100,null,100])}},'en');
 assert.doesNotMatch(missing,/<svg/);assert.match(missing,/terrain is not verified/);
});
