// Presentation only: normalized image center and zoom relative to the fitted image.
// This preference never stores assets, geometry, scope grants or connection state.
export const defaultView=()=>({x:.5,y:.5,zoom:1});
export function validView(v){return v&&[v.x,v.y,v.zoom].every(Number.isFinite)&&v.x>=-8&&v.x<=9&&v.y>=-8&&v.y<=9&&v.zoom>=.5&&v.zoom<=8;}
export function cameraForView(v,image,width,height){
 const scale=Math.min(width/image.width,height/image.height)*v.zoom;
 return {scale,x:width/2-v.x*image.width*scale,y:height/2-v.y*image.height*scale};
}
export function viewForCamera(c,image,width,height){
 return {x:Math.max(-8,Math.min(9,(width/2-c.x)/(image.width*c.scale))),y:Math.max(-8,Math.min(9,(height/2-c.y)/(image.height*c.scale))),zoom:Math.max(.5,Math.min(8,c.scale/Math.min(width/image.width,height/image.height)))};
}
export function viewPreference({storage,userId,companyId,mapId,image,onError=()=>{}}){
 const key='ems.fiber.map-view.v1:'+JSON.stringify([userId,companyId,mapId]);
 const enabled=[userId,companyId,mapId].every(v=>typeof v==='string'&&v.length>0);
 return {
  read(){
   if(!enabled)return defaultView();
   try{
    const raw=storage.getItem(key);if(!raw)return defaultView();const v=JSON.parse(raw);
    if(v?.version!==1||!validView(v))throw new Error('Invalid map view');
    // New image dimensions need a fresh fit, not a stale scale/offset.
    if(v.width!==image.width||v.height!==image.height)return defaultView();
    return {x:v.x,y:v.y,zoom:v.zoom};
   }catch{onError();return defaultView();}
  },
  write(v){
   if(!enabled||!validView(v))return false;
   try{storage.setItem(key,JSON.stringify({version:1,width:image.width,height:image.height,x:v.x,y:v.y,zoom:v.zoom}));return true;}catch{onError();return false;}
  }
 };
}
