import {uuid} from '../public/plant.mjs';
export function createGeometryHandler({pool,json,readBody,audit},{scope,fail}){
 const keys=(v,allowed)=>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!allowed.includes(k)))throw fail('Unsupported geometry field');};
 async function load(db,mapId,routeId,args,write=false){
  const map=(await db.query(`SELECT m.company_id AS "companyId",m.revision FROM fiber_planner_maps m JOIN companies c ON c.id=m.company_id
   WHERE ${scope} AND m.id=$3 FOR ${write?'UPDATE':'SHARE'} OF m`,[...args,mapId])).rows[0];
  if(!map)throw fail('Map not found',404);
  const route=(await db.query('SELECT revision FROM fiber_planner_routes WHERE id=$1 AND company_id=$2 FOR SHARE',[routeId,map.companyId])).rows[0];
  if(!route)throw fail('Route not found',404);
  const row=(await db.query('SELECT revision,route_revision AS "basedOnRouteRevision",segments FROM fiber_planner_map_routes WHERE map_id=$1 AND route_id=$2',[mapId,routeId])).rows[0];
  return {mapId,routeId,companyId:map.companyId,mapRevision:map.revision,routeRevision:route.revision,revision:row?.revision||0,basedOnRouteRevision:row?.basedOnRouteRevision??route.revision,segments:row?.segments||[],stale:!!row&&row.basedOnRouteRevision!==route.revision};
 }
 return async function(req,res,url,user,args){
  const match=url.pathname.match(/^\/api\/fiber-planner\/maps\/([^/]+)\/routes\/([^/]+)\/geometry$/);
  if(!match||!uuid(match[1])||!uuid(match[2]))throw fail('Geometry not found',404);
  const [,mapId,routeId]=match,write=req.method==='PUT';if(!write&&req.method!=='GET')throw fail('Method not allowed',405);
  let body,segments;
  if(write){
   body=await readBody(req);keys(body,['revision','mapRevision','routeRevision','segments']);
   if(!Number.isSafeInteger(body.revision)||body.revision<0||![body.mapRevision,body.routeRevision].every(v=>Number.isSafeInteger(v)&&v>0))throw fail('Geometry, map and route revisions are required');
   if(!Array.isArray(body.segments)||body.segments.length>500)throw fail('Too many geometry segments');
   let total=0;const pairs=new Set();
   segments=body.segments.map(s=>{
    keys(s,['fromStepId','toStepId','bends']);
    if(!uuid(s.fromStepId)||!uuid(s.toStepId)||!Array.isArray(s.bends)||s.bends.length>64)throw fail('Invalid segment or bend count');
    const fromStepId=s.fromStepId.toLowerCase(),toStepId=s.toStepId.toLowerCase(),key=fromStepId+':'+toStepId;
    if(pairs.has(key)||(total+=s.bends.length)>4000)throw fail('Duplicate segment or too many bends');pairs.add(key);
    const bends=s.bends.map(b=>{keys(b,['x','y']);if(![b.x,b.y].every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1))throw fail('Bends must use normalized coordinates between 0 and 1');return {x:b.x,y:b.y};});
    return {fromStepId,toStepId,bends};
   });
  }
  const db=await pool.connect();let item;
  try{
   await db.query('BEGIN');const current=await load(db,mapId,routeId,args,write);
   if(write){
    if(current.revision!==body.revision||current.mapRevision!==body.mapRevision||current.routeRevision!==body.routeRevision)throw fail('Map, route or geometry changed. Reload before saving.',409);
    const steps=(await db.query('SELECT id::text,point_id::text AS "pointId" FROM fiber_planner_route_steps WHERE route_id=$1 ORDER BY position',[routeId])).rows;
    const placed=new Set((await db.query('SELECT point_id::text AS "pointId" FROM fiber_planner_placements WHERE map_id=$1',[mapId])).rows.map(p=>p.pointId));
    const adjacent=new Set();for(let i=1;i<steps.length;i++)if(placed.has(steps[i-1].pointId)&&placed.has(steps[i].pointId))adjacent.add(steps[i-1].id+':'+steps[i].id);
    for(const s of segments)if(!adjacent.has(s.fromStepId+':'+s.toStepId))throw fail('Geometry needs adjacent route visits placed on this map',409);
    await db.query(`INSERT INTO fiber_planner_map_routes(map_id,route_id,company_id,route_revision,segments) VALUES($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT(map_id,route_id) DO UPDATE SET route_revision=EXCLUDED.route_revision,segments=EXCLUDED.segments,revision=fiber_planner_map_routes.revision+1,updated_at=now()`,[mapId,routeId,current.companyId,current.routeRevision,JSON.stringify(segments)]);
    item=await load(db,mapId,routeId,args);
   }else item=current;
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  if(write)await audit(user,'fiber-planner.map.geometry','fiber_planner_map',mapId,{companyId:item.companyId,detail:{routeId,revision:item.revision}});
  return json(res,200,{item,canEdit:user.role==='admin'});
 };
}
