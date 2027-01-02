import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {pointInput,uuid} from '../public/plant.mjs';

export function createGeoHandler({pool,json,readBody,audit},{scope,fail}){
 const limit=10000;
 const keys=(body,allowed)=>{if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw fail('Invalid geographic fields');};
 return async function(req,res,url,user,args){
  if(url.pathname==='/api/fiber-planner/geographic/frame'){
   if(req.method!=='GET')throw fail('Method not allowed',405);
   const html=await fs.readFile(new URL('../public/geo-frame.html',import.meta.url));
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':html.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https://tile.openstreetmap.org; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"});res.end(html);return;
  }
  if(url.pathname!=='/api/fiber-planner/geographic')throw fail('Geographic resource not found',404);
  const companyId=url.searchParams.get('companyId');
  if(!companyId||companyId.length>200)throw fail('Company is required');
  if(!['GET','POST'].includes(req.method))throw fail('Method not allowed',405);
  const db=await pool.connect();let result,created=false;
  try{
   await db.query('BEGIN');
   if(!(await db.query('SELECT c.id FROM companies c WHERE '+scope+' AND c.id=$3 FOR SHARE OF c',[...args,companyId])).rowCount)throw fail('Company not found',404);
   if(req.method==='GET'){
    const points=(await db.query('SELECT p.id::text,p.code,p.name,p.kind,p.location,g.latitude,g.longitude,COALESCE(g.revision,0) AS "geoRevision" FROM fiber_planner_points p LEFT JOIN fiber_planner_geo_points g ON g.point_id=p.id AND g.company_id=p.company_id WHERE p.company_id=$1 ORDER BY p.code,p.id LIMIT 10001',[companyId])).rows;
    const steps=(await db.query('SELECT s.route_id::text AS "routeId",s.id::text AS "stepId",s.point_id::text AS "pointId",s.position,r.code,r.name,r.revision FROM fiber_planner_route_steps s JOIN fiber_planner_routes r ON r.id=s.route_id AND r.company_id=s.company_id WHERE s.company_id=$1 ORDER BY s.route_id,s.position LIMIT 10001',[companyId])).rows;
    const whole=(await db.query('SELECT l.route_id::text AS "routeId",f.id::text,f.code,f.name,f.fiber_type AS "fiberType",f.route_color AS "routeColor" FROM fiber_planner_route_cables l JOIN fiber_planner_cables f ON f.id=l.cable_id AND f.company_id=l.company_id WHERE l.company_id=$1 ORDER BY l.route_id,f.code LIMIT 10001',[companyId])).rows;
    const partial=(await db.query('SELECT l.route_id::text AS "routeId",f.id::text,f.code,f.name,f.fiber_type AS "fiberType",f.route_color AS "routeColor",l.segments FROM fiber_planner_route_cable_sections l JOIN fiber_planner_routes r ON r.id=l.route_id AND r.company_id=l.company_id JOIN fiber_planner_route_section_versions v ON v.route_id=r.id AND v.route_revision=r.revision JOIN fiber_planner_cables f ON f.id=l.cable_id AND f.company_id=l.company_id WHERE l.company_id=$1 ORDER BY l.route_id,f.code LIMIT 10001',[companyId])).rows;
    const truncated=[points,steps,whole,partial].some(a=>a.length>limit);
    const placed=new Set(points.slice(0,limit).filter(p=>p.geoRevision>0).map(p=>p.id)),byRoute=new Map(),byPair=new Map();
    for(const c of whole.slice(0,limit)){if(!byRoute.has(c.routeId))byRoute.set(c.routeId,[]);byRoute.get(c.routeId).push(c);}
    for(const c of partial.slice(0,limit))for(const s of c.segments){const key=c.routeId+':'+s.fromStepId+':'+s.toStepId;if(!byPair.has(key))byPair.set(key,[]);byPair.get(key).push({id:c.id,code:c.code,name:c.name,fiberType:c.fiberType,routeColor:c.routeColor});}
    const lines=[];
    for(let i=1;i<Math.min(steps.length,limit);i++){const a=steps[i-1],b=steps[i];if(a.routeId!==b.routeId||b.position!==a.position+1||!placed.has(a.pointId)||!placed.has(b.pointId))continue;
     lines.push({routeId:a.routeId,code:a.code,name:a.name,from:a.pointId,to:b.pointId,cables:[...(byRoute.get(a.routeId)||[]),...(byPair.get(a.routeId+':'+a.stepId+':'+b.stepId)||[])]});}
    result={points:points.slice(0,limit),lines,truncated,canEdit:user.role==='admin'};
   }else{
    const body=await readBody(req);keys(body,['point','pointId','revision','latitude','longitude']);
    if(typeof body.latitude!=='number'||typeof body.longitude!=='number'||!Number.isFinite(body.latitude)||!Number.isFinite(body.longitude)||Math.abs(body.latitude)>85.05112878||Math.abs(body.longitude)>180)throw fail('Invalid geographic coordinates');
    let id=body.pointId;
    if(body.point){
     if(id!==undefined||body.revision!==undefined)throw fail('Choose a new or existing point');
     const p=pointInput(body.point);id=randomUUID();created=true;
     await db.query('INSERT INTO fiber_planner_points(id,company_id,code,name,kind,status,location,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,companyId,p.code,p.name,p.kind,p.status,p.location,p.notes]);
    }else{
     if(!uuid(id)||!Number.isSafeInteger(body.revision)||body.revision<0)throw fail('Point and revision are required');
     if(!(await db.query('SELECT id FROM fiber_planner_points WHERE id=$1 AND company_id=$2 FOR UPDATE',[id,companyId])).rowCount)throw fail('Point not found',404);
    }
    const previous=(await db.query('SELECT revision FROM fiber_planner_geo_points WHERE point_id=$1',[id])).rows[0];
    if(!created&&(previous?.revision||0)!==body.revision)throw fail('Position changed. Reload before saving.',409);
    result=(await db.query('INSERT INTO fiber_planner_geo_points(point_id,company_id,latitude,longitude) VALUES($1,$2,$3,$4) ON CONFLICT(point_id) DO UPDATE SET latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,revision=fiber_planner_geo_points.revision+1 RETURNING point_id::text AS id,latitude,longitude,revision',[id,companyId,body.latitude,body.longitude])).rows[0];
   }
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');if(e.code==='23505')throw fail('Point code already exists in this company',409);throw e;}finally{db.release();}
  if(req.method==='POST')await audit(user,'fiber-planner.geographic.position','fiber_planner_point',result.id,{companyId,detail:{created,revision:result.revision}});
  return json(res,created?201:200,result);
 };
}
