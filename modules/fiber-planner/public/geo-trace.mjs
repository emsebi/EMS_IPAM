// Trace positions are supplied by the scoped optical response, not the general
// geographic inventory. A coordinate or shared point is not an optical edge.
export const GEO_TRACE_CHOICE='geographic';
export function projectGeographicTrace(trace){
 const valid=p=>p&&typeof p.id==='string'&&typeof p.latitude==='number'&&typeof p.longitude==='number'&&
  Number.isFinite(p.latitude)&&Number.isFinite(p.longitude)&&Math.abs(p.latitude)<=85.05112878&&Math.abs(p.longitude)<=180;
 const placed=new Map((trace.geoPositions||[]).filter(valid).map(p=>[p.id,p]));
 const used=new Map(),segments=[];let missing=0;
 for(const [direction,d] of trace.directions.entries())for(const h of d.hops){
  if(h.kind!=='cable')continue;
  for(const s of h.steps){const p=placed.get(s.pointId);if(p)used.set(p.id,p);}
  for(let i=1;i<h.steps.length;i++){
   const a=h.steps[i-1],b=h.steps[i],from=placed.get(a.pointId),to=placed.get(b.pointId);
   if(!from||!to){if(from||to)missing++;continue;}
   segments.push({from:from.id,to:to.id,fromStep:a.stepId,toStep:b.stepId,cableId:h.cableId,code:h.code,core:h.core,color:h.coreColor,direction,schematic:true});
  }
 }
 return {points:[...used.values()],segments,missing};
}
// A map transition is only offered at the very same recorded physical ID;
// coordinate equality and similarity of names are intentionally irrelevant.
export function traceMapDestinations(trace,pointId,current){
 const out=trace.mapChoices.filter(m=>m.id!==current&&m.pointIds?.includes(pointId));
 if(current!==GEO_TRACE_CHOICE&&trace.geoPositions?.some(p=>p.id===pointId))out.unshift({id:GEO_TRACE_CHOICE});
 return out;
}
