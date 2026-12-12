import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultView,validView,cameraForView,viewForCamera,viewPreference} from '../../modules/fiber-planner/public/map-view.mjs';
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
