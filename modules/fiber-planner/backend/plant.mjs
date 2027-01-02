import {randomUUID} from 'node:crypto';
import {pointInput,routeInput,pointKinds,uuid} from '../public/plant.mjs';
export function createPlantHandler({pool,json,readBody,audit},{scope,fail}){
 const common='x.id::text,x.company_id AS "companyId",x.code,x.name,x.notes,x.revision,x.updated_at AS "updatedAt"';
 const fields=kind=>common+(kind==='points'?',x.kind,x.status,x.location':',x.allow_repeated_points AS "allowRepeatedPoints"');
 const table=kind=>kind==='points'?'fiber_planner_points':'fiber_planner_routes';
 const revision=body=>{if(!Number.isSafeInteger(body?.revision)||body.revision<1)throw fail('Revision is required');};
 async function transaction(fn){
  const db=await pool.connect();
  try{await db.query('BEGIN');const value=await fn(db);await db.query('COMMIT');return value;}
  catch(e){await db.query('ROLLBACK');if(e.code==='23505')throw fail('Code already exists in this company',409);if(['23503','23001'].includes(e.code))throw fail('Referenced item is unavailable or still in use',409);throw e;}
  finally{db.release();}
 }
 async function find(db,kind,id,args,lock=''){
  const result=await db.query(`SELECT ${fields(kind)} FROM ${table(kind)} x JOIN companies c ON c.id=x.company_id WHERE ${scope} AND x.id=$3 ${lock}`,[...args,id]);
  if(!result.rows[0])throw fail('Item not found',404);return result.rows[0];
 }
 async function detail(db,kind,id,args,lock='FOR SHARE OF x'){
  const item=await find(db,kind,id,args,lock);
  if(kind==='routes'){
   item.steps=(await db.query(`SELECT s.id::text,s.point_id::text AS "pointId",s.position,p.code,p.name,p.kind,p.location,p.status
    FROM fiber_planner_route_steps s JOIN fiber_planner_points p ON p.id=s.point_id AND p.company_id=s.company_id WHERE s.route_id=$1 ORDER BY s.position`,[id])).rows;
   item.cables=(await db.query(`SELECT f.id::text,f.code,f.name,f.fiber_type AS "fiberType",f.route_color AS "routeColor" FROM fiber_planner_route_cables l
    JOIN fiber_planner_cables f ON f.id=l.cable_id AND f.company_id=l.company_id WHERE l.route_id=$1 ORDER BY f.code,f.id`,[id])).rows;
  }else{item.maps=(await db.query(`SELECT m.id::text,m.code,m.name FROM fiber_planner_maps m JOIN fiber_planner_placements p ON p.map_id=m.id AND p.company_id=m.company_id WHERE p.point_id=$1 ORDER BY m.code,m.id`,[id])).rows;item.routes=(await db.query(`SELECT r.id::text,r.code,r.name FROM fiber_planner_routes r WHERE EXISTS
   (SELECT 1 FROM fiber_planner_route_steps s WHERE s.route_id=r.id AND s.company_id=r.company_id AND s.point_id=$1) ORDER BY r.code,r.id`,[id])).rows;}
  return item;
 }
 return async function handle(req,res,url,user,args){
  const match=url.pathname.match(/^\/api\/fiber-planner\/(points|routes)(?:\/([^/]+))?$/);
  if(!match)throw fail('Fiber resource not found',404);
  const [,kind,id]=match,method=req.method,canEdit=user.role==='admin';
  if(id&&!uuid(id))throw fail('Item not found',404);
  if(!id&&method==='GET'){
   const companyId=url.searchParams.get('companyId'),q=(url.searchParams.get('q')||'').trim(),filter=url.searchParams.get('kind')||'';
   if(!companyId||companyId.length>200||q.length>120||(filter&&!pointKinds.includes(filter)))throw fail('Invalid company or search');
   const allowed=await pool.query(`SELECT c.id FROM companies c WHERE ${scope} AND c.id=$3`,[...args,companyId]);
   if(!allowed.rowCount)throw fail('Company not found',404);
   const found=await pool.query(`SELECT ${fields(kind)} FROM ${table(kind)} x WHERE x.company_id=$1 AND position(lower($2) in lower(x.code||' '||x.name))>0
    ${kind==='points'?'AND ($3=\'\' OR x.kind=$3)':''} ORDER BY x.code,x.id LIMIT 201`,kind==='points'?[companyId,q,filter]:[companyId,q]);
   return json(res,200,{items:found.rows.slice(0,200),hasMore:found.rows.length>200,canEdit});
  }
  if(id&&method==='GET')return json(res,200,{item:await transaction(db=>detail(db,kind,id,args)),canEdit});
  if((!id&&method!=='POST')||(id&&!['PUT','DELETE'].includes(method)))throw fail('Method not allowed',405);
  const body=await readBody(req);
  if(id)revision(body);
  if(method==='DELETE'&&Object.keys(body).some(k=>k!=='revision'))throw fail('Only revision is accepted for deletion');
  const data=method==='DELETE'?null:(kind==='points'?pointInput(body):routeInput(body)),key=id||randomUUID();
  const item=await transaction(async db=>{
   let current,companyId;
   if(id){current=await detail(db,kind,id,args,'FOR UPDATE OF x');companyId=current.companyId;if(current.revision!==body.revision)throw fail('Item changed. Reload before editing again.',409);}
   else{
    companyId=url.searchParams.get('companyId');if(!companyId||companyId.length>200)throw fail('Company is required');
    if(!(await db.query(`SELECT c.id FROM companies c WHERE ${scope} AND c.id=$3 FOR SHARE OF c`,[...args,companyId])).rowCount)throw fail('Company not found',404);
   }
   if(method==='DELETE'){
    if(kind==='points'&&current.routes.length)throw fail('Point is still in use by a route',409);
    if(kind==='routes'&&current.cables.length)throw fail('Remove cable associations before deleting the route',409);
    if(kind==='routes'&&(await db.query('SELECT 1 FROM fiber_planner_route_cable_sections WHERE route_id=$1',[key])).rowCount)throw fail('Remove cable section assignments before deleting the route',409);
    await db.query(`DELETE FROM ${table(kind)} WHERE id=$1`,[key]);return current;
   }
   if(kind==='points'){
    const values=[data.code,data.name,data.notes,data.kind,data.status,data.location];
    if(id)await db.query(`UPDATE fiber_planner_points SET code=$1,name=$2,notes=$3,kind=$4,status=$5,location=$6,revision=revision+1,updated_at=now() WHERE id=$7`,[...values,key]);
    else await db.query(`INSERT INTO fiber_planner_points(code,name,notes,kind,status,location,id,company_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[...values,key,companyId]);
   }else{
    const pointIds=[...new Set(data.steps.map(s=>s.pointId))],cableIds=data.cableIds;
    const points=await db.query('SELECT id FROM fiber_planner_points WHERE company_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE',[companyId,pointIds]);
    const cables=await db.query('SELECT id FROM fiber_planner_cables WHERE company_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE',[companyId,cableIds]);
    if(points.rowCount!==pointIds.length||cables.rowCount!==cableIds.length)throw fail('Point or cable not found in this company',404);
    if(id&&(await db.query('SELECT 1 FROM fiber_planner_route_cable_sections WHERE route_id=$1 AND cable_id=ANY($2::uuid[])',[key,cableIds])).rowCount)throw fail('Cable has section assignments; remove them before assigning the whole route',409);
    const old=new Map((current?.steps||[]).map(s=>[s.id,s.pointId]));
    for(const s of data.steps)if(s.id&&old.get(s.id)!==s.pointId)throw fail('Route step identity changed; reload the route',409);
    const steps=data.steps.map(s=>({...s,id:s.id||randomUUID()}));
    if(id)await db.query('UPDATE fiber_planner_routes SET code=$1,name=$2,notes=$3,allow_repeated_points=$4,revision=revision+1,updated_at=now() WHERE id=$5',[data.code,data.name,data.notes,data.allowRepeatedPoints,key]);
    else await db.query('INSERT INTO fiber_planner_routes(code,name,notes,allow_repeated_points,id,company_id) VALUES($1,$2,$3,$4,$5,$6)',[data.code,data.name,data.notes,data.allowRepeatedPoints,key,companyId]);
    await db.query('DELETE FROM fiber_planner_route_steps WHERE route_id=$1 AND NOT(id=ANY($2::uuid[]))',[key,steps.map(s=>s.id)]);
    for(const [position,s] of steps.entries()){
     if(old.has(s.id))await db.query('UPDATE fiber_planner_route_steps SET position=$1 WHERE route_id=$2 AND id=$3',[position,key,s.id]);
     else await db.query('INSERT INTO fiber_planner_route_steps(id,route_id,company_id,position,point_id) VALUES($1,$2,$3,$4,$5)',[s.id,key,companyId,position,s.pointId]);
    }
    await db.query('DELETE FROM fiber_planner_route_cables WHERE route_id=$1 AND NOT(cable_id=ANY($2::uuid[]))',[key,cableIds]);
    for(const cableId of cableIds)await db.query('INSERT INTO fiber_planner_route_cables(route_id,company_id,cable_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[key,companyId,cableId]);
   }
   return detail(db,kind,key,args);
  });
  await audit(user,'fiber-planner.'+kind+'.'+(method==='POST'?'create':method==='PUT'?'update':'delete'),'fiber_planner_'+kind,key,{companyId:item.companyId,detail:{revision:item.revision}});
  return json(res,method==='POST'?201:200,method==='DELETE'?{deleted:true}:{item});
 };
}
