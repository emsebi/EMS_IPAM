import {randomUUID} from 'node:crypto';
import {isNetworkCable} from '../public/cable.mjs';
import {uuid} from '../public/plant.mjs';

export function createCoreReservations({pool,json,readBody,audit},{scope,fail}){
 return async(req,res,url,user,args)=>{
  const match=url.pathname.match(/^\/api\/fiber-planner\/cables\/([^/]+)\/cores(?:\/([^/]+))?$/);
  if(!match||!uuid(match[1])||(match[2]&&!uuid(match[2])))throw fail('Cable or reservation not found',404);
  const [,id,reservationId]=match,read=req.method==='GET'&&!reservationId,add=req.method==='POST'&&!reservationId,remove=req.method==='DELETE'&&reservationId;
  if(!read&&!add&&!remove)throw fail('Method not allowed',405);
  const body=add?await readBody(req):null;
  const db=await pool.connect();let result,cable;
  try{
   await db.query(read?'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN');
   cable=(await db.query(`SELECT f.id::text,f.company_id AS "companyId",f.fiber_type AS "fiberType",f.profile
    FROM fiber_planner_cables f JOIN companies c ON c.id=f.company_id
    WHERE ${scope} AND f.id=$3 ${read?'':'FOR SHARE OF f'}`,[...args,id])).rows[0];
   if(!cable)throw fail('Cable or reservation not found',404);
   if(isNetworkCable(cable.fiberType))throw fail('Not a fiber cable',400);
   const scoped=[id,cable.companyId];
   if(read){
    const reservations=(await db.query(`SELECT id::text,core,purpose FROM fiber_planner_core_reservations WHERE cable_id=$1 AND company_id=$2 ORDER BY core`,scoped)).rows;
    // A recorded attachment remains a recorded reference even if its route revision is stale.
    const connections=(await db.query(`SELECT e.core,e.end_side AS "endSide",e.route_revision<>r.revision AS stale
     FROM fiber_planner_optical_ends e JOIN fiber_planner_routes r ON r.id=e.route_id AND r.company_id=e.company_id
     WHERE e.cable_id=$1 AND e.company_id=$2
     UNION ALL SELECT s.core,s.end_side,s.route_revision<>r.revision OR x.route_revision<>q.revision
     FROM fiber_planner_midspan_splices s JOIN fiber_planner_midspan_cuts x ON x.id=s.cut_id
     JOIN fiber_planner_routes r ON r.id=s.route_id JOIN fiber_planner_routes q ON q.id=x.route_id
     WHERE s.cable_id=$1 AND s.company_id=$2
     UNION ALL SELECT x.core,s.cut_side,x.route_revision<>q.revision OR s.route_revision<>r.revision
     FROM fiber_planner_midspan_splices s JOIN fiber_planner_midspan_cuts x ON x.id=s.cut_id
     JOIN fiber_planner_routes r ON r.id=s.route_id JOIN fiber_planner_routes q ON q.id=x.route_id
     WHERE x.cable_id=$1 AND x.company_id=$2
     UNION ALL SELECT a.core,s.a_side,a.route_revision<>r.revision OR b.route_revision<>q.revision
     FROM fiber_planner_midspan_cut_pairs s JOIN fiber_planner_midspan_cuts a ON a.id=s.a_cut JOIN fiber_planner_midspan_cuts b ON b.id=s.b_cut
     JOIN fiber_planner_routes r ON r.id=a.route_id JOIN fiber_planner_routes q ON q.id=b.route_id
     WHERE a.cable_id=$1 AND a.company_id=$2
     UNION ALL SELECT b.core,s.b_side,a.route_revision<>r.revision OR b.route_revision<>q.revision
     FROM fiber_planner_midspan_cut_pairs s JOIN fiber_planner_midspan_cuts a ON a.id=s.a_cut JOIN fiber_planner_midspan_cuts b ON b.id=s.b_cut
     JOIN fiber_planner_routes r ON r.id=a.route_id JOIN fiber_planner_routes q ON q.id=b.route_id
     WHERE b.cable_id=$1 AND b.company_id=$2
     UNION ALL SELECT x.core,s.cut_side,x.route_revision<>r.revision
     FROM fiber_planner_midspan_panel_links s JOIN fiber_planner_midspan_cuts x ON x.id=s.cut_id
     JOIN fiber_planner_routes r ON r.id=x.route_id AND r.company_id=x.company_id
     WHERE x.cable_id=$1 AND x.company_id=$2
     UNION ALL SELECT a.core,a.end_side,a.route_revision<>r.revision
     FROM fiber_planner_splitter_attachments a JOIN fiber_planner_routes r ON r.id=a.route_id AND r.company_id=a.company_id
     WHERE a.cable_id=$1 AND a.company_id=$2 ORDER BY core,"endSide"`,scoped)).rows;
    const cuts=(await db.query(`SELECT x.core,x.route_revision<>r.revision AS stale
     FROM fiber_planner_midspan_cuts x JOIN fiber_planner_routes r ON r.id=x.route_id AND r.company_id=x.company_id
     WHERE x.cable_id=$1 AND x.company_id=$2 ORDER BY x.core,x.id`,scoped)).rows;
    result={total:cable.profile.total,reservations,connections,cuts,canEdit:args[0]};
   }else if(add){
    const {first,last,purpose}=body||{};
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<1||last<first||last>cable.profile.total||
       last-first>=288||typeof purpose!=='string'||!purpose.trim()||purpose.trim().length>160||
       Object.keys(body||{}).some(k=>!['first','last','purpose'].includes(k)))throw fail('Invalid core range or reservation purpose');
    const ids=Array.from({length:last-first+1},()=>randomUUID());
    await db.query(`INSERT INTO fiber_planner_core_reservations(id,cable_id,company_id,core,purpose)
      SELECT u.id,$1,$2,$3+u.n::integer-1,$4 FROM unnest($5::uuid[]) WITH ORDINALITY AS u(id,n)`,
      [...scoped,first,purpose.trim(),ids]);
    result={count:ids.length,ids,atomic:true};
   }else{
    const deleted=await db.query(`DELETE FROM fiber_planner_core_reservations WHERE cable_id=$1 AND company_id=$2 AND id=$3 RETURNING core`,[...scoped,reservationId]);
    if(!deleted.rowCount)throw fail('Cable or reservation not found',404);
    result={deleted:true,core:deleted.rows[0].core};
   }
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');if(e.code==='23505')throw fail('A core in this range is already reserved. Nothing changed.',409);throw e;}
  finally{db.release();}
  if(!read)await audit(user,'fiber-planner.core-reservation.'+(add?'create':'release'),'fiber_planner_cable',id,{companyId:cable.companyId,detail:add?{first:body.first,last:body.last}:{core:result.core}});
  res.setHeader?.('Cache-Control','no-store');
  return json(res,add?201:200,result);
 };
}
