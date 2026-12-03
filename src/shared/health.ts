// 路线体检：把手工踩过的坑变成自动提示。只读路线几何和配置，不联网。
import {clampDuration, MAX_ROUTE_KM, type LngLat} from '../video/config';
import {TRAVEL_OVERHEAD_S} from '../video/timeline';

export type Issue = {level: 'error' | 'warn'; code: string; message: string};

export const MAX_COMFORT_KM_PER_S = 3.2;
export const MIN_COMFORT_KM_PER_S = 0.25;

// 计算给定路线长度下的默认建议时长（秒）：既避免车头过快触发提示，也避免短路线过慢
export const recommendedDurationS = (distanceMeters: number): number => {
	const km = Math.max(0, distanceMeters / 1000);
	let minNeed = Math.ceil((km / MAX_COMFORT_KM_PER_S + TRAVEL_OVERHEAD_S) * 2) / 2;
	if (km > 0 && km / Math.max(2, minNeed - TRAVEL_OVERHEAD_S) > MAX_COMFORT_KM_PER_S) {
		minNeed += 0.5;
	}
	const maxComfort = km >= 0.5 ? Math.floor((km / MIN_COMFORT_KM_PER_S + TRAVEL_OVERHEAD_S) * 2) / 2 : minNeed;
	const ideal = Math.round(Math.max(10, Math.min(24, km / 3)));
	const target = Math.max(minNeed, Math.min(ideal, Math.max(minNeed, maxComfort)));
	return clampDuration(target);
};

const metersBetween = (a: LngLat, b: LngLat) => {
	const cos = Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
	return Math.hypot((a[0] - b[0]) * 111320 * cos, (a[1] - b[1]) * 111320);
};

// 按约 30m 加密，找“沿路相隔 >300m 却在空间上 <25m”的点对，估算折返重叠长度（米）
export const overlapMeters = (coords: LngLat[]) => {
	const pts: LngLat[] = [];
	for (let i = 0; i < coords.length - 1; i++) {
		const n = Math.min(20000, Math.max(1, Math.floor(metersBetween(coords[i], coords[i + 1]) / 30)));
		for (let k = 0; k < n && pts.length < 100000; k++) {
			pts.push([coords[i][0] + ((coords[i + 1][0] - coords[i][0]) * k) / n, coords[i][1] + ((coords[i + 1][1] - coords[i][1]) * k) / n]);
		}
	}
	const s = [0];
	for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + metersBetween(pts[i - 1], pts[i]));
 // 空间哈希：每格只保留代表点，避免长距离 O(n²)。纬度投影取路线中心附近。
 const cos = Math.max(.01, Math.cos((pts[0]?.[1] ?? 0) * Math.PI / 180));
 const cells = new Map<string, {p: LngLat; s: number}>();
 let hits = 0;
 for (let i = 0; i < pts.length; i++) {
  const p = pts[i], x = Math.floor(p[0] * 111320 * cos / 25), y = Math.floor(p[1] * 111320 / 25);
  let hit = false;
  for (let dx=-1;dx<=1;dx++) for(let dy=-1;dy<=1;dy++) {
   const q = cells.get(`${x+dx},${y+dy}`);
   if(q && s[i]-q.s>300 && metersBetween(p,q.p)<25) hit=true;
  }
  if(hit) hits++;
  const key=`${x},${y}`; if(!cells.has(key)) cells.set(key,{p,s:s[i]});
 }
 return hits * 30;
};

export const checkRoute = (opts: {coordinates: LngLat[]; distanceMeters: number; durationS: number; landmarks: {name: string; lngLat: LngLat}[]}): Issue[] => {
	const issues: Issue[] = [];
	const km = opts.distanceMeters / 1000;
	if (km < 0.5) issues.push({level: 'error', code: 'too-short', message: `路线只有 ${Math.round(opts.distanceMeters)} 米，太短了，镜头没有可走的路。换一个更远的终点。`});
	if (km > MAX_ROUTE_KM) issues.push({level: 'error', code: 'too-long', message: `路线 ${km.toFixed(0)} 公里，超出 ${MAX_ROUTE_KM} 公里上限。`});

	const travel = Math.max(2, opts.durationS - TRAVEL_OVERHEAD_S);
	const kmPerS = km / travel;
	if (kmPerS > MAX_COMFORT_KM_PER_S) {
		let need = Math.ceil((km / MAX_COMFORT_KM_PER_S + TRAVEL_OVERHEAD_S) * 2) / 2;
		if (km / Math.max(2, need - TRAVEL_OVERHEAD_S) > MAX_COMFORT_KM_PER_S) need += 0.5;
		issues.push({level: 'warn', code: 'too-fast', message: `路线较长，车头每秒要走 ${kmPerS.toFixed(1)} 公里，画面会很快。建议把时长调到 ${need} 秒以上。`});
	} else if (kmPerS < MIN_COMFORT_KM_PER_S && km >= 0.5) {
		issues.push({level: 'warn', code: 'too-slow', message: '路线很短，车头走得很慢。可以缩短时长，或者把终点放远一些。'});
	}

	const ov = overlapMeters(opts.coordinates);
	if (ov > 300) issues.push({level: 'warn', code: 'overlap', message: `路线有约 ${ov} 米来回重叠（真实往返路线也会提示，仅供参考）。`});

	for (let i = 0; i < opts.landmarks.length - 1; i++) {
		const a = opts.landmarks[i];
		const b = opts.landmarks[i + 1];
		const d = metersBetween(a.lngLat, b.lngLat);
		if (d < 150) issues.push({level: 'warn', code: 'too-close', message: `「${a.name}」和「${b.name}」只相距 ${Math.round(d)} 米，两张地标卡会接连弹出。可以关掉其中一个的地标。`});
	}
	return issues;
};
