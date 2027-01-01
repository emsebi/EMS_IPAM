// Isolated fiber planning primitives; no SDK registration, I/O or deployment.
export const colors = Object.freeze(["blue","orange","green","brown","slate","white","red","black","yellow","violet","rose","aqua"]);
export function colorAt(index, markers = []) {
  if (!Number.isSafeInteger(index) || index < 1) throw new Error("invalid color index");
  const group = Math.floor((index - 1) / 12);
  const color = colors[(index - 1) % 12];
  if (group && (!markers[group-1] || typeof markers[group-1][color === "black" ? "black" : "default"] !== "string" || !markers[group-1][color === "black" ? "black" : "default"].trim())) throw new Error("explicit manufacturer marker required");
  return {color, marker: group ? markers[group-1][color === "black" ? "black" : "default"] : null};
}

// Direct/buffered fibers are numbered and colored individually; the single
// returned collection is a rendering group, NOT a physical tube.
export function directColors(total, coreColors) {
  if (!Number.isSafeInteger(total) || total < 1 || total > 12 ||
      !Array.isArray(coreColors) || coreColors.length !== total ||
      coreColors.some(c=>!colors.includes(c)) || new Set(coreColors).size !== total)
    throw new Error("invalid explicit direct-core colors");
  return [...coreColors];
}
export function buildLayout({cableId, total, tubes, tubeMarkers = [], coreMarkers = [], construction, coreColors}) {
  if (construction === 'direct') {
    if (typeof cableId !== 'string' || !cableId.trim() || !Array.isArray(tubes) || tubes.length || !Array.isArray(tubeMarkers) || tubeMarkers.length || !Array.isArray(coreMarkers) || coreMarkers.length)
      throw new Error("direct cable cannot contain tubes or repeated-group markers");
    return [{number:null,color:null,marker:null,cores:directColors(total,coreColors).map((color,i)=>({id:JSON.stringify([cableId,i+1]),number:i+1,local:i+1,color,marker:null}))}];
  }
  if (construction !== undefined && construction !== 'tubed' || coreColors !== undefined) throw new Error("invalid cable construction");
  if (typeof cableId !== "string" || !cableId.trim() || !Number.isSafeInteger(total) || total < 1 || total > 10000 || !Array.isArray(tubes) || !tubes.length || tubes.some(n => !Number.isSafeInteger(n) || n < 1) || tubes.reduce((a,b)=>a+b,0)!==total) throw new Error("invalid explicit cable layout");
  let global = 0;
  return tubes.map((count, i)=>({
    number:i+1, ...colorAt(i+1,tubeMarkers),
    cores:Array.from({length:count},(_,j)=>({id:JSON.stringify([cableId,++global]),number:global,local:j+1,...colorAt(j+1,coreMarkers)}))
  }));
}

export function duplexPosition(adapter, side) {
  if (!Number.isSafeInteger(adapter) || adapter < 1 || adapter > 5000 || !["upper","lower"].includes(side)) throw new Error("invalid duplex position");
  return 2*adapter-(side==="upper"?1:0);
}

export function indexGraph(vertices, edges) {
  if (!Array.isArray(vertices) || !Array.isArray(edges)) throw new Error("invalid graph");
  const nodes=new Map(), adjacency=new Map(), ids=new Set();
  for(const v of vertices){
    if(typeof v?.id!=="string" || !v.id || nodes.has(v.id) || typeof v.scope!=="string" || !v.scope || typeof v.location!=="string" || !v.location) throw new Error("invalid or duplicate endpoint");
    nodes.set(v.id,v); adjacency.set(v.id,[]);
  }
  const internal=new Set(["span","express","adapter"]);
  const external=new Set(["splice","pigtail","patch"]);
  for(const e of edges){
    const a=nodes.get(e?.a), b=nodes.get(e?.b);
    if(!a||!b||a.id===b.id||a.scope!==b.scope||typeof e.id!=="string"||!e.id||ids.has(e.id)||(!internal.has(e.kind)&&!external.has(e.kind))||!["connected","open","damaged","planned"].includes(e.state)) throw new Error("invalid edge");
    if(e.kind!=="span" && a.location!==b.location) throw new Error("connection crosses physical location");
    const category=internal.has(e.kind)?"internal":"external";
    for(const id of [a.id,b.id]){
      if(adjacency.get(id).some(x=>x.category===category || x.other===(id===a.id?b.id:a.id))) throw new Error("endpoint already occupied");
    }
    ids.add(e.id);
    adjacency.get(a.id).push({edge:e,other:b.id,category});
    adjacency.get(b.id).push({edge:e,other:a.id,category});
  }
  return {nodes,adjacency,ids};
}

export function previewSplice(vertices, edges, left, right, {reverse=false, idPrefix}={}) {
  if (!Array.isArray(left)||!Array.isArray(right)||!left.length||left.length!==right.length||typeof idPrefix!=="string"||!idPrefix) throw new Error("invalid splice range");
  const target=reverse?[...right].reverse():right;
  const additions=left.map((a,i)=>({id:JSON.stringify([idPrefix,i]),a,b:target[i],kind:"splice",state:"connected"}));
  indexGraph(vertices,[...edges,...additions]);
  return additions;
}

export function trace(vertices, edges, start, {includePlanned=false,maxHops=10000}={}) {
  const {nodes,adjacency}=indexGraph(vertices,edges);
  if(!nodes.has(start)||!Number.isSafeInteger(maxHops)||maxHops<1) throw new Error("invalid trace request");
  const first=adjacency.get(start);
  if(!first.length) return [{start,hops:[],end:start,reason:"unconnected"}];
  return first.map(initial=>{
    let current=start, next=initial;
    const visited=new Set([start]), hops=[];
    for(let i=0;i<maxHops;i++){
      const {edge,other}=next;
      if(edge.state!=="connected"&&!(includePlanned&&edge.state==="planned")) return {start,hops,end:current,reason:edge.state,blockedEdge:edge.id};
      hops.push({edge:edge.id,kind:edge.kind,state:edge.state,from:current,to:other});
      if(visited.has(other)) return {start,hops,end:other,reason:"loop"};
      visited.add(other); current=other;
      const remaining=adjacency.get(current).filter(x=>x.edge.id!==edge.id);
      if(!remaining.length) return {start,hops,end:current,reason:"termination"};
      next=remaining[0];
    }
    return {start,hops,end:current,reason:"limit"};
  });
}
