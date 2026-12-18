import {uuid} from '../public/plant.mjs';
import {sectionInput,sectionKey,routeSegments} from '../public/sections.mjs';
export function createSectionHandler({pool,json,readBody,audit},{scope,fail}){
 async function load(db,routeId,args,write=false){
  const route=(await db.query(`SELECT r.company_id AS "companyId",r.revision FROM fiber_planner_routes r JOIN companies c ON c.id=r.company_id
   WHERE ${scope} AND r.id=$3 FOR ${write?'UPDATE':'SHARE'} OF r`,[...args,routeId])).rows[0];
  if(!route)throw fail('Route not found',404);
  const version=(await db.query('SELECT revision,route_revision AS "basedOnRouteRevision" FROM fiber_planner_route_section_versions WHERE route_id=$1',[routeId])).rows[0];
  const assignments=(await db.query(`SELECT s.cable_id::text AS "cableId",s.segments,c.code,c.name,c.route_color AS "routeColor"
   FROM fiber_planner_route_cable_sections s JOIN fiber_planner_cables c ON c.id=s.cable_id AND c.company_id=s.company_id WHERE s.route_id=$1 ORDER BY c.code,c.id`,[routeId])).rows;
  return {routeId,companyId:route.companyId,routeRevision:route.revision,revision:version?.revision||0,
   basedOnRouteRevision:version?.basedOnRouteRevision??route.revision,stale:assignments.length>0&&version?.basedOnRouteRevision!==route.revision,assignments};
 }
 return async function(req,res,url,user,args){
  const match=url.pathname.match(/^\/api\/fiber-planner\/routes\/([^/]+)\/cable-sections$/);
  if(!match||!uuid(match[1]))throw fail('Route not found',404);
  const routeId=match[1],write=req.method==='PUT';if(!write&&req.method!=='GET')throw fail('Method not allowed',405);
  const body=write?sectionInput(await readBody(req)):null,db=await pool.connect();let item;
  try{
   await db.query('BEGIN');const current=await load(db,routeId,args,write);
   if(write){
    if(current.revision!==body.revision||current.routeRevision!==body.routeRevision)throw fail('Route or cable sections changed. Reload before saving.',409);
    const steps=(await db.query('SELECT id::text FROM fiber_planner_route_steps WHERE route_id=$1 ORDER BY position',[routeId])).rows;
    const adjacent=new Set(routeSegments(steps).map(sectionKey));
    for(const a of body.assignments)for(const s of a.segments)if(!adjacent.has(sectionKey(s)))throw fail('Select adjacent visits on the current route',409);
    const ids=body.assignments.map(a=>a.cableId);
    const cables=await db.query('SELECT id FROM fiber_planner_cables WHERE company_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE',[current.companyId,ids]);
    if(cables.rowCount!==ids.length)throw fail('Cable not found in this company',404);
    if((await db.query('SELECT 1 FROM fiber_planner_route_cables WHERE route_id=$1 AND cable_id=ANY($2::uuid[])',[routeId,ids])).rowCount)throw fail('Cable already assigned to the whole route; remove that association first',409);
    await db.query('DELETE FROM fiber_planner_route_cable_sections WHERE route_id=$1',[routeId]);
    for(const a of body.assignments)await db.query('INSERT INTO fiber_planner_route_cable_sections(route_id,company_id,cable_id,segments) VALUES($1,$2,$3,$4::jsonb)',[routeId,current.companyId,a.cableId,JSON.stringify(a.segments)]);
    await db.query(`INSERT INTO fiber_planner_route_section_versions(route_id,company_id,route_revision) VALUES($1,$2,$3)
     ON CONFLICT(route_id) DO UPDATE SET route_revision=EXCLUDED.route_revision,revision=fiber_planner_route_section_versions.revision+1,updated_at=now()`,[routeId,current.companyId,current.routeRevision]);
    item=await load(db,routeId,args);
   }else item=current;
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
  if(write)await audit(user,'fiber-planner.route.cable-sections','fiber_planner_route',routeId,{companyId:item.companyId,detail:{revision:item.revision,cableCount:item.assignments.length}});
  return json(res,200,{item,canEdit:user.role==='admin'});
 };
}
