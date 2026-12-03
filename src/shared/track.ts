import {MAX_ROUTE_KM, type LngLat, type ElevationProfile} from '../video/config';
export const distanceMeters = (a: LngLat,b: LngLat) => {
 const r=Math.PI/180, d=(b[1]-a[1])*r, l=(b[0]-a[0])*r;
 const h=Math.sin(d/2)**2+Math.cos(a[1]*r)*Math.cos(b[1]*r)*Math.sin(l/2)**2;
 return 12742000*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
};
export const validPoint=(p: LngLat)=>Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<=85;
export const cumulative=(pts: LngLat[])=>{const a=[0];for(let i=1;i<pts.length;i++)a.push(a[i-1]+distanceMeters(pts[i-1],pts[i]));return a;};
// 等序号抽样仅在超过保护阈值时使用，保留首末点，不对轨迹重新算路。
export const limitTrackPoints=(pts: LngLat[], max=50000):LngLat[]=>pts.length<=max?pts:Array.from({length:max},(_,i)=>pts[Math.round(i*(pts.length-1)/(max-1))]);
export const trackAt=(pts: LngLat[], pct:number):LngLat=>{
 const cum=cumulative(pts), target=cum[cum.length-1]*Math.max(0,Math.min(100,pct))/100;
 let lo=0,hi=cum.length-1;while(lo<hi){const m=(lo+hi)>>1;if(cum[m]<target)lo=m+1;else hi=m;}
 return pts[lo];
};
// 海拔先按50m距离重采样，再用3m滞回抑制小幅噪声。每200m判断平均坡度。
export const elevationProfile=(cum:number[], elevations:(number|null)[]):ElevationProfile|undefined=>{
 const total=cum.at(-1)??0;
 if(total<1 || elevations.length!==cum.length)return undefined;
 const valid=cum.flatMap((d,i)=>{const h=elevations[i];return typeof h==='number'&&Number.isFinite(h)&&h>=-500&&h<=9000?[{d,h}]:[];});
 if(valid.length<2||valid[0].d>100||total-valid.at(-1)!.d>100||valid.some((v,i)=>i>0&&v.d-valid[i-1].d>500))return undefined;
 let j=0;const at=(d:number)=>{while(j+1<valid.length-1&&valid[j+1].d<d)j++;const a=valid[j],b=valid[j+1];return a.h+(b.h-a.h)*Math.max(0,Math.min(1,(d-a.d)/Math.max(1e-9,b.d-a.d)));};
 const ds=Array.from({length:Math.ceil(total/50)+1},(_,i)=>Math.min(total,i*50));
 const hs=ds.map(at);
 let ascent=0,base=hs[0],peak=base,rising=false;
 for(const h of hs){if(rising){if(h>peak)peak=h;else if(peak-h>=3){ascent+=peak-base;rising=false;base=h;peak=h;}}else if(h<base){base=h;peak=h;}else if(h-base>=3){rising=true;peak=h;}}
 if(rising)ascent+=peak-base;
 const climbs:[number,number][]=[];let start:number|null=null,end=0;
 const flush=()=>{if(start!==null&&end-start>=300)climbs.push([start/total,end/total]);start=null;};
 for(let i=0;i<ds.length-1;i+=4){const k=Math.min(i+4,ds.length-1),span=ds[k]-ds[i];if(span>=100&&(hs[k]-hs[i])/span>=.03){if(start===null)start=ds[i];end=ds[k];}else flush();}flush();
 return {ascentMeters:Math.round(ascent),climbs};
};
export const makeTrack=(pts:LngLat[], source:string, heights?:(number|null)[])=>{
 const clean:LngLat[]=[],elevations:(number|null)[]=[];
 pts.forEach((p,i)=>{if(!validPoint(p))return;const prev=clean.at(-1);if(prev&&prev[0]===p[0]&&prev[1]===p[1])return;clean.push(p);elevations.push(heights?.[i]??null);});
 if(clean.length<2)throw new Error('文件没有足够的有效 GPS 坐标。');
 const cum=cumulative(clean), distance=cum[cum.length-1];
 if(distance<500||distance>MAX_ROUTE_KM*1000)throw new Error(`轨迹长度须在 0.5–${MAX_ROUTE_KM} 公里之间；请分段处理。`);
 const elevation=elevationProfile(cum,elevations);
 return {coordinates:limitTrackPoints(clean),distanceMeters:Math.round(distance),source,roads:[] as string[],...(elevation?{elevation}:{})};
};
export type TrackRecord={coordinate:LngLat; elevation:number|null};
export const parseGpxTrack=(text:string):TrackRecord[]=>{
 const doc=new DOMParser().parseFromString(text,'application/xml');
 if(doc.getElementsByTagName('parsererror').length)throw new Error('GPX XML 格式错误。');
 const tracks=Array.from(doc.getElementsByTagNameNS('*','trkseg'));
 const routes=Array.from(doc.getElementsByTagNameNS('*','rte'));
 const segments=tracks.length?tracks:routes;
 const nonempty=segments.map(s=>Array.from(s.getElementsByTagNameNS('*',tracks.length?'trkpt':'rtept'))).filter(a=>a.length);
 if(nonempty.length!==1)throw new Error('请先将 GPX 的多段轨迹合并或分别导出，避免跨断点画直线。');
 return nonempty[0].filter(p=>p.hasAttribute('lon')&&p.hasAttribute('lat')).map(p=>{const h=p.getElementsByTagNameNS('*','ele')[0]?.textContent;return {coordinate:[Number(p.getAttribute('lon')),Number(p.getAttribute('lat'))],elevation:h?.trim()?Number(h):null};});
};
export const parseGpx=(text:string):LngLat[]=>parseGpxTrack(text).map(p=>p.coordinate);
// FIT activity: local definitions, native record 20, field 0/1 are signed semicircles.
// Handles little/big endian, developer-field payloads and compressed timestamp headers.
export const parseFitTrack=(buf:ArrayBuffer):TrackRecord[]=>{
 const v=new DataView(buf);if(v.byteLength<12)throw new Error('FIT 文件太短。');
 const hs=v.getUint8(0);if(hs<12||hs>v.byteLength||String.fromCharCode(...new Uint8Array(buf,8,4))!=='.FIT')throw new Error('不是有效 FIT 文件。');
 const end=hs+v.getUint32(4,true);if(end>v.byteLength)throw new Error('FIT 数据不完整。');
 type Def={global:number;le:boolean;fields:{id:number;size:number;type:number}[];dev:number};
 const defs=new Map<number,Def>(),pts:TrackRecord[]=[];let p=hs;
 const need=(n:number)=>{if(p+n>end)throw new Error('FIT 记录截断。');};
 while(p<end){
  need(1);const h=v.getUint8(p++),compressed=Boolean(h&128),local=compressed?(h>>5)&3:h&15;
  if(!compressed&&(h&64)){
   need(5);p++;const le=v.getUint8(p++)===0,global=v.getUint16(p,le);p+=2;const count=v.getUint8(p++);need(count*3);
   const fields=[];for(let i=0;i<count;i++){fields.push({id:v.getUint8(p),size:v.getUint8(p+1),type:v.getUint8(p+2)});p+=3;}
   let dev=0;if(h&32){need(1);const n=v.getUint8(p++);need(n*3);for(let i=0;i<n;i++){dev+=v.getUint8(p+1);p+=3;}}
   defs.set(local,{global,le,fields,dev});
  }else{
   const d=defs.get(local);if(!d)throw new Error('FIT 缺少消息定义。');let lat:number|undefined,lng:number|undefined,alt:number|null=null,enhanced:number|null=null;
   for(const f of d.fields){if(compressed&&f.id===253&&f.size===4)continue;need(f.size);
    if(d.global===20&&f.size===4&&(f.type&31)===5&&(f.id===0||f.id===1)){const n=v.getInt32(p,d.le);if(n!==0x7fffffff){if(f.id===0)lat=n*180/2147483648;else lng=n*180/2147483648;}}
    if(d.global===20&&f.id===2&&f.size===2&&(f.type&31)===4){const n=v.getUint16(p,d.le);if(n!==0xffff)alt=n/5-500;}
    if(d.global===20&&f.id===78&&f.size===4&&(f.type&31)===6){const n=v.getUint32(p,d.le);if(n!==0xffffffff)enhanced=n/5-500;}
    p+=f.size;
   }need(d.dev);p+=d.dev;if(lat!==undefined&&lng!==undefined)pts.push({coordinate:[lng,lat],elevation:enhanced??alt});
  }
 }return pts;
};

export const parseFit=(buf:ArrayBuffer):LngLat[]=>parseFitTrack(buf).map(p=>p.coordinate);
