import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readTerrainReport,terrainPathKey,MAX_TERRAIN_REPORT_BYTES} from '../../modules/link-planner/public/terrain-report.mjs';
import {normalizeInput,assessTerrain} from '../../modules/link-planner/public/model.mjs';
import {buildPrintableReport} from '../../modules/link-planner/public/print-report.mjs';

const fixture=()=>({format:'EMS-IPAM-Link-Planner-Report/2',config:normalizeInput({a:{latitude:35.6,longitude:51.3},b:{latitude:35.65,longitude:51.35}}),
 terrain:{source:'Labeled synthetic fixture',dataset:'synthetic',retrievedAt:'2026-01-01T00:00:00Z',samples:[100,200,120],clearance:{status:'clear'}}});
const read=data=>readTerrainReport(JSON.stringify(data));
const invalid=(change,code)=>{const d=fixture();change(d);assert.throws(()=>read(d),e=>e.code===code);};

test('offline terrain retains ordered endpoints, sample values and original provenance; ignores stored calculations',()=>{
 const raw=fixture(),copy=structuredClone(raw),result=read(raw);
 assert.deepEqual(result.a,raw.config.a);assert.deepEqual(result.b,raw.config.b);
 assert.equal(result.key,terrainPathKey(raw.config));assert.equal(result.profile.loadedFrom,'report-file');
 assert.equal(result.profile.source,raw.terrain.source);assert.equal(result.profile.retrievedAt,raw.terrain.retrievedAt);
 assert.deepEqual(result.profile.elevations,[100,200,120]);assert.equal(result.profile.missing,0);
 assert.equal(result.profile.clearance,undefined);assert.equal(result.profile.budget,undefined);
 assert.equal(assessTerrain(raw.config,result.profile.elevations).status,'obstructed');
 result.profile.elevations[0]=0;assert.deepEqual(raw,copy);
 const swapped=fixture();[swapped.config.a,swapped.config.b]=[swapped.config.b,swapped.config.a];assert.notEqual(read(swapped).key,result.key);
});
test('missing terrain remains missing; never coerces empty strings, booleans or objects into elevation',()=>{
 const d=fixture();d.terrain.samples=[null,200,120];const r=read(d);
 assert.equal(r.profile.missing,1);assert.equal(assessTerrain(d.config,r.profile.elevations).status,'unavailable');
 for(const value of ['',false,{},'100',12001,-12001])invalid(d=>{d.terrain.samples[1]=value;},'samples');
 for(const n of [0,2,101])invalid(d=>{d.terrain.samples=Array(n).fill(10);},'samples');
 invalid(d=>{d.terrain=null;},'samples');
});
test('format, endpoint numbers, bounded file bytes, source and UTC date are required',()=>{
 assert.throws(()=>readTerrainReport('{'),e=>e.code==='json');
 assert.throws(()=>readTerrainReport('x'.repeat(MAX_TERRAIN_REPORT_BYTES+1)),e=>e.code==='size');
 assert.throws(()=>readTerrainReport('ی'.repeat(MAX_TERRAIN_REPORT_BYTES/2+1)),e=>e.code==='size');
 assert.ok(readTerrainReport('\uFEFF'+JSON.stringify(fixture())));
 invalid(d=>{d.format='another-format';},'format');
 for(const value of [null,'35.6',false,91])invalid(d=>{d.config.a.latitude=value;},'coordinates');
 invalid(d=>{d.config.b=d.config.a;},'coordinates');
 invalid(d=>{d.terrain.source='';},'source');invalid(d=>{d.terrain.dataset='x'.repeat(301);},'source');
 for(const date of ['yesterday','2026-02-30T00:00:00Z','2026-01-01T24:00:00Z','2026-01-01'])invalid(d=>{d.terrain.retrievedAt=date;},'date');
});
test('offline provenance is explicit and escaped in printable output',()=>{
 const raw=fixture();raw.terrain.source='<img src=x onerror=alert(1)>';
 const p=read(raw).profile;
 const html=buildPrintableReport({...raw,name:'Fixture',budget:{},terrain:{...raw.terrain,source:p.source,loadedFrom:p.loadedFrom,importedAt:'2026-12-26T00:00:00Z',clearance:assessTerrain(raw.config,p.elevations)}},'en');
 assert.match(html,/Offline report file/);assert.match(html,/source and age not verified/);
 assert.match(html,/2026-01-01T00:00:00Z/);assert.match(html,/2026-12-26T00:00:00Z/);
 assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img src=x/);
});
