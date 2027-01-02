import {randomUUID} from 'node:crypto';
import {metadata,cableProfile,isNetworkCable} from '../public/cable.mjs';
import {createOpticalHandler} from './optical.mjs';
import {createDistanceHandler} from './distances.mjs';
import {createPlantHandler} from './plant.mjs';
import {createGeoHandler} from './geographic.mjs';
import {createMapLinkHandler} from './map-links.mjs';
import {createMapHandler} from './maps.mjs';
import {createGeometryHandler} from './geometry.mjs';
import {createSectionHandler} from './sections.mjs';
import {createCoreReservations} from './core-reservations.mjs';
import {createCableLifecycle} from './cable-lifecycle.mjs';
const PREFIX='/api/fiber-planner/';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const fields=`f.id::text,f.company_id AS "companyId",f.code,f.name,f.fiber_type AS "fiberType",f.route_color AS "routeColor",f.notes,f.profile,f.revision,f.updated_at AS "updatedAt"`;
// A Space grant does not establish ownership of physical cable infrastructure.
// A parent Company grant does not implicitly grant its child companies.
const scope=`c.deleted_at IS NULL AND ($1::boolean OR EXISTS
 (SELECT 1 FROM user_company_access a WHERE a.company_id=c.id AND a.user_id=$2))`;
export function createModule({pool,json,readBody,requireAdmin,requireModuleAccess,audit,broadcast}){
 const optical=createOpticalHandler({pool,json,readBody,audit,broadcast},{scope,fail});
 const geographic=createGeoHandler({pool,json,readBody,audit},{scope,fail});
 const reservations=createCoreReservations({pool,json,readBody,audit},{scope,fail});
 const lifecycle=createCableLifecycle({pool,json,readBody,audit},{scope,fields,fail});
 const sections=createSectionHandler({pool,json,readBody,audit},{scope,fail});
 const geometry=createGeometryHandler({pool,json,readBody,audit},{scope,fail});
 const mapLinks=createMapLinkHandler({pool,json,readBody,audit},{scope,fail});
 const maps=createMapHandler({pool,json,readBody,audit},{scope,fail});
 const distances=createDistanceHandler({pool,json,readBody,audit},{scope,fail});
 const plant=createPlantHandler({pool,json,readBody,audit},{scope,fail});
 return {match:(_req,url)=>url.pathname.startsWith(PREFIX),async handle(req,res,url,user){
  await requireModuleAccess(user,'fiber-planner');
  const admin=user?.role==='admin',args=[admin,user?.id||''],method=req.method,path=url.pathname;
  if(method!=='GET')requireAdmin(user);
  if(/^\/api\/fiber-planner\/cables\/[^/]+\/cores(?:\/[^/]+)?$/.test(path))return reservations(req,res,url,user,args);
  if(path.startsWith(PREFIX+'optical/'))return optical(req,res,url,user,args);
  if(path===PREFIX+'geographic'||path===PREFIX+'geographic/frame')return geographic(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/cables\/[^/]+\/(copy|delete-preview)$/.test(path)||(method==='DELETE'&&/^\/api\/fiber-planner\/cables\/[^/]+$/.test(path)))return lifecycle(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/routes\/[^/]+\/distances\/[^/]+$/.test(path))return distances(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/routes\/[^/]+\/cable-sections$/.test(path))return sections(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/maps\/[^/]+\/routes\/[^/]+\/geometry$/.test(path))return geometry(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/maps\/[^/]+\/links(\/|$)/.test(path))return mapLinks(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/maps(\/|$)/.test(path))return maps(req,res,url,user,args);
  if(/^\/api\/fiber-planner\/(points|routes)(\/|$)/.test(path))return plant(req,res,url,user,args);
  if(path===PREFIX+'companies'&&method==='GET'){
   const rows=await pool.query(`SELECT c.id,c.name,c.kind FROM companies c WHERE ${scope} ORDER BY c.name,c.id`,args);
   return json(res,200,{items:rows.rows,canEdit:admin});
  }
  if(path===PREFIX+'cables'){
   const companyId=url.searchParams.get('companyId');
   if(!companyId||companyId.length>200)throw fail('Company is required');
   const allowed=await pool.query(`SELECT c.id FROM companies c WHERE ${scope} AND c.id=$3`,[...args,companyId]);
   if(!allowed.rowCount)throw fail('Company not found',404);
   if(method==='GET'){
    const q=(url.searchParams.get('q')||'').trim();if(q.length>120)throw fail('Search is too long');
    const found=await pool.query(`SELECT ${fields} FROM fiber_planner_cables f WHERE company_id=$1
     AND position(lower($2) in lower(f.code||' '||f.name))>0 ORDER BY f.code,f.id LIMIT 201`,[companyId,q]);
    return json(res,200,{items:found.rows.slice(0,200),hasMore:found.rows.length>200,canEdit:admin});
   }
   if(method==='POST'){
    const body=await readBody(req),m=metadata(body),profile=cableProfile(body),id=randomUUID();
    let rows;
    try{rows=await pool.query(`INSERT INTO fiber_planner_cables AS f(id,company_id,code,name,fiber_type,route_color,notes,profile)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING ${fields}`,[id,companyId,m.code,m.name,m.fiberType,m.routeColor,m.notes,JSON.stringify(profile)]);}
    catch(e){if(e.code==='23505')throw fail('Cable code already exists in this company',409);throw e;}
    await audit(user,'fiber-planner.cable.create','fiber_planner_cable',id,{companyId,detail:{code:m.code}});
    return json(res,201,{item:rows.rows[0]});
   }
   throw fail('Method not allowed',405);
  }
  const match=path.match(/^\/api\/fiber-planner\/cables\/([0-9a-f-]{36})$/i);
  if(match){
   if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(match[1]))throw fail('Cable not found',404);
   const found=await pool.query(`SELECT ${fields} FROM fiber_planner_cables f JOIN companies c ON c.id=f.company_id
     WHERE ${scope} AND f.id=$3`,[...args,match[1]]);
   const current=found.rows[0];if(!current)throw fail('Cable not found',404);
   if(method==='GET')return json(res,200,{item:current,canEdit:admin});
   if(method==='PUT'){
    const body=await readBody(req),m=metadata(body);
    if(isNetworkCable(current.fiberType)!==isNetworkCable(m.fiberType))throw fail('Cable medium cannot be changed',409);
    if(Object.keys(body).some(k=>!['code','name','notes','fiberType','routeColor','revision'].includes(k)))throw fail('Company and core profile are immutable',409);
    if(!Number.isSafeInteger(body.revision)||body.revision<1)throw fail('Revision is required');
    let rows;
    try{rows=await pool.query(`UPDATE fiber_planner_cables AS f SET code=$1,name=$2,fiber_type=$3,route_color=$4,notes=$5,
      revision=revision+1,updated_at=now() WHERE id=$6 AND revision=$7 RETURNING ${fields}`,
      [m.code,m.name,m.fiberType,m.routeColor,m.notes,current.id,body.revision]);}
    catch(e){if(e.code==='23505')throw fail('Cable code already exists in this company',409);throw e;}
    if(!rows.rowCount)throw fail('Cable changed. Reload before editing again.',409);
    await audit(user,'fiber-planner.cable.update','fiber_planner_cable',current.id,{companyId:current.companyId,detail:{revision:rows.rows[0].revision}});
    return json(res,200,{item:rows.rows[0]});
   }
   throw fail('Method not allowed',405);
  }
  throw fail('Fiber resource not found',404);
 }};
}
