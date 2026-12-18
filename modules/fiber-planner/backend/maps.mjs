import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';
import {pngBackground} from './image.mjs';
export function createMapHandler({pool,json,readBody,audit},{scope,fail}){
 const fields='m.id::text,m.company_id AS "companyId",m.code,m.name,m.notes,m.coordinate_system AS "coordinateSystem",m.revision,m.updated_at AS "updatedAt"';
 const text=(v,max,optional=false)=>{if(typeof v!=='string'||v.trim().length>max||(!optional&&!v.trim())||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(v))throw fail('Invalid map text');return v.trim();};
 const keys=(body,allowed)=>{if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw fail('Unsupported map field');};
 async function transaction(fn){const db=await pool.connect();try{await db.query('BEGIN');const value=await fn(db);await db.query('COMMIT');return value;}
  catch(e){await db.query('ROLLBACK');if(e.code==='23505')throw fail('Map code or placement already exists',409);if(['fiber_map_link_source_anchor','fiber_map_link_target_anchor'].includes(e.constraint))throw fail('Point is an entry/exit anchor. Remove its map links first.',409);if(['23503','23001'].includes(e.code))throw fail('Referenced item is unavailable or still in use',409);throw e;}finally{db.release();}}
 async function detail(db,id,args,lock='FOR SHARE OF m'){
  const result=await db.query(`SELECT ${fields},m.background FROM fiber_planner_maps m JOIN companies c ON c.id=m.company_id WHERE ${scope} AND m.id=$3 ${lock}`,[...args,id]);
  const item=result.rows[0];if(!item)throw fail('Map not found',404);
  item.placements=(await db.query(`SELECT p.id::text,p.point_id::text AS "pointId",p.x,p.y,x.code,x.name,x.kind,x.status,x.location
   FROM fiber_planner_placements p JOIN fiber_planner_points x ON x.id=p.point_id AND x.company_id=p.company_id WHERE p.map_id=$1 ORDER BY x.code,p.id`,[id])).rows;
  return item;
 }
 return async function(req,res,url,user,args){
  const match=url.pathname.match(/^\/api\/fiber-planner\/maps(?:\/([^/]+)(\/placements)?)?$/);if(!match)throw fail('Map resource not found',404);
  const [,id,placement]=match,method=req.method,canEdit=user.role==='admin';if(id&&!uuid(id))throw fail('Map not found',404);
  if(!id&&method==='GET'){
   const companyId=url.searchParams.get('companyId'),q=(url.searchParams.get('q')||'').trim();if(!companyId||companyId.length>200||q.length>120)throw fail('Invalid company or search');
   if(!(await pool.query(`SELECT c.id FROM companies c WHERE ${scope} AND c.id=$3`,[...args,companyId])).rowCount)throw fail('Company not found',404);
   const rows=(await pool.query(`SELECT ${fields} FROM fiber_planner_maps m WHERE company_id=$1 AND position(lower($2) in lower(code||' '||name))>0 ORDER BY code,id LIMIT 201`,[companyId,q])).rows;
   return json(res,200,{items:rows.slice(0,200),hasMore:rows.length>200,canEdit});
  }
  if(id&&!placement&&method==='GET')return json(res,200,{item:await transaction(db=>detail(db,id,args)),canEdit});
  if((!id&&method!=='POST')||(id&&!placement&&!['PUT','DELETE'].includes(method))||(placement&&method!=='PUT'))throw fail('Method not allowed',405);
  const body=await readBody(req);
  keys(body,placement?['revision','placements']:method==='DELETE'?['revision']:['code','name','notes','background','confirmBackgroundReplace','revision']);
  if(id&&(!Number.isSafeInteger(body.revision)||body.revision<1))throw fail('Revision is required');
  let input;
  if(placement){
   if(!Array.isArray(body.placements)||body.placements.length>500)throw fail('A map supports up to 500 point placements');
   input=body.placements.map(p=>{keys(p,['id','pointId','x','y']);if(!uuid(p.pointId)||(p.id!==undefined&&!uuid(p.id))||![p.x,p.y].every(v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1))throw fail('Use normalized image coordinates between 0 and 1');
    return {...p,pointId:p.pointId.toLowerCase(),...(p.id?{id:p.id.toLowerCase()}:{})};});
   if(new Set(input.map(p=>p.pointId)).size!==input.length)throw fail('A physical point may be placed only once on each map');
  }else if(method!=='DELETE'){
   input={code:text(body.code,64),name:text(body.name,120),notes:text(body.notes??'',4000,true)};
   if(body.confirmBackgroundReplace!==undefined&&typeof body.confirmBackgroundReplace!=='boolean')throw fail('Invalid background confirmation');
   if(body.background!==undefined||!id)input.background=pngBackground(body.background);
  }
  const key=id||randomUUID(),item=await transaction(async db=>{
   let current,companyId;
   if(id){current=await detail(db,id,args,'FOR UPDATE OF m');companyId=current.companyId;if(current.revision!==body.revision)throw fail('Map changed. Reload before editing again.',409);}
   else{companyId=url.searchParams.get('companyId');if(!companyId||companyId.length>200)throw fail('Company is required');
    if(!(await db.query(`SELECT c.id FROM companies c WHERE ${scope} AND c.id=$3 FOR SHARE OF c`,[...args,companyId])).rowCount)throw fail('Company not found',404);}
   if(method==='DELETE'){await db.query('DELETE FROM fiber_planner_maps WHERE id=$1',[id]);return current;}
   if(placement){
    const ids=input.map(p=>p.pointId),old=new Map(current.placements.map(p=>[p.pointId,p.id]));
    if((await db.query('SELECT id FROM fiber_planner_points WHERE company_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE',[companyId,ids])).rowCount!==ids.length)throw fail('Point not found in this company',404);
    for(const p of input)if(p.id&&old.get(p.pointId)!==p.id)throw fail('Placement identity changed; reload the map',409);
    await db.query('DELETE FROM fiber_planner_placements WHERE map_id=$1 AND NOT(point_id=ANY($2::uuid[]))',[id,ids]);
    for(const p of input)await db.query(`INSERT INTO fiber_planner_placements(id,map_id,company_id,point_id,x,y) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(map_id,point_id) DO UPDATE SET x=EXCLUDED.x,y=EXCLUDED.y`,[old.get(p.pointId)||randomUUID(),id,companyId,p.pointId,p.x,p.y]);
    await db.query('UPDATE fiber_planner_maps SET revision=revision+1,updated_at=now() WHERE id=$1',[id]);
   }else if(id){
    if(input.background&&input.background.dataUrl!==current.background.dataUrl&&current.placements.length&&!body.confirmBackgroundReplace)throw fail('Confirm background replacement; existing normalized placements will be retained',409);
    await db.query('UPDATE fiber_planner_maps SET code=$1,name=$2,notes=$3,background=$4::jsonb,revision=revision+1,updated_at=now() WHERE id=$5',[input.code,input.name,input.notes,JSON.stringify(input.background||current.background),id]);
   }else await db.query('INSERT INTO fiber_planner_maps(id,company_id,code,name,notes,background) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[key,companyId,input.code,input.name,input.notes,JSON.stringify(input.background)]);
   return detail(db,key,args);
  });
  await audit(user,'fiber-planner.map.'+(placement?'placements':method==='POST'?'create':method==='PUT'?'update':'delete'),'fiber_planner_map',key,{companyId:item.companyId,detail:{revision:item.revision}});
  return json(res,method==='POST'?201:200,method==='DELETE'?{deleted:true}:{item});
 };
}
