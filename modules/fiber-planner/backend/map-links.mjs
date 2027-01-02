import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';
export function createMapLinkHandler({pool,json,readBody,audit},{scope,fail}){
 const fields=`l.id::text,l.company_id AS "companyId",l.name,l.revision,
  l.source_map_id::text AS "sourceMapId",l.source_point_id::text AS "sourcePointId",
  l.target_map_id::text AS "targetMapId",l.target_point_id::text AS "targetPointId",
  s.code AS "sourceMapCode",s.name AS "sourceMapName",t.code AS "targetMapCode",t.name AS "targetMapName",
  sp.code AS "sourcePointCode",sp.name AS "sourcePointName",tp.code AS "targetPointCode",tp.name AS "targetPointName"`;
 const joins=`FROM fiber_planner_map_links l JOIN fiber_planner_maps s ON s.id=l.source_map_id
  JOIN fiber_planner_maps t ON t.id=l.target_map_id JOIN fiber_planner_points sp ON sp.id=l.source_point_id
  JOIN fiber_planner_points tp ON tp.id=l.target_point_id`;
 const keys=(body,allowed)=>{if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw fail('Unsupported map link field');};
 async function transaction(fn){const db=await pool.connect();try{await db.query('BEGIN');const value=await fn(db);await db.query('COMMIT');return value;}
  catch(e){await db.query('ROLLBACK');if(e.code==='23505')throw fail('These map anchors are already linked',409);if(['23503','23001'].includes(e.code))throw fail('Map anchor is unavailable or still in use',409);throw e;}finally{db.release();}}
 async function maps(db,ids,args){
  const rows=(await db.query(`SELECT m.id::text,m.company_id AS "companyId",m.revision FROM fiber_planner_maps m JOIN companies c ON c.id=m.company_id
   WHERE ${scope} AND m.id=ANY($3::uuid[]) ORDER BY m.id FOR SHARE OF m`,[...args,ids])).rows;
  if(rows.length!==ids.length||new Set(rows.map(m=>m.companyId)).size!==1)throw fail('Map not found',404);return rows;
 }
 return async function(req,res,url,user,args){
  const match=url.pathname.match(/^\/api\/fiber-planner\/maps\/([^/]+)\/links(?:\/([^/]+))?$/);
  if(!match||!uuid(match[1])||(match[2]&&!uuid(match[2])))throw fail('Map link not found',404);
  const mapId=match[1].toLowerCase(),id=match[2]?.toLowerCase(),method=req.method;
  if(method==='GET'&&!id){
   const result=await transaction(async db=>{const [map]=await maps(db,[mapId],args);
    const rows=(await db.query(`SELECT ${fields} ${joins} WHERE l.company_id=$1 AND (l.source_map_id=$2 OR l.target_map_id=$2) ORDER BY l.name,l.id LIMIT 201`,[map.companyId,mapId])).rows;
    return {items:rows.slice(0,200),hasMore:rows.length>200,canEdit:user.role==='admin'};});
   return json(res,200,result);
  }
  if(!((method==='POST'&&!id)||(method==='DELETE'&&id)))throw fail('Method not allowed',405);
  const body=await readBody(req);
  keys(body,id?['revision']:['name','sourcePointId','targetMapId','targetPointId','sourceRevision','targetRevision']);
  if(id&&(!Number.isSafeInteger(body.revision)||body.revision<1))throw fail('Revision is required');
  if(!id){
   if(![body.sourcePointId,body.targetMapId,body.targetPointId].every(uuid)||body.targetMapId.toLowerCase()===mapId)throw fail('Choose two different maps with saved point placements');
   if(![body.sourceRevision,body.targetRevision].every(v=>Number.isSafeInteger(v)&&v>0))throw fail('Both map revisions are required');
   if(typeof body.name!=='string'||!body.name.trim()||body.name.trim().length>120||/[\u0000-\u001f]/u.test(body.name))throw fail('Use a map link name of 1–120 characters');
  }
  const item=await transaction(async db=>{
   if(id){
    // Lock maps before links, in the same order used by create and map editors.
    const found=(await db.query('SELECT source_map_id::text AS source,target_map_id::text AS target FROM fiber_planner_map_links WHERE id=$1 AND source_map_id=$2',[id,mapId])).rows[0];
    if(!found){await maps(db,[mapId],args);throw fail('Map link not found',404);}
    await maps(db,[found.source,found.target],args);
    const current=(await db.query(`SELECT ${fields} ${joins} WHERE l.id=$1 AND l.source_map_id=$2 FOR UPDATE OF l`,[id,mapId])).rows[0];
    if(!current)throw fail('Map link not found',404);
    if(current.revision!==body.revision)throw fail('Map link changed. Reload before editing again.',409);
    await db.query('DELETE FROM fiber_planner_map_links WHERE id=$1',[id]);return current;
   }
   const target=body.targetMapId.toLowerCase(),points=[body.sourcePointId.toLowerCase(),body.targetPointId.toLowerCase()];
   const allowed=await maps(db,[mapId,target],args),source=allowed.find(m=>m.id===mapId),destination=allowed.find(m=>m.id===target);
   if(source.revision!==body.sourceRevision||destination.revision!==body.targetRevision)throw fail('Map changed. Reload both maps before linking anchors.',409);
   const placed=await db.query(`SELECT id FROM fiber_planner_placements WHERE (map_id=$1 AND point_id=$2) OR (map_id=$3 AND point_id=$4) FOR KEY SHARE`,[mapId,points[0],target,points[1]]);
   if(placed.rowCount!==2)throw fail('Saved map anchor not found',404);
   const key=randomUUID();await db.query(`INSERT INTO fiber_planner_map_links(id,company_id,source_map_id,source_point_id,target_map_id,target_point_id,name)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[key,source.companyId,mapId,points[0],target,points[1],body.name.trim()]);
   return (await db.query(`SELECT ${fields} ${joins} WHERE l.id=$1`,[key])).rows[0];
  });
  await audit(user,'fiber-planner.map-link.'+(id?'delete':'create'),'fiber_planner_map_link',item.id,{companyId:item.companyId,detail:{sourceMapId:item.sourceMapId,targetMapId:item.targetMapId}});
  return json(res,id?200:201,id?{deleted:true}:{item});
 };
}
