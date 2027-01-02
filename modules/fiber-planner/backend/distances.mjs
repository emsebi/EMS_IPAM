import {uuid} from '../public/plant.mjs';
import {distanceInput,directionalSpans} from '../public/trace-distance.mjs';

const readDocument=async(db,company,routeId,cableId)=>(await db.query(
 'SELECT route_revision AS "routeRevision",revision,spans FROM fiber_planner_cable_span_distances WHERE company_id=$1 AND route_id=$2 AND cable_id=$3',
 [company,routeId,cableId])).rows[0];
export async function traceMeasurements(db,company,end,steps){
 return directionalSpans(steps,await readDocument(db,company,end.routeId,end.cableId),end.routeRevision,end.endSide==='end');
}
export function createDistanceHandler({pool,json,readBody,audit},{scope,fail}){
 return async(req,res,url,user,args)=>{
  const [,routeId,cableId]=url.pathname.match(/^\/api\/fiber-planner\/routes\/([^/]+)\/distances\/([^/]+)$/)||[];
  if(!uuid(routeId)||!uuid(cableId))throw fail('Route or cable not found',404);
  const write=req.method==='PUT';if(!write&&req.method!=='GET')throw fail('Method not allowed',405);
  const body=write?await readBody(req):null,db=await pool.connect();let item;
  try{
   await db.query('BEGIN');
   // The route lock serializes independent distance revisions and route edits.
   const r=(await db.query(`SELECT r.company_id AS "companyId",r.revision FROM fiber_planner_routes r
    JOIN companies c ON c.id=r.company_id
    JOIN fiber_planner_route_cables l ON l.route_id=r.id AND l.company_id=r.company_id
    JOIN fiber_planner_cables f ON f.id=l.cable_id AND f.company_id=r.company_id
    WHERE ${scope} AND r.id=$3 AND l.cable_id=$4 AND f.fiber_type IN ('SM','MM')
    FOR ${write?'UPDATE':'SHARE'} OF r`,[...args,routeId,cableId])).rows[0];
   if(!r)throw fail('Optical cable is not assigned to this route',404);
   const steps=(await db.query('SELECT id::text FROM fiber_planner_route_steps WHERE route_id=$1 ORDER BY position',[routeId])).rows;
   let doc=await readDocument(db,r.companyId,routeId,cableId);
   if(write){
    if(body?.routeRevision!==r.revision||body?.revision!==(doc?.revision??0))throw fail('Route or distances changed; reload before saving',409);
    const input=distanceInput(body,steps);
    doc={revision:input.revision+1,routeRevision:r.revision,spans:input.spans};
    await db.query(`INSERT INTO fiber_planner_cable_span_distances(route_id,cable_id,company_id,route_revision,revision,spans)
      VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(route_id,cable_id) DO UPDATE SET route_revision=EXCLUDED.route_revision,revision=EXCLUDED.revision,spans=EXCLUDED.spans`,
      [routeId,cableId,r.companyId,doc.routeRevision,doc.revision,JSON.stringify(doc.spans)]);
   }
   item={routeId,cableId,companyId:r.companyId,routeRevision:r.revision,revision:doc?.revision??0,basedOnRouteRevision:doc?.routeRevision??r.revision,stale:!!doc&&doc.routeRevision!==r.revision,spans:doc?.spans??[]};
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');if(['23503','23505','40001','40P01'].includes(e.code))throw fail('Route or distances changed; reload before saving',409);throw e;}finally{db.release();}
  if(write)await audit(user,'fiber-planner.route.distances','fiber_planner_route',routeId,{companyId:item.companyId,detail:{cableId,revision:item.revision}});
  return json(res,200,{item,canEdit:user.role==='admin'});
 };
}
