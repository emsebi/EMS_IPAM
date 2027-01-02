import {randomUUID} from 'node:crypto';
import {uuid} from '../public/plant.mjs';
const columns='id::text,code,name,capacity,revision';
export async function readCassettes(db,companyId,pointId){
 const cassettes=(await db.query('SELECT '+columns+' FROM fiber_planner_cassettes WHERE company_id=$1 AND point_id=$2 ORDER BY code,id',[companyId,pointId])).rows;
 const positions=(await db.query('SELECT link_id::text AS "linkId",cassette_id::text AS "cassetteId",position,revision FROM fiber_planner_splice_positions WHERE company_id=$1 AND point_id=$2 ORDER BY link_id',[companyId,pointId])).rows;
 const midspanPositions=(await db.query('SELECT link_id::text AS "linkId",cassette_id::text AS "cassetteId",position,revision FROM fiber_planner_midspan_splice_positions WHERE company_id=$1 AND point_id=$2 ORDER BY link_id',[companyId,pointId])).rows;
 return {cassettes,positions,midspanPositions};
}
// Invoked inside the existing scoped, company-serialized optical transaction.
export async function cassetteOperation(db,{method,action,id,body,url,companyId,pointId,fail}){
 const int=(v,min=1,max=2147483646)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
 const fields=allowed=>{if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!allowed.includes(k)))throw fail('Invalid cassette fields');};
 const label=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.trim().length<=max?v.trim():null;
 const result=(payload,operation,status=200)=>({companyId,payload,operation,status,auditDetails:payload});
 if(action==='cassettes'&&method==='GET'&&!id)return result(await readCassettes(db,companyId,pointId));
 if(action==='cassettes'&&method==='POST'&&!id){
  fields(['code','name','capacity']);const code=label(body.code,64),name=label(body.name,120);
  if(!code||!name||!int(body.capacity,1,288))throw fail('Enter a cassette code, name and 1–288 positions');
  if((await db.query('SELECT count(*)::int AS n FROM fiber_planner_cassettes WHERE company_id=$1 AND point_id=$2',[companyId,pointId])).rows[0].n>=128)throw fail('Maximum 128 cassettes per point',409);
  const row={id:randomUUID(),code,name,capacity:body.capacity,revision:1};
  await db.query('INSERT INTO fiber_planner_cassettes(id,company_id,point_id,code,name,capacity) VALUES($1,$2,$3,$4,$5,$6)',[row.id,companyId,pointId,code,name,row.capacity]);return result(row,'cassette.create',201);
 }
 if(action==='cassettes'&&['PUT','DELETE'].includes(method)&&uuid(id)){
  const before=(await db.query('SELECT '+columns+' FROM fiber_planner_cassettes WHERE company_id=$1 AND point_id=$2 AND id=$3 FOR UPDATE',[companyId,pointId,id])).rows[0];if(!before)throw fail('Cassette not found',404);
  if(method==='PUT')fields(['code','name','revision']);
  else if([...url.searchParams.keys()].some(k=>k!=='revision')||url.searchParams.getAll('revision').length!==1)throw fail('Cassette revision required');
  const revision=method==='PUT'?body.revision:Number(url.searchParams.get('revision'));
  if(!int(revision))throw fail('Cassette revision required');if(revision!==before.revision)throw fail('Cassette changed. Refresh and review again.',409);
  if(method==='PUT'){
   const code=label(body.code,64),name=label(body.name,120);if(!code||!name)throw fail('Enter a cassette code and name');
   await db.query('UPDATE fiber_planner_cassettes SET code=$1,name=$2,revision=revision+1 WHERE id=$3',[code,name,id]);return result({before,after:{...before,code,name,revision:revision+1}},'cassette.update');
  }
  if((await db.query('SELECT 1 FROM fiber_planner_cassette_slot_claims WHERE cassette_id=$1 LIMIT 1',[id])).rows.length)throw fail('Cassette has assigned splices. Release their positions before deletion.',409);
  await db.query('DELETE FROM fiber_planner_cassettes WHERE id=$1',[id]);return result({id,deleted:1},'cassette.delete');
 }
 if(['cassette-positions','midspan-cassette-positions'].includes(action)&&method==='PUT'&&uuid(id)){
  const mid=action==='midspan-cassette-positions',table=mid?'fiber_planner_midspan_splice_positions':'fiber_planner_splice_positions';
  fields(['cassetteId','position','revision','cassetteRevision']);
  if(!int(body.revision,0))throw fail('Placement revision required');
  const lookup=async table=>(await db.query('SELECT id FROM '+table+' WHERE company_id=$1 AND point_id=$2 AND id=$3'+(mid?'':" AND kind='splice'")+' FOR SHARE',[companyId,pointId,id])).rows[0];
  const end=mid?await lookup('fiber_planner_midspan_splices'):null,pair=mid?await lookup('fiber_planner_midspan_cut_pairs'):null;
  if(mid?(!end&&!pair||end&&pair):!await lookup('fiber_planner_optical_links'))throw fail('Splice not found at this point',404);
  const before=(await db.query('SELECT cassette_id::text AS "cassetteId",position,revision FROM '+table+' WHERE link_id=$1 FOR UPDATE',[id])).rows[0]||{cassetteId:null,position:null,revision:0};
  if(before.revision!==body.revision)throw fail('Splice placement changed. Refresh and review again.',409);
  if(body.cassetteId===null){if(body.position!==null||body.cassetteRevision!==null)throw fail('Release requires an empty cassette and position');}
  else{
   if(!uuid(body.cassetteId)||!int(body.position,1,288)||!int(body.cassetteRevision))throw fail('Choose a numbered cassette position');
   const cassette=(await db.query('SELECT capacity,revision FROM fiber_planner_cassettes WHERE company_id=$1 AND point_id=$2 AND id=$3 FOR SHARE',[companyId,pointId,body.cassetteId])).rows[0];if(!cassette)throw fail('Cassette not found at this point',404);
   if(cassette.revision!==body.cassetteRevision)throw fail('Cassette changed. Refresh and review again.',409);
   if(body.position>cassette.capacity)throw fail('Position exceeds cassette capacity');
  }
  if(before.cassetteId===body.cassetteId&&before.position===body.position)throw fail('Splice placement is unchanged');
  const after={linkId:id,cassetteId:body.cassetteId,position:body.position,revision:before.revision+1};
  await db.query(`INSERT INTO ${table}(link_id,company_id,point_id,cassette_id,position,revision${mid?',end_splice_id,pair_id':''}) VALUES($1,$2,$3,$4,$5,$6${mid?',$7,$8':''})
   ON CONFLICT(link_id) DO UPDATE SET cassette_id=EXCLUDED.cassette_id,position=EXCLUDED.position,revision=EXCLUDED.revision`,[id,companyId,pointId,after.cassetteId,after.position,after.revision,...(mid?[end?id:null,pair?id:null]:[])]);
  return result({before,after},'cassette.placement');
 }
 throw fail('Cassette operation not found',404);
}
