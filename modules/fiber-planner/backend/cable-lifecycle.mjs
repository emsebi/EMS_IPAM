import {randomUUID} from 'node:crypto';
import {metadata} from '../public/cable.mjs';
import {uuid} from '../public/plant.mjs';

export function createCableLifecycle({pool,json,readBody,audit},{scope,fields,fail}){
 async function transaction(fn){
  const db=await pool.connect();
  try{await db.query('BEGIN');const value=await fn(db);await db.query('COMMIT');return value;}
  catch(e){await db.query('ROLLBACK');if(e.code==='23505')throw fail('Cable code already exists in this company',409);
   if(['23503','23001'].includes(e.code))throw fail('Cable is still in use. Remove its references before deleting.',409);throw e;}
  finally{db.release();}
 }
 async function references(db,item){
  // Both active and stale section assignments protect the cable's identity.
  // Foreign keys also reject any reference created concurrently with deletion.
  return (await db.query(`SELECT r.id::text,r.code,r.name,'whole' AS kind FROM fiber_planner_route_cables l
   JOIN fiber_planner_routes r ON r.id=l.route_id AND r.company_id=l.company_id WHERE l.cable_id=$1 AND l.company_id=$2
   UNION ALL
   SELECT r.id::text,r.code,r.name,'sections' AS kind FROM fiber_planner_route_cable_sections l
   JOIN fiber_planner_routes r ON r.id=l.route_id AND r.company_id=l.company_id WHERE l.cable_id=$1 AND l.company_id=$2
   ORDER BY code,id,kind LIMIT 101`,[item.id,item.companyId])).rows;
 }
 async function reserved(db,item){return Number((await db.query("SELECT count(*) AS count FROM fiber_planner_core_reservations WHERE cable_id=$1 AND company_id=$2",[item.id,item.companyId])).rows[0].count);}
 return async(req,res,url,user,args)=>{
  const match=url.pathname.match(/^\/api\/fiber-planner\/cables\/([^/]+)(?:\/(copy|delete-preview))?$/);
  if(!match||!uuid(match[1]))throw fail('Cable not found',404);
  const [,id,action]=match,preview=action==='delete-preview'&&req.method==='GET',copy=action==='copy'&&req.method==='POST';
  if(!preview&&!copy&&!(req.method==='DELETE'&&!action))throw fail('Method not allowed',405);
  const body=preview?null:await readBody(req);
  if(!preview){
   if(!Number.isSafeInteger(body?.revision)||body.revision<1)throw fail('Revision is required');
   if(Object.keys(body).some(k=>!(copy?['revision','code','name']:['revision']).includes(k)))throw fail('Unexpected cable operation field');
  }
  const result=await transaction(async db=>{
   const found=await db.query(`SELECT ${fields} FROM fiber_planner_cables f JOIN companies c ON c.id=f.company_id
    WHERE ${scope} AND f.id=$3 ${preview?'FOR SHARE OF f':'FOR UPDATE OF f'}`,[...args,id]);
   const current=found.rows[0];if(!current)throw fail('Cable not found',404);
   if(preview){const refs=await references(db,current);const reservedCount=await reserved(db,current);return {item:current,references:refs.slice(0,100),hasMore:refs.length>100,reservedCount,canDelete:refs.length===0&&reservedCount===0};}
   if(current.revision!==body.revision)throw fail('Cable changed. Reload before trying again.',409);
   if(copy){
    const m=metadata({...current,code:body.code,name:body.name}),key=randomUUID();
    const rows=await db.query(`INSERT INTO fiber_planner_cables AS f(id,company_id,code,name,fiber_type,route_color,notes,profile)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING ${fields}`,
     [key,current.companyId,m.code,m.name,m.fiberType,m.routeColor,m.notes,JSON.stringify(current.profile)]);
    return {item:rows.rows[0],source:current};
   }
   if(await reserved(db,current))throw fail("Release core reservations before deleting the cable.",409);
   if((await references(db,current)).length)throw fail('Cable is still in use. Remove whole-route and section assignments before deleting.',409);
   await db.query('DELETE FROM fiber_planner_cables WHERE id=$1',[id]);
   return {item:current};
  });
  if(preview)return json(res,200,result);
  await audit(user,'fiber-planner.cable.'+(copy?'copy':'delete'),'fiber_planner_cable',result.item.id,
   {companyId:result.item.companyId,detail:{code:result.item.code,revision:result.item.revision,...(copy?{sourceId:id,sourceRevision:result.source.revision}:{})}});
  return json(res,copy?201:200,copy?{item:result.item}:{deleted:true});
 };
}
