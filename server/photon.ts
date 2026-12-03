// Public Photon demo: deliberate searches only, small local cache, one request at a time.
// https://github.com/komoot/photon ; data © OpenStreetMap contributors.
import type {Place} from './amap';

type Feature = {geometry?: {type?: string; coordinates?: unknown}; properties?: Record<string, unknown>};
const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
export function coordinatePlace(q: string): Place | null {
 const m = q.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,，]\s*(-?\d+(?:\.\d+)?)$/);
 if (!m) return null;
 const lng=Number(m[1]),lat=Number(m[2]);
 if (Math.abs(lng)>180 || Math.abs(lat)>90) throw new Error('经纬度超出范围，请输入 WGS84 经度,纬度。');
 return {id:`coord:${lng},${lat}`,name:`${lng}, ${lat}`,district:'WGS84 坐标',address:'',lngLat:[lng,lat],cityCode:'',cityName:''};
}
export function photonPlaces(features: unknown): Place[] {
 if (!Array.isArray(features)) throw new Error('地点服务返回格式异常。');
 const result: Place[]=[]; const seen=new Set<string>();
 for (const f of features as Feature[]) {
  if (!f || f.geometry?.type!=='Point' || !Array.isArray(f.geometry.coordinates)) continue;
  const [lng,lat]=f.geometry.coordinates;
  if (typeof lng!=='number'||typeof lat!=='number'||!Number.isFinite(lng)||!Number.isFinite(lat)||Math.abs(lng)>180||Math.abs(lat)>90) continue;
  const p=f.properties??{};
  const name=text(p.name)||[text(p.street),text(p.housenumber)].filter(Boolean).join(' ')||text(p.city)||text(p.district);
  if(!name) continue;
  const id=`osm:${text(p.osm_type)}:${String(p.osm_id??'')}:${lng},${lat}`;
  if(seen.has(id))continue; seen.add(id);
  const district=[text(p.country),text(p.state),text(p.county),text(p.city),text(p.district)].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' · ');
  result.push({id,name,district,address:[text(p.street),text(p.housenumber)].filter(Boolean).join(' '),lngLat:[lng,lat],cityCode:'',cityName:text(p.city)});
 }
 return result.slice(0,8);
}
const cache=new Map<string,{until:number;places:Place[]}>();
let pending=false, nextAt=0;
export async function searchPhoton(q:string,city:string):Promise<Place[]> {
 const direct=coordinatePlace(q); if(direct)return [direct];
 const query=[city.trim(),q.trim()].filter(Boolean).join(' ');
 if(!q.trim())return [];
 if(query.length>180)throw new Error('地名太长，请缩短搜索词。');
 const key=query.toLowerCase(); const hit=cache.get(key);
 if(hit&&hit.until>Date.now())return hit.places;
 if(pending||Date.now()<nextAt)throw new Error('搜索太频繁，请稍后再手动搜索。');
 pending=true; nextAt=Date.now()+1500;
 try {
  const url=new URL('https://photon.komoot.io/api/');
  url.search=new URLSearchParams({q:query,limit:'8'}).toString();
  const response=await fetch(url,{headers:{'User-Agent':'CyclingRouteStudio-V4.1-Share (interactive place search)','Accept':'application/json'},signal:AbortSignal.timeout(12000)});
  if(response.status===429){nextAt=Date.now()+60000;throw new Error('公共地点服务限流，请稍后再试或使用经纬度、FIT/GPX、高德 Key。');}
  if(!response.ok)throw new Error(`公共地点服务暂不可用（HTTP ${response.status}），可改用经纬度或高德 Key。`);
  const data=await response.json() as {features?:unknown}; const places=photonPlaces(data.features);
  if(cache.size>=256)cache.delete(cache.keys().next().value!);
  cache.set(key,{until:Date.now()+3600000,places});return places;
 } finally {pending=false;nextAt=Math.max(nextAt,Date.now()+1000);}
}
