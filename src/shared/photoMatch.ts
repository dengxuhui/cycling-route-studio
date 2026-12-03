// 照片与骑行轨迹点位匹配：时间优先（精准区分折返/绕圈）→ GPS 投影兜底 → 手动放置
import type {ActivitySummary, LngLat, PhotoMatchBy, TelemetrySeries} from '../video/config';
import type {PhotoExif} from './exif';
import {cumulative} from './track';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// 解析 summary.startTime（如 "2026-03-15 08:30:00" 或 "2026-03-15 08:30:00 周日"）为本地时间戳 ms
const parseSummaryStartMs = (startTime?: string): number | null => {
	if (!startTime) return null;
	const m = startTime.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
	if (!m) return null;
	const [, y, mo, d, h, mi, s = '00'] = m;
	const pad = (x: string) => x.padStart(2, '0');
	const ms = Date.parse(`${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`);
	return Number.isFinite(ms) ? ms : null;
};

// 将经纬度投影到折线轨迹上，返回最近点进度 (0..1) 与垂距（米）
const projectToRoute = (coords: LngLat[], pt: LngLat): {fraction: number; distanceM: number} => {
	const cum = cumulative(coords);
	const total = cum[cum.length - 1] || 1;
	const meanLat = coords.reduce((s, c) => s + c[1], 0) / coords.length;
	const cosLat = Math.cos((meanLat * Math.PI) / 180);
	const M = 111320;
	const toXY = (p: LngLat): [number, number] => [p[0] * M * cosLat, p[1] * M];
	const [px, py] = toXY(pt);

	let bestDist = Infinity;
	let bestD = 0;

	for (let i = 0; i < coords.length - 1; i++) {
		const [ax, ay] = toXY(coords[i]);
		const [bx, by] = toXY(coords[i + 1]);
		const dx = bx - ax;
		const dy = by - ay;
		const d2 = dx * dx + dy * dy;
		const u = d2 > 1e-6 ? clamp01(((px - ax) * dx + (py - ay) * dy) / d2) : 0;
		const cx = ax + dx * u;
		const cy = ay + dy * u;
		const dist = Math.hypot(px - cx, py - cy);
		if (dist < bestDist) {
			bestDist = dist;
			bestD = cum[i] + (cum[i + 1] - cum[i]) * u;
		}
	}
	return {fraction: clamp01(bestD / total), distanceM: bestDist};
};

// 在 telemetry.elapsedS 中二分查找 elapsedS 对应的距离进度 fraction
const matchByElapsed = (fractions: number[], elapsedS: (number | null)[], targetS: number): number | null => {
	const pts: {t: number; f: number}[] = [];
	for (let i = 0; i < fractions.length; i++) {
		const t = elapsedS[i];
		if (typeof t === 'number' && Number.isFinite(t)) pts.push({t, f: fractions[i]});
	}
	if (pts.length < 2) return null;
	const minT = pts[0].t;
	const maxT = pts[pts.length - 1].t;
	// 允许 ±3 分钟时钟偏差
	if (targetS < minT - 180 || targetS > maxT + 180) return null;
	const clamped = Math.max(minT, Math.min(maxT, targetS));

	let lo = 0;
	let hi = pts.length - 1;
	while (lo < hi) {
		const m = (lo + hi) >> 1;
		if (pts[m].t < clamped) lo = m + 1;
		else hi = m;
	}
	const i1 = lo;
	const i0 = Math.max(0, i1 - 1);
	const span = pts[i1].t - pts[i0].t;
	if (span <= 1e-6) return clamp01(pts[i1].f);
	const k = clamp01((clamped - pts[i0].t) / span);
	return clamp01(pts[i0].f + (pts[i1].f - pts[i0].f) * k);
};

export type PhotoMatchResult = {
	trackFraction: number;
	matchBy: PhotoMatchBy;
	takenAt?: string;
};

export const matchPhotoToRoute = (
	exif: PhotoExif,
	route: {coordinates: LngLat[]; telemetry?: TelemetrySeries; summary?: ActivitySummary},
	fallbackFraction = 0.5,
): PhotoMatchResult => {
	// 1. 优先用 EXIF 拍摄时间对齐 FIT 时间轴
	if (typeof exif.takenAtMs === 'number' && Number.isFinite(exif.takenAtMs)) {
		const startMs =
			typeof route.telemetry?.startUnixS === 'number'
				? route.telemetry.startUnixS * 1000
				: parseSummaryStartMs(route.summary?.startTime);

		if (startMs !== null) {
			const elapsedS = (exif.takenAtMs - startMs) / 1000;
			if (route.telemetry?.elapsedS) {
				const frac = matchByElapsed(route.telemetry.fractions, route.telemetry.elapsedS, elapsedS);
				if (frac !== null) {
					return {trackFraction: Math.round(frac * 10000) / 10000, matchBy: 'time', takenAt: exif.takenAtLabel};
				}
			} else if (route.summary?.movingTimeS && route.summary.movingTimeS > 0) {
				if (elapsedS >= -180 && elapsedS <= route.summary.movingTimeS + 180) {
					const frac = clamp01(elapsedS / route.summary.movingTimeS);
					return {trackFraction: Math.round(frac * 10000) / 10000, matchBy: 'time', takenAt: exif.takenAtLabel};
				}
			}
		}
	}

	// 2. 其次用 EXIF GPS 经纬度投影到最近轨迹点（3km 内视为命中）
	if (exif.lngLat && route.coordinates.length >= 2) {
		const hit = projectToRoute(route.coordinates, exif.lngLat);
		if (hit.distanceM <= 3000) {
			return {trackFraction: Math.round(hit.fraction * 10000) / 10000, matchBy: 'gps', takenAt: exif.takenAtLabel};
		}
	}

	// 3. 兜底：手动定位
	return {trackFraction: clamp01(fallbackFraction), matchBy: 'manual', takenAt: exif.takenAtLabel};
};
