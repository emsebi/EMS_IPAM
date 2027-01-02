import {geoProject,geoUnproject,fitGeoPoints} from './geo-math.mjs';
const $=id=>document.getElementById(id),map=$('map'),tiles=$('tiles'),pins=$('pins'),lines=$('lines'),ns='http://www.w3.org/2000/svg';
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),send=data=>window.parent.postMessage({...data,type:'ems:fiber:geo:'+data.type},location.origin);
const traceMode=new URLSearchParams(location.search).get('trace')==='1';
let showTiles=!traceMode;
let center={latitude:0,longitude:0},zoom=2,points=[],segments=[],draft=[],selected='',mode='view',fa=false,pan=null,active=new Map(),scheduled=false,draftColor='#a33ad0';
function pixel(p,r){const c=geoProject(center.latitude,center.longitude,zoom),v=geoProject(p.latitude,p.longitude,zoom),world=256*2**zoom;let dx=v.x-c.x;if(dx>world/2)dx-=world;if(dx<-world/2)dx+=world;return{x:r.width/2+dx,y:r.height/2+v.y-c.y};}
function unpixel(x,y,r,z=zoom){const c=geoProject(center.latitude,center.longitude,z);return geoUnproject(c.x+x-r.width/2,c.y+y-r.height/2,z);}
function node(tag,attrs){const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;}
function draw(){
 scheduled=false;const r=map.getBoundingClientRect();if(!r.width||!r.height)return;
 const c=geoProject(center.latitude,center.longitude,zoom),x0=c.x-r.width/2,y0=c.y-r.height/2,n=2**zoom,wanted=new Set();let count=0;
 if(showTiles)outer:for(let y=Math.max(0,Math.floor(y0/256));y<=Math.min(n-1,Math.floor((y0+r.height)/256));y++)for(let x=Math.floor(x0/256);x<=Math.floor((x0+r.width)/256);x++){
  if(count++>=80)break outer;const wx=((x%n)+n)%n,key=zoom+'/'+wx+'/'+y+'@'+x;wanted.add(key);
  let img=active.get(key);if(!img){img=document.createElement('img');img.alt='';img.draggable=false;img.decoding='async';img.addEventListener('error',()=>{$('tileStatus').textContent=fa?'تصویر نقشه در دسترس نیست؛ مسیرهای ذخیره‌شده همچنان نمایش داده می‌شوند.':'Map tiles unavailable; saved routes remain visible.';});img.src='https://tile.openstreetmap.org/'+zoom+'/'+wx+'/'+y+'.png';tiles.append(img);active.set(key,img);}
  img.style.left=x*256-x0+'px';img.style.top=y*256-y0+'px';
 }
 for(const [key,img] of active)if(!wanted.has(key)){img.remove();active.delete(key);}
 lines.setAttribute('viewBox','0 0 '+r.width+' '+r.height);const fragment=document.createDocumentFragment(),coords=new Map(points.map(p=>[p.id,pixel(p,r)]));
 const line=(a,b,color,width,dash,attrs={})=>{if(!a||!b)return;fragment.append(node('line',{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:color,'stroke-width':width,'stroke-linecap':'round',...(dash?{'stroke-dasharray':dash}:{}),...attrs}));};
 for(const s of segments){const a=coords.get(s.from),b=coords.get(s.to);if(traceMode){
  line(a,b,'#111827',8,'');
  line(a,b,s.color,5,'7 5',{'data-geo-trace-segment':s.cableId,'data-trace-core':s.core,'data-trace-core-color':s.coreColor,'data-trace-direction':s.direction,'data-trace-from':s.fromStep,'data-trace-to':s.toStep});
 }else line(a,b,s.color,s.highlight?5:3,s.dash?'7 5':'');}
 for(let i=1;i<draft.length;i++)line(coords.get(draft[i-1]),coords.get(draft[i]),draftColor,4,'5 4');
 lines.replaceChildren(fragment);const layer=document.createDocumentFragment();
 for(const p of points){const v=coords.get(p.id);if(v.x<-120||v.x>r.width+120||v.y<-40||v.y>r.height+80)continue;
  const b=document.createElement('button');b.type='button';b.className=p.id===selected?'selected':'';b.style.left=v.x+'px';b.style.top=v.y+'px';b.textContent=zoom>=14||p.id===selected?p.code+' · '+p.name:zoom>=11?p.code:'●';if(traceMode)b.dataset.geoTracePoint=p.id;b.title=p.code+' · '+p.name;b.setAttribute('aria-label',b.title);b.addEventListener('pointerdown',e=>e.stopPropagation());b.addEventListener('click',()=>send({type:'select',id:p.id}));layer.append(b);
 }pins.replaceChildren(layer);
}
function redraw(){if(!scheduled){scheduled=true;requestAnimationFrame(draw);}}
function fit(){const r=map.getBoundingClientRect(),v=fitGeoPoints(points,r.width,r.height);if(v){center=v;zoom=v.zoom;}redraw();}
function moveZoom(delta,x,y){const r=map.getBoundingClientRect(),next=clamp(zoom+delta,2,18);if(next===zoom)return;const anchor=unpixel(x,y,r),v=geoProject(anchor.latitude,anchor.longitude,next);center=geoUnproject(v.x-x+r.width/2,v.y-y+r.height/2,next);zoom=next;redraw();}
window.addEventListener('message',e=>{if(e.origin!==location.origin||e.source!==window.parent)return;if(e.data?.type==='ems:fiber:geo:ping'){send({type:'ready'});return;}if(e.data?.type!=='ems:fiber:geo:data')return;const d=e.data;
 if(traceMode){showTiles=d.showTiles===true;$('credit').hidden=!showTiles;if(!showTiles)$('tileStatus').textContent='';}
 points=d.points.filter(p=>Number.isFinite(p.latitude)&&Number.isFinite(p.longitude));segments=d.lines;draft=d.draft;draftColor=/^#[0-9a-f]{6}$/i.test(d.draftColor||'')?d.draftColor:'#a33ad0';selected=d.selected;mode=d.mode;fa=d.fa;map.style.cursor=mode==='view'?'grab':'crosshair';if(d.focus){center=d.focus;zoom=14;}else if(d.fit)fit();redraw();});
map.addEventListener('pointerdown',e=>{if(e.button!==0||e.target.closest('button,a'))return;pan={x:e.clientX,y:e.clientY,center:{...center},id:e.pointerId,drag:false};map.setPointerCapture(e.pointerId);});
map.addEventListener('pointermove',e=>{if(!pan||pan.id!==e.pointerId)return;if(Math.hypot(e.clientX-pan.x,e.clientY-pan.y)>5)pan.drag=true;if(pan.drag){const p=geoProject(pan.center.latitude,pan.center.longitude,zoom);center=geoUnproject(p.x+pan.x-e.clientX,clamp(p.y+pan.y-e.clientY,0,256*2**zoom),zoom);redraw();}});
map.addEventListener('pointerup',e=>{if(!pan||pan.id!==e.pointerId)return;const drag=pan.drag;pan=null;if(!drag&&mode!=='view'){const r=map.getBoundingClientRect(),p=unpixel(e.clientX-r.left,e.clientY-r.top,r);send({type:'pick',latitude:clamp(p.latitude,-85.05112878,85.05112878),longitude:p.longitude});}});
map.addEventListener('pointercancel',()=>{pan=null;});
map.addEventListener('wheel',e=>{e.preventDefault();const r=map.getBoundingClientRect();moveZoom(e.deltaY<0?1:-1,e.clientX-r.left,e.clientY-r.top);},{passive:false});
$('plus').onclick=()=>moveZoom(1,map.clientWidth/2,map.clientHeight/2);$('minus').onclick=()=>moveZoom(-1,map.clientWidth/2,map.clientHeight/2);$('fit').onclick=fit;
if(traceMode)$('credit').hidden=true;
new ResizeObserver(redraw).observe(map);send({type:'ready'});redraw();
